import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  GEMINI_API_CONFIG,
  INTENSITY_PRESET_CONFIGS,
  MAX_MUTED_KEYWORD_CACHE_SIZE,
  MAX_MUTED_KEYWORD_LENGTH,
  MAX_MUTED_REGEX_PATTERN_LENGTH,
  SETTINGS_SCHEMA_VERSION,
  XP_DB_NAME,
  XP_DB_STORES,
  XP_DB_VERSION,
  XP_STORAGE_KEYS,
  addHandleToList,
  appendAuditEntry,
  buildIntensityPresetPatch,
  clearAllData,
  clearMutedKeywordMatcherCache,
  compileMutedKeywordMatcher,
  countActionableQueueItems,
  countStagingQueueByStatus,
  detectIntensityPreset,
  exportSettingsJson,
  formatMutedKeywordReason,
  formatRemainingSnoozeZh,
  getActionWindowCounts,
  getAuthorReputation,
  getAuthorReputationsBatch,
  getBatchExecutionState,
  getCircuitBreakerState,
  getDailyUsage,
  getDb,
  getEvaluationPreReadBatch,
  getFactCheck,
  getMutedKeywordMatcherCacheSize,
  getRecentDailyUsage,
  getRecentEvaluations,
  getRecentHiddenEvaluations,
  getRemainingSnoozeMs,
  getSettings,
  getStagingQueueItem,
  getTopRepeatOffenders,
  getTweetDecision,
  getTweetDecisionsBatch,
  importSettingsJson,
  incrementDailyUsage,
  isCircuitBreakerActive,
  isFilteringActive,
  isFilteringSnoozed,
  listRecentAuditEntries,
  listStagingQueue,
  matchMutedKeyword,
  mergeSettingsPatch,
  normalizeHandle,
  normalizeMutedKeywordList,
  onSettingsChanged,
  pruneAuditLog,
  pruneExpiredDecisions,
  putAuthorReputation,
  putFactCheck,
  putTweetDecision,
  putTweetDecisionsBatch,
  recordAuthorFlag,
  recordAuthorTrust,
  recordNativeActionTimestamp,
  removeHandleFromList,
  removeStagingQueueItem,
  resetDbConnectionForTests,
  sanitizeSettings,
  saveSettings,
  setBatchExecutionState,
  setCircuitBreakerState,
  toPublicSettings,
  updateSettings,
  updateStagingQueueStatus,
  upsertStagingQueueItem,
  validateMutedKeyword,
} from '@shared/index';
import type {
  DecisionModelId,
  EvaluationSource,
  FactCheckResult,
  NormalizedTweet,
  RuntimeMessage,
  RuntimeMessageResponseMap,
  TweetEvaluationResult,
} from '@shared/types';

// ----------------------------------------------------------------------------
// In-memory chrome.storage.local mock
// ----------------------------------------------------------------------------

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

function createMockChromeStorage() {
  const store = new Map<string, unknown>();
  const listeners = new Set<StorageChangeListener>();

  const localArea = {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) {
        return Object.fromEntries(store.entries());
      }
      if (typeof keys === 'string') {
        return { [keys]: store.get(keys) };
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = store.get(k);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? store.get(k) : def;
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, newValue] of Object.entries(items)) {
        const oldValue = store.get(key);
        const cloned = structuredClone(newValue);
        store.set(key, cloned);
        changes[key] = { oldValue, newValue: cloned };
      }
      for (const listener of listeners) {
        listener(changes, 'local');
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) store.delete(k);
    }),
    clear: vi.fn(async () => {
      store.clear();
    }),
  };

  const mockChrome = {
    storage: {
      local: localArea,
      onChanged: {
        addListener: vi.fn((fn: StorageChangeListener) => listeners.add(fn)),
        removeListener: vi.fn((fn: StorageChangeListener) => listeners.delete(fn)),
      },
    },
  };

  return { mockChrome, store, listeners };
}

function makeDecision(
  tweetId: string,
  overrides: Partial<TweetEvaluationResult> = {},
): TweetEvaluationResult {
  return {
    tweetId,
    authorHandle: 'SpamBot99',
    authorHandleLower: 'spambot99',
    authorDisplayName: 'Spam Bot',
    tweetSnippet: 'BREAKING: This 3-line script replaces all databases!',
    context: 'for_you',
    action: 'collapse',
    source: 'gemini_decision',
    primaryReason: '博眼球 / 夸张标题党',
    primaryDimensionId: 'clickbait_hype',
    primaryProbability: 0.91,
    scores: [
      {
        id: 'clickbait_hype',
        label: '博眼球 / 夸张标题党',
        probability: 0.91,
        confidence: 0.91,
        threshold: 0.72,
        triggered: true,
      },
    ],
    evaluatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

// ----------------------------------------------------------------------------
// Storage Tests
// ----------------------------------------------------------------------------

describe('shared/storage', () => {
  beforeEach(() => {
    const { mockChrome } = createMockChromeStorage();
    vi.stubGlobal('chrome', mockChrome);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes handles and sanitizes out-of-range settings safely', () => {
    expect(normalizeHandle('  @@Alice_Dev  ')).toBe('alice_dev');

    const sanitized = sanitizeSettings({
      enabled: false,
      api: {
        geminiApiKey: '  test-gemini-key-001  ',
        apiTier: 'invalid_tier',
        imageResolution: 'ultra_high', // disallowed in UI settings -> fallback 'low'
        maxImagesPerTweet: 99,
      },
      filter: {
        displayMode: 'unknown_mode',
        dimensions: {
          ai_reply_bot: { threshold: 1.5, enabled: true, action: 'stage_block' },
          clickbait_hype: { threshold: 0.001, enabled: false },
        },
        builderProtectionEnabled: true,
        builderProtectionThreshold: 0.68,
        escalation: {
          repeatOffenderThreshold: 99,
        },
        whitelistHandles: ['@Alice_Dev', 'bob_eng', 'ALICE_DEV', '  '],
        customRules: [
          {
            id: 'crypto shill!!',
            name: '币圈喊单',
            instruction: '判断是否在推广山寨币或空投链接',
            threshold: 0.8,
            enabled: true,
            action: 'stage_block',
          },
          {
            id: 'empty_rule',
            name: '  ',
            instruction: '',
          },
        ],
      },
      safety: {
        minDelaySec: 2, // below floor -> clamped to 5
        maxDelaySec: 3, // below minDelaySec -> clamped to >= 5
        dailyBlockLimit: 500,
        window15MinLimit: 0,
      },
    });

    expect(sanitized.enabled).toBe(false);
    expect(sanitized.api.geminiApiKey).toBe('test-gemini-key-001');
    expect(sanitized.api.apiTier).toBe('paid');
    expect(sanitized.api.imageResolution).toBe('low');
    expect(sanitized.api.maxImagesPerTweet).toBe(4);
    expect(sanitized.filter.displayMode).toBe('slim_pill');
    expect(sanitized.filter.dimensions.ai_reply_bot.threshold).toBe(0.98);
    expect(sanitized.filter.dimensions.clickbait_hype.threshold).toBe(0.05);
    expect(sanitized.filter.dimensions.clickbait_hype.enabled).toBe(false);
    expect(sanitized.filter.dimensions.genuine_builder.threshold).toBe(0.68);
    expect(sanitized.filter.escalation.repeatOffenderThreshold).toBe(5);
    expect(sanitized.filter.whitelistHandles).toEqual(['alice_dev', 'bob_eng']);
    expect(sanitized.filter.customRules).toHaveLength(1);
    expect(sanitized.filter.customRules[0]?.id).toBe('crypto_shill_');
    expect(sanitized.safety.minDelaySec).toBe(5);
    expect(sanitized.safety.maxDelaySec).toBe(5);
    expect(sanitized.safety.dailyBlockLimit).toBe(100);
    expect(sanitized.safety.window15MinLimit).toBe(1);
  });

  it('merges partial updates without losing defaults and emits onSettingsChanged', async () => {
    const listener = vi.fn();
    const unsub = onSettingsChanged(listener);

    const initial = await getSettings();
    expect(initial.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(initial.schemaVersion).toBe(5);
    expect(initial.api.decisionModel).toBe('gemini-decision-2');
    expect(initial.api.factCheckModel).toBe('gemini-helium');
    expect(initial.filter.intensityPreset).toBe('balanced');
    expect(initial.filter.calmPillStyle).toBe(true);
    expect(initial.safety.showBadgeCount).toBe(false);
    expect(GEMINI_API_CONFIG.DECISION_MODEL).toBe('gemini-decision-2');
    expect(GEMINI_API_CONFIG.DECISION_MODELS['gemini-decision-2'].latencyHint).toBe('120–170ms');
    expect(GEMINI_API_CONFIG.DECISION_MODELS['gemini-decision-1'].id).toBe('gemini-decision-1');
    expect(GEMINI_API_CONFIG.FACT_CHECK_MODELS['gemini-helium'].id).toBe('gemini-helium');
    expect(initial.filter.scope.scanForYou).toBe(true);
    expect(initial.filter.scope.protectFollowing).toBe(true);
    expect(initial.filter.scope.hidePromotedAds).toBe(true);
    expect(initial.safety.minDelaySec).toBe(8);
    expect(initial.safety.maxDelaySec).toBe(20);

    const updated = await updateSettings({
      api: { geminiApiKey: 'secret-key-123', decisionModel: 'gemini-decision-1' },
      filter: {
        scope: { scanSearch: true, hidePromotedAds: false },
        dimensions: {
          rehashed_old_tech: { threshold: 0.82 },
        },
      },
    });

    expect(updated.api.geminiApiKey).toBe('secret-key-123');
    expect(updated.api.decisionModel).toBe('gemini-decision-1');
    expect(updated.api.imageResolution).toBe('low');
    expect(updated.filter.scope.scanSearch).toBe(true);
    expect(updated.filter.scope.scanForYou).toBe(true);
    expect(updated.filter.scope.hidePromotedAds).toBe(false);
    expect(updated.filter.dimensions.rehashed_old_tech.threshold).toBe(0.82);
    expect(updated.filter.dimensions.ai_reply_bot.threshold).toBe(0.85);
    expect(updated.filter.dimensions.ai_reply_bot.action).toBe('collapse');
    expect(listener).toHaveBeenCalledTimes(1);

    const pub = toPublicSettings(updated);
    expect(pub.api.hasApiKey).toBe(true);
    expect(pub.api.decisionModel).toBe('gemini-decision-1');
    expect('geminiApiKey' in pub.api).toBe(false);

    unsub();
  });

  it('sanitizes decisionModel and migrates v2 storage to v3 preserving all user customizations', async () => {
    expect(
      sanitizeSettings({ api: { decisionModel: 'gemini-decision-1' } }).api.decisionModel,
    ).toBe('gemini-decision-1');
    expect(
      sanitizeSettings({ api: { decisionModel: 'invalid-model-xyz' } }).api.decisionModel,
    ).toBe('gemini-decision-2');

    // Stored v2 settings (missing api.decisionModel) with user-customized thresholds & rules
    const v2Stored = {
      schemaVersion: 2,
      enabled: true,
      api: {
        geminiApiKey: 'test-gemini-v2-key',
        apiTier: 'paid',
        imageResolution: 'medium',
      },
      filter: {
        dimensions: {
          clickbait_hype: { id: 'clickbait_hype', enabled: true, threshold: 0.72, action: 'collapse' },
          ai_reply_bot: { id: 'ai_reply_bot', enabled: true, threshold: 0.90, action: 'stage_block' },
        },
        whitelistHandles: ['@Alice_Dev'],
        customRules: [
          {
            id: 'paid_course_shill',
            name: '付费课推广',
            instruction: '判断是否在推销 AI 付费课程或提示词资料包',
            threshold: 0.75,
            enabled: true,
            action: 'collapse',
            createdAt: 1_700_000_000_000,
          },
        ],
      },
    };

    await chrome.storage.local.set({ [XP_STORAGE_KEYS.SETTINGS]: v2Stored });
    const setMock = vi.mocked(chrome.storage.local.set);
    setMock.mockClear();

    const migrated = await getSettings();
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.api.decisionModel).toBe('gemini-decision-2');
    expect(migrated.api.factCheckModel).toBe('gemini-helium');
    expect(migrated.filter.intensityPreset).toBe('custom');
    expect(migrated.filter.calmPillStyle).toBe(true);
    expect(migrated.safety.showBadgeCount).toBe(false);
    expect(migrated.api.geminiApiKey).toBe('test-gemini-v2-key');
    expect(migrated.api.imageResolution).toBe('medium');
    // v2 customized thresholds MUST remain intact (never re-run v1->v2 rewrite!)
    expect(migrated.filter.dimensions.clickbait_hype.threshold).toBe(0.72);
    expect(migrated.filter.dimensions.ai_reply_bot.threshold).toBe(0.90);
    expect(migrated.filter.dimensions.ai_reply_bot.action).toBe('stage_block');
    expect(migrated.filter.whitelistHandles).toEqual(['alice_dev']);
    expect(migrated.filter.customRules).toHaveLength(1);
    expect(setMock).toHaveBeenCalledTimes(1);

    // Subsequent read sees schemaVersion === 5 and does not write again
    setMock.mockClear();
    await getSettings();
    expect(setMock).not.toHaveBeenCalled();

    // Verify TEST_API_KEY message accepts optional decisionModel
    const chosenModel: DecisionModelId = 'gemini-decision-2';
    const testKeyMsg: RuntimeMessage = {
      type: 'TEST_API_KEY',
      apiKey: 'test-gemini-v2-key',
      decisionModel: chosenModel,
    };
    expect(testKeyMsg.decisionModel).toBe('gemini-decision-2');
  });

  it('migrates v3 gemini-4-hydrogen factCheckModel to gemini-helium while preserving other settings', async () => {
    expect(
      sanitizeSettings({ api: { factCheckModel: 'gemini-4-hydrogen' } }).api.factCheckModel,
    ).toBe('gemini-helium');
    expect(
      sanitizeSettings({ api: { factCheckModel: 'gemini-3.5-flash-lite' } }).api.factCheckModel,
    ).toBe('gemini-3.5-flash-lite');
    expect(
      sanitizeSettings({ api: { factCheckModel: 'unknown-model' } }).api.factCheckModel,
    ).toBe('gemini-helium');

    const v3Stored = {
      schemaVersion: 3,
      enabled: true,
      api: {
        geminiApiKey: 'test-gemini-v3-key',
        apiTier: 'paid',
        decisionModel: 'gemini-decision-1',
        factCheckModel: 'gemini-4-hydrogen',
        imageResolution: 'low',
      },
      filter: {
        dimensions: {
          clickbait_hype: { id: 'clickbait_hype', enabled: true, threshold: 0.77, action: 'collapse' },
        },
        whitelistHandles: ['@Bob_Eng'],
      },
    };

    await chrome.storage.local.set({ [XP_STORAGE_KEYS.SETTINGS]: v3Stored });
    const setMock = vi.mocked(chrome.storage.local.set);
    setMock.mockClear();

    const migrated = await getSettings();
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.api.factCheckModel).toBe('gemini-helium');
    expect(migrated.api.decisionModel).toBe('gemini-decision-1');
    expect(migrated.api.geminiApiKey).toBe('test-gemini-v3-key');
    expect(migrated.filter.dimensions.clickbait_hype.threshold).toBe(0.77);
    expect(migrated.filter.intensityPreset).toBe('custom');
    expect(migrated.filter.calmPillStyle).toBe(true);
    expect(migrated.safety.showBadgeCount).toBe(false);
    expect(migrated.filter.whitelistHandles).toEqual(['bob_eng']);
    expect(setMock).toHaveBeenCalledTimes(1);

    // Subsequent read sees schemaVersion === 5 and does not write again
    setMock.mockClear();
    await getSettings();
    expect(setMock).not.toHaveBeenCalled();
  });

  it('applies 3-level intensity presets, detects custom drift, and migrates v4 to v5 cleanly', async () => {
    expect(detectIntensityPreset(DEFAULT_SETTINGS.filter)).toBe('balanced');
    expect(INTENSITY_PRESET_CONFIGS.gentle.thresholds.ai_reply_bot).toBe(0.90);
    expect(INTENSITY_PRESET_CONFIGS.strict.thresholds.ai_reply_bot).toBe(0.78);

    // Preserve user key, custom rule, and dimension enabled/action overrides when applying presets
    await updateSettings({
      api: { geminiApiKey: 'test-gemini-v5-key' },
      filter: {
        whitelistHandles: ['alice_dev'],
        dimensions: {
          toxic_shill_slop: { enabled: false, action: 'stage_block' },
        },
      },
    });

    const strictSettings = await updateSettings(buildIntensityPresetPatch('strict'));
    expect(strictSettings.filter.intensityPreset).toBe('strict');
    expect(strictSettings.filter.calmPillStyle).toBe(true);
    expect(strictSettings.filter.dimensions.clickbait_hype.threshold).toBe(0.56);
    expect(strictSettings.filter.dimensions.implausible_tech.threshold).toBe(0.60);
    expect(strictSettings.filter.dimensions.rehashed_old_tech.threshold).toBe(0.56);
    expect(strictSettings.filter.dimensions.engagement_bait.threshold).toBe(0.56);
    expect(strictSettings.filter.dimensions.toxic_shill_slop.threshold).toBe(0.60);
    expect(strictSettings.filter.dimensions.ai_reply_bot.threshold).toBe(0.78);
    expect(strictSettings.filter.builderProtectionThreshold).toBe(0.72);
    expect(strictSettings.filter.dimensions.genuine_builder.threshold).toBe(0.72);
    // Preserved user preferences
    expect(strictSettings.api.geminiApiKey).toBe('test-gemini-v5-key');
    expect(strictSettings.filter.whitelistHandles).toEqual(['alice_dev']);
    expect(strictSettings.filter.dimensions.toxic_shill_slop.enabled).toBe(false);
    expect(strictSettings.filter.dimensions.toxic_shill_slop.action).toBe('stage_block');
    expect(detectIntensityPreset(strictSettings.filter)).toBe('strict');

    // Applying gentle preset updates thresholds and switches to 'gentle'
    const gentleSettings = await updateSettings(buildIntensityPresetPatch('gentle'));
    expect(gentleSettings.filter.intensityPreset).toBe('gentle');
    expect(gentleSettings.filter.dimensions.clickbait_hype.threshold).toBe(0.78);
    expect(gentleSettings.filter.builderProtectionThreshold).toBe(0.58);
    expect(detectIntensityPreset(gentleSettings.filter)).toBe('gentle');

    // Tweaking a single threshold automatically transitions intensityPreset to 'custom'
    const drifted = await updateSettings({
      filter: {
        calmPillStyle: false,
        dimensions: { clickbait_hype: { threshold: 0.73 } },
      },
      safety: { showBadgeCount: true },
    });
    expect(drifted.filter.intensityPreset).toBe('custom');
    expect(drifted.filter.calmPillStyle).toBe(false);
    expect(drifted.safety.showBadgeCount).toBe(true);
    expect(detectIntensityPreset(drifted.filter)).toBe('custom');

    // v4 -> v5 migration: untouched balanced defaults infer 'balanced', calmPillStyle=true, showBadgeCount=false
    const v4Untouched = {
      schemaVersion: 4,
      enabled: true,
      api: { geminiApiKey: 'test-gemini-v4-key', factCheckModel: 'gemini-helium' },
      filter: {
        displayMode: 'slim_pill',
        dimensions: DEFAULT_SETTINGS.filter.dimensions,
        builderProtectionEnabled: true,
        builderProtectionThreshold: 0.65,
        whitelistHandles: ['@Alice_Dev'],
      },
      safety: { defaultQueueAction: 'block', dailyBlockLimit: 25 },
    };
    await chrome.storage.local.set({ [XP_STORAGE_KEYS.SETTINGS]: v4Untouched });
    const setMock = vi.mocked(chrome.storage.local.set);
    setMock.mockClear();

    const migratedBalanced = await getSettings();
    expect(migratedBalanced.schemaVersion).toBe(5);
    expect(migratedBalanced.filter.intensityPreset).toBe('balanced');
    expect(migratedBalanced.filter.calmPillStyle).toBe(true);
    expect(migratedBalanced.safety.showBadgeCount).toBe(false);
    expect(migratedBalanced.api.geminiApiKey).toBe('test-gemini-v4-key');
    expect(migratedBalanced.filter.whitelistHandles).toEqual(['alice_dev']);
    expect(setMock).toHaveBeenCalledTimes(1);

    // v4 -> v5 migration: customized thresholds infer 'custom' without overwriting user values
    const v4Custom = {
      ...v4Untouched,
      filter: {
        ...v4Untouched.filter,
        dimensions: {
          ...DEFAULT_SETTINGS.filter.dimensions,
          clickbait_hype: { id: 'clickbait_hype', enabled: true, threshold: 0.71, action: 'collapse' },
        },
      },
    };
    await chrome.storage.local.set({ [XP_STORAGE_KEYS.SETTINGS]: v4Custom });
    setMock.mockClear();

    const migratedCustom = await getSettings();
    expect(migratedCustom.schemaVersion).toBe(5);
    expect(migratedCustom.filter.intensityPreset).toBe('custom');
    expect(migratedCustom.filter.dimensions.clickbait_hype.threshold).toBe(0.71);
    expect(migratedCustom.filter.calmPillStyle).toBe(true);
    expect(migratedCustom.safety.showBadgeCount).toBe(false);
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it('migrates untouched v1 defaults to v2 calibrated thresholds while preserving user overrides', async () => {
    // 1. Untouched v1 payload upgrades every v1 default and persists migrated v2 on getSettings()
    const v1Stored = {
      schemaVersion: 1,
      enabled: true,
      api: { geminiApiKey: 'test-gemini-v1-key' },
      filter: {
        dimensions: {
          clickbait_hype: { id: 'clickbait_hype', enabled: true, threshold: 0.72, action: 'collapse' },
          implausible_tech: { id: 'implausible_tech', enabled: true, threshold: 0.72, action: 'collapse' },
          rehashed_old_tech: { id: 'rehashed_old_tech', enabled: true, threshold: 0.75, action: 'collapse' },
          ai_reply_bot: { id: 'ai_reply_bot', enabled: true, threshold: 0.70, action: 'stage_block' },
          engagement_bait: { id: 'engagement_bait', enabled: true, threshold: 0.72, action: 'collapse' },
          toxic_shill_slop: { id: 'toxic_shill_slop', enabled: true, threshold: 0.75, action: 'collapse' },
          genuine_builder: { id: 'genuine_builder', enabled: true, threshold: 0.65, action: 'collapse' },
        },
        scope: {
          scanForYou: true,
          scanReplies: true,
          scanFollowing: false,
          scanSearch: false,
          protectFollowing: true,
          protectFollowers: true,
          protectThreadOp: true,
        },
      },
    };

    await chrome.storage.local.set({ [XP_STORAGE_KEYS.SETTINGS]: v1Stored });
    const setMock = vi.mocked(chrome.storage.local.set);
    setMock.mockClear();

    const migrated = await getSettings();
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.api.decisionModel).toBe('gemini-decision-2');
    expect(migrated.api.factCheckModel).toBe('gemini-helium');
    expect(migrated.filter.intensityPreset).toBe('balanced');
    expect(migrated.filter.calmPillStyle).toBe(true);
    expect(migrated.safety.showBadgeCount).toBe(false);
    expect(migrated.api.geminiApiKey).toBe('test-gemini-v1-key');
    expect(migrated.filter.scope.hidePromotedAds).toBe(true);
    expect(migrated.filter.dimensions.clickbait_hype.threshold).toBe(0.65);
    expect(migrated.filter.dimensions.implausible_tech.threshold).toBe(0.68);
    expect(migrated.filter.dimensions.rehashed_old_tech.threshold).toBe(0.65);
    expect(migrated.filter.dimensions.engagement_bait.threshold).toBe(0.65);
    expect(migrated.filter.dimensions.toxic_shill_slop.threshold).toBe(0.68);
    expect(migrated.filter.dimensions.ai_reply_bot.threshold).toBe(0.85);
    expect(migrated.filter.dimensions.ai_reply_bot.action).toBe('collapse');
    expect(migrated.filter.dimensions.genuine_builder.threshold).toBe(0.65);
    // Persisted once on migration
    expect(setMock).toHaveBeenCalledTimes(1);

    // Subsequent getSettings() sees schemaVersion === 2 and performs zero extra writes
    setMock.mockClear();
    await getSettings();
    expect(setMock).not.toHaveBeenCalled();

    // 2. User-customized v1 dimensions are preserved while untouched v1 dims still upgrade
    const v1Customized = sanitizeSettings({
      schemaVersion: 1,
      filter: {
        dimensions: {
          clickbait_hype: { enabled: true, threshold: 0.81, action: 'collapse' }, // custom threshold
          implausible_tech: { enabled: true, threshold: 0.72, action: 'collapse' }, // v1 default -> 0.68
          rehashed_old_tech: { enabled: false, threshold: 0.75, action: 'collapse' }, // disabled + v1 default -> disabled + 0.65
          ai_reply_bot: { enabled: true, threshold: 0.78, action: 'stage_block' }, // custom threshold -> keep 0.78 + stage_block
          engagement_bait: { enabled: true, threshold: 0.72, action: 'stage_block' }, // v1 threshold + custom action -> 0.65 + stage_block
          toxic_shill_slop: { enabled: true, threshold: 0.75, action: 'collapse' }, // v1 default -> 0.68
        },
      },
    });
    expect(v1Customized.filter.dimensions.clickbait_hype.threshold).toBe(0.81);
    expect(v1Customized.filter.dimensions.implausible_tech.threshold).toBe(0.68);
    expect(v1Customized.filter.dimensions.rehashed_old_tech.enabled).toBe(false);
    expect(v1Customized.filter.dimensions.rehashed_old_tech.threshold).toBe(0.65);
    expect(v1Customized.filter.dimensions.ai_reply_bot.threshold).toBe(0.78);
    expect(v1Customized.filter.dimensions.ai_reply_bot.action).toBe('stage_block');
    expect(v1Customized.filter.dimensions.engagement_bait.threshold).toBe(0.65);
    expect(v1Customized.filter.dimensions.engagement_bait.action).toBe('stage_block');
    expect(v1Customized.filter.dimensions.toxic_shill_slop.threshold).toBe(0.68);

    // 3. Unversioned legacy payload (schemaVersion missing while dimensions exist) migrates v1 defaults
    const legacyUnversioned = sanitizeSettings({
      filter: {
        dimensions: {
          ai_reply_bot: { enabled: true, threshold: 0.70, action: 'stage_block' },
          clickbait_hype: { enabled: true, threshold: 0.72, action: 'collapse' },
        },
      },
    });
    expect(legacyUnversioned.filter.dimensions.ai_reply_bot.threshold).toBe(0.85);
    expect(legacyUnversioned.filter.dimensions.ai_reply_bot.action).toBe('collapse');
    expect(legacyUnversioned.filter.dimensions.clickbait_hype.threshold).toBe(0.65);

    // 4. Explicit v2 user choices matching old v1 numbers are NOT overwritten
    const explicitV2 = sanitizeSettings({
      schemaVersion: 2,
      filter: {
        dimensions: {
          clickbait_hype: { enabled: true, threshold: 0.72, action: 'collapse' },
          ai_reply_bot: { enabled: true, threshold: 0.70, action: 'stage_block' },
        },
      },
    });
    expect(explicitV2.filter.dimensions.clickbait_hype.threshold).toBe(0.72);
    expect(explicitV2.filter.dimensions.ai_reply_bot.threshold).toBe(0.70);
    expect(explicitV2.filter.dimensions.ai_reply_bot.action).toBe('stage_block');
  });

  it('supports v0.2 contract types for promoted ads, OP replies, retweets, and following override IPC', () => {
    const promotedSource: EvaluationSource = 'promoted_ad';
    const tweet: Partial<NormalizedTweet> = {
      tweetId: '2026001',
      isPromoted: true,
      repliedByOp: true,
      retweetedByHandle: 'friend_dev',
    };
    const msg: RuntimeMessage = {
      type: 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE',
      handle: '@example_user',
      unprotect: true,
      tweetId: '2026001',
    };
    const resp: RuntimeMessageResponseMap['TOGGLE_FOLLOWING_PROTECTION_OVERRIDE'] = {
      settings: toPublicSettings(DEFAULT_SETTINGS),
      unprotected: true,
    };

    expect(promotedSource).toBe('promoted_ad');
    expect(tweet.isPromoted).toBe(true);
    expect(tweet.repliedByOp).toBe(true);
    expect(tweet.retweetedByHandle).toBe('friend_dev');
    expect(msg.type).toBe('TOGGLE_FOLLOWING_PROTECTION_OVERRIDE');
    expect(resp.unprotected).toBe(true);
  });

  it('adds and removes normalized handles on whitelist and local mute lists', async () => {
    await addHandleToList('whitelistHandles', '@Alice_Dev');
    await addHandleToList('whitelistHandles', 'alice_dev'); // duplicate
    await addHandleToList('localMuteHandles', '@ReplyBot01');

    let settings = await getSettings();
    expect(settings.filter.whitelistHandles).toEqual(['alice_dev']);
    expect(settings.filter.localMuteHandles).toEqual(['replybot01']);

    settings = await removeHandleFromList('localMuteHandles', 'REPLYBOT01');
    expect(settings.filter.localMuteHandles).toEqual([]);
  });

  it('exports without API key by default and preserves existing key on import', async () => {
    const saved = await saveSettings({
      ...DEFAULT_SETTINGS,
      api: { ...DEFAULT_SETTINGS.api, geminiApiKey: 'test-gemini-secret-key' },
      filter: {
        ...DEFAULT_SETTINGS.filter,
        intensityPreset: 'strict',
        dimensions: {
          ...DEFAULT_SETTINGS.filter.dimensions,
          clickbait_hype: {
            ...DEFAULT_SETTINGS.filter.dimensions.clickbait_hype,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.clickbait_hype,
          },
          implausible_tech: {
            ...DEFAULT_SETTINGS.filter.dimensions.implausible_tech,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.implausible_tech,
          },
          rehashed_old_tech: {
            ...DEFAULT_SETTINGS.filter.dimensions.rehashed_old_tech,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.rehashed_old_tech,
          },
          engagement_bait: {
            ...DEFAULT_SETTINGS.filter.dimensions.engagement_bait,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.engagement_bait,
          },
          toxic_shill_slop: {
            ...DEFAULT_SETTINGS.filter.dimensions.toxic_shill_slop,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.toxic_shill_slop,
          },
          ai_reply_bot: {
            ...DEFAULT_SETTINGS.filter.dimensions.ai_reply_bot,
            threshold: INTENSITY_PRESET_CONFIGS.strict.thresholds.ai_reply_bot,
          },
          genuine_builder: {
            ...DEFAULT_SETTINGS.filter.dimensions.genuine_builder,
            threshold: INTENSITY_PRESET_CONFIGS.strict.builderProtectionThreshold,
          },
        },
        builderProtectionThreshold: INTENSITY_PRESET_CONFIGS.strict.builderProtectionThreshold,
        whitelistHandles: ['bob_eng'],
        localMuteHandles: ['spam_bot'],
        unprotectedFollowingHandles: ['noisy_friend'],
        customRules: [
          {
            id: 'crypto_shill',
            name: '币圈喊单',
            instruction: '判断是否在推广山寨币或合约带单',
            threshold: 0.78,
            enabled: true,
            action: 'stage_block',
            createdAt: 1_700_000_000_000,
          },
        ],
      },
    });

    const redactedJson = exportSettingsJson(saved, false);
    expect(redactedJson).not.toContain('test-gemini-secret-key');
    const parsedExport = JSON.parse(redactedJson);
    expect(parsedExport.app).toBe('xpurify');
    expect(parsedExport.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(typeof parsedExport.exportedAt).toBe('string');
    expect(parsedExport.settings.api.geminiApiKey).toBe('');
    expect(parsedExport.settings.filter.intensityPreset).toBe('strict');
    expect(parsedExport.settings.filter.whitelistHandles).toEqual(['bob_eng']);
    expect(parsedExport.settings.filter.localMuteHandles).toEqual(['spam_bot']);
    expect(parsedExport.settings.filter.unprotectedFollowingHandles).toEqual(['noisy_friend']);
    expect(parsedExport.settings.filter.customRules).toHaveLength(1);

    const withKeyJson = exportSettingsJson(saved, true);
    expect(withKeyJson).toContain('test-gemini-secret-key');

    const imported = importSettingsJson(redactedJson, saved);
    expect(imported.api.geminiApiKey).toBe('test-gemini-secret-key');
    expect(imported.filter.intensityPreset).toBe('strict');
    expect(imported.filter.whitelistHandles).toEqual(['bob_eng']);
    expect(imported.filter.localMuteHandles).toEqual(['spam_bot']);
    expect(imported.filter.unprotectedFollowingHandles).toEqual(['noisy_friend']);
    expect(imported.filter.customRules[0]?.name).toBe('币圈喊单');

    // Explicit non-empty API key in imported backup replaces local key
    const importedWithNewKey = importSettingsJson(
      JSON.stringify({
        app: 'xpurify',
        settings: { api: { geminiApiKey: 'new-migrated-key-456' } },
      }),
      saved,
    );
    expect(importedWithNewKey.api.geminiApiKey).toBe('new-migrated-key-456');

    expect(() => importSettingsJson('{invalid-json')).toThrow('配置文件不是有效的 JSON 格式');
  });

  it('imports partial and legacy v1/v3/v4 configs safely while preserving local API key', () => {
    const existing = {
      ...DEFAULT_SETTINGS,
      api: { ...DEFAULT_SETTINGS.api, geminiApiKey: 'local-kept-secret-key' },
    };

    // 1. Partial config with only intensityPreset ('strict') & handle lists
    const partialPreset = importSettingsJson(
      JSON.stringify({
        app: 'xpurify',
        settings: {
          filter: {
            intensityPreset: 'strict',
            whitelistHandles: ['@Alice_Dev', 'bob_eng'],
            localMuteHandles: ['@SpamBot'],
            customRules: [
              {
                name: '付费课推广',
                instruction: '判断是否在推销 AI 付费课程',
                threshold: 0.75,
                action: 'collapse',
              },
            ],
          },
        },
      }),
      existing,
    );
    expect(partialPreset.api.geminiApiKey).toBe('local-kept-secret-key');
    expect(partialPreset.filter.intensityPreset).toBe('strict');
    expect(partialPreset.filter.dimensions.clickbait_hype.threshold).toBe(0.56);
    expect(partialPreset.filter.dimensions.ai_reply_bot.threshold).toBe(0.78);
    expect(partialPreset.filter.builderProtectionThreshold).toBe(0.72);
    expect(partialPreset.filter.whitelistHandles).toEqual(['alice_dev', 'bob_eng']);
    expect(partialPreset.filter.localMuteHandles).toEqual(['spambot']);
    expect(partialPreset.filter.customRules).toHaveLength(1);

    // 2. Legacy v1 raw config (no envelope) migrates untouched v1 defaults cleanly
    const legacyV1 = importSettingsJson(
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        filter: {
          dimensions: {
            ai_reply_bot: { id: 'ai_reply_bot', enabled: true, threshold: 0.7, action: 'stage_block' },
            clickbait_hype: { id: 'clickbait_hype', enabled: true, threshold: 0.82, action: 'collapse' },
          },
        },
      }),
      existing,
    );
    expect(legacyV1.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(legacyV1.api.geminiApiKey).toBe('local-kept-secret-key');
    expect(legacyV1.filter.dimensions.ai_reply_bot.threshold).toBe(0.85);
    expect(legacyV1.filter.dimensions.ai_reply_bot.action).toBe('collapse');
    expect(legacyV1.filter.dimensions.clickbait_hype.threshold).toBe(0.82);

    // 3. Legacy v3 envelope with gemini-4-hydrogen migrates to gemini-helium
    const legacyV3 = importSettingsJson(
      JSON.stringify({
        app: 'xpurify',
        schemaVersion: 3,
        settings: {
          api: {
            factCheckModel: 'gemini-4-hydrogen',
            decisionModel: 'gemini-decision-1',
          },
          safety: {
            dailyBlockLimit: 30,
          },
        },
      }),
      existing,
    );
    expect(legacyV3.api.factCheckModel).toBe('gemini-helium');
    expect(legacyV3.api.decisionModel).toBe('gemini-decision-1');
    expect(legacyV3.api.geminiApiKey).toBe('local-kept-secret-key');
    expect(legacyV3.safety.dailyBlockLimit).toBe(30);
    expect(legacyV3.safety.showBadgeCount).toBe(false);
  });

  it('strictly rejects malformed, unrelated, out-of-range, or wrongly-typed JSON on import', () => {
    const invalidCases: Array<[string, RegExp | string]> = [
      ['', '配置文件内容为空'],
      ['   ', '配置文件内容为空'],
      ['{broken json', '配置文件不是有效的 JSON 格式'],
      ['[]', '配置文件顶层必须是 JSON 对象'],
      ['null', '配置文件顶层必须是 JSON 对象'],
      ['"hello"', '配置文件顶层必须是 JSON 对象'],
      ['{}', '配置文件内容为空或结构无效'],
      ['{"foo":"bar"}', '缺少有效的 XPurify 设置字段'],
      ['{"app":"other_ext","settings":{"enabled":true}}', '不支持的配置来源'],
      ['{"app":"xpurify","settings":"not_an_object"}', '"settings" 字段必须是有效的对象'],
      ['{"app":"xpurify","schemaVersion":0,"settings":{"enabled":true}}', '"schemaVersion"'],
      ['{"app":"xpurify","settings":{"enabled":"yes"}}', '"enabled"'],
      ['{"app":"xpurify","settings":{"api":{"apiTier":"enterprise"}}}', '"api.apiTier"'],
      ['{"app":"xpurify","settings":{"api":{"decisionModel":"gpt-4"}}}', '"api.decisionModel"'],
      ['{"app":"xpurify","settings":{"api":{"imageResolution":"ultra_4k"}}}', '"api.imageResolution"'],
      ['{"app":"xpurify","settings":{"api":{"factCheckModel":"unknown"}}}', '"api.factCheckModel"'],
      ['{"app":"xpurify","settings":{"api":{"maxImagesPerTweet":99}}}', '"api.maxImagesPerTweet"'],
      ['{"app":"xpurify","settings":{"filter":{"displayMode":"popup"}}}', '"filter.displayMode"'],
      ['{"app":"xpurify","settings":{"filter":{"intensityPreset":"turbo"}}}', '"filter.intensityPreset"'],
      ['{"app":"xpurify","settings":{"filter":{"calmPillStyle":"true"}}}', '"filter.calmPillStyle"'],
      ['{"app":"xpurify","settings":{"filter":{"whitelistHandles":"@alice"}}}', '"filter.whitelistHandles"'],
      ['{"app":"xpurify","settings":{"filter":{"whitelistHandles":[123]}}}', '"filter.whitelistHandles[0]"'],
      ['{"app":"xpurify","settings":{"filter":{"dimensions":{"unknown_dim":{"threshold":0.5}}}}}', '未知的内置过滤维度'],
      ['{"app":"xpurify","settings":{"filter":{"dimensions":{"clickbait_hype":{"threshold":1.5}}}}}', '超出允许范围'],
      ['{"app":"xpurify","settings":{"filter":{"dimensions":{"clickbait_hype":{"action":"nuke"}}}}}', '值无效'],
      ['{"app":"xpurify","settings":{"filter":{"customRules":"invalid"}}}', '"filter.customRules"'],
      ['{"app":"xpurify","settings":{"filter":{"customRules":[{"name":"only_name"}]}}}', 'instruction'],
      ['{"app":"xpurify","settings":{"filter":{"customRules":[{"name":"a","instruction":"b","action":"ban"}]}}}', 'action'],
      ['{"app":"xpurify","settings":{"safety":{"defaultQueueAction":"delete"}}}', '"safety.defaultQueueAction"'],
      ['{"app":"xpurify","settings":{"safety":{"minDelaySec":30,"maxDelaySec":10}}}', '不能小于'],
      ['{"app":"xpurify","settings":{"safety":{"minDelaySec":"fast"}}}', '"safety.minDelaySec"'],
    ];

    for (const [payload, expectedMsg] of invalidCases) {
      expect(() => importSettingsJson(payload, DEFAULT_SETTINGS)).toThrow(expectedMsg);
    }
  });

  it('persists circuit breaker, batch state, and rolling action window counts', async () => {
    const now = 1_700_000_000_000;
    await setCircuitBreakerState({
      tripped: true,
      trippedAt: now,
      resumeAt: now + 4 * 3600 * 1000,
      reason: 'X returned 429 Too Many Requests',
      httpStatus: 429,
    });

    const cb = await getCircuitBreakerState();
    expect(cb.tripped).toBe(true);
    expect(isCircuitBreakerActive(cb, now + 1000)).toBe(true);
    expect(isCircuitBreakerActive(cb, now + 4 * 3600 * 1000 + 1)).toBe(false);

    await setBatchExecutionState({
      running: true,
      paused: false,
      actionType: 'block',
      pendingHandles: ['@BotA', 'botb'],
      totalCount: 2,
      completedCount: 0,
      failedCount: 0,
      actionsLast15Min: 1,
      actionsToday: 3,
      startedAt: now,
    });
    const batch = await getBatchExecutionState();
    expect(batch.pendingHandles).toEqual(['bota', 'botb']);
    expect(batch.running).toBe(true);

    // Record actions across 15m and 24h boundaries
    await chrome.storage.local.set({
      [XP_STORAGE_KEYS.RECENT_ACTION_TIMESTAMPS]: [
        now - 25 * 3600 * 1000, // expired (>24h)
        now - 2 * 3600 * 1000, // within 24h, outside 15m
        now - 5 * 60 * 1000, // within 15m
      ],
    });
    const before = await getActionWindowCounts(now);
    expect(before).toEqual({ actionsLast15Min: 1, actionsToday: 2 });

    const after = await recordNativeActionTimestamp(now);
    expect(after).toEqual({ actionsLast15Min: 2, actionsToday: 3 });
  });
});

// ----------------------------------------------------------------------------
// IndexedDB Tests (`fake-indexeddb`)
// ----------------------------------------------------------------------------

describe('shared/db', () => {
  beforeEach(async () => {
    await resetDbConnectionForTests();
    await clearAllData();
  });

  afterEach(async () => {
    await clearAllData();
    await resetDbConnectionForTests();
  });

  it('stores, batch-reads, lists hidden, and TTL-prunes tweet decisions', async () => {
    const t1 = makeDecision('101', { evaluatedAt: 1_000, action: 'collapse' });
    const t2 = makeDecision('102', { evaluatedAt: 5_000, action: 'keep', primaryReason: undefined });
    const t3 = makeDecision('103', { evaluatedAt: 9_000, action: 'stage_block' });

    await putTweetDecision(t1);
    await putTweetDecisionsBatch([t2, t3]);

    const single = await getTweetDecision('101');
    expect(single?.primaryProbability).toBe(0.91);

    const batch = await getTweetDecisionsBatch(['101', '103', 'missing', '101']);
    expect(Object.keys(batch).sort()).toEqual(['101', '103']);

    const recent = await getRecentEvaluations(10);
    expect(recent.map((r) => r.tweetId)).toEqual(['103', '102', '101']);

    const hidden = await getRecentHiddenEvaluations(10);
    expect(hidden.map((r) => r.tweetId)).toEqual(['103', '101']);

    // Prune items older than 6_000 when nowMs = 10_000 -> cutoff = 4_000 -> deletes t1 (1_000)
    const deleted = await pruneExpiredDecisions(6_000, 10_000);
    expect(deleted).toBe(1);
    expect(await getTweetDecision('101')).toBeUndefined();
    expect(await getTweetDecision('102')).toBeDefined();
  });

  it('caches and retrieves Stage-2 fact-check results', async () => {
    const fc: FactCheckResult = {
      tweetId: '999',
      verdict: 'rehashed_old',
      verdictLabelZh: '旧闻翻炒',
      summaryZh: '该开源项目实际发布于 2023 年，并非今日新突破。',
      timelineNoteZh: 'GitHub 首次发布时间：2023-06',
      citations: [{ title: 'GitHub Repo', url: 'https://github.com/example/old-repo' }],
      modelUsed: 'gemini-helium',
      checkedAt: Date.now(),
    };

    await putFactCheck(fc);
    const loaded = await getFactCheck('999');
    expect(loaded?.verdict).toBe('rehashed_old');
    expect(loaded?.citations).toHaveLength(1);
  });

  it('tracks author repeat offenders and auto-escalates at threshold N', async () => {
    const r1 = await recordAuthorFlag({
      handle: '@HypeGuy',
      displayName: 'Hype Guy',
      reason: '博眼球 / 夸张标题党',
      isHype: true,
      tweetId: 't1',
      repeatThreshold: 3,
      autoLocalMute: true,
      nowMs: 1000,
    });
    expect(r1.reputation.flaggedCount).toBe(1);
    expect(r1.crossedThreshold).toBe(false);
    expect(r1.justAutoLocalMuted).toBe(false);

    const r2 = await recordAuthorFlag({
      handle: 'hypeguy',
      displayName: 'Hype Guy',
      reason: 'AI 自动回复 Bot',
      isAiBot: true,
      tweetId: 't2',
      repeatThreshold: 3,
      autoLocalMute: true,
      nowMs: 2000,
    });
    expect(r2.reputation.flaggedCount).toBe(2);
    expect(r2.crossedThreshold).toBe(false);

    const r3 = await recordAuthorFlag({
      handle: 'HypeGuy',
      displayName: 'Hype Guy',
      reason: '旧技术装新发现',
      isHype: true,
      tweetId: 't3',
      repeatThreshold: 3,
      autoLocalMute: true,
      nowMs: 3000,
    });
    expect(r3.reputation.flaggedCount).toBe(3);
    expect(r3.reputation.aiBotFlags).toBe(1);
    expect(r3.reputation.hypeFlags).toBe(2);
    expect(r3.crossedThreshold).toBe(true);
    expect(r3.justAutoLocalMuted).toBe(true);
    expect(r3.reputation.autoLocalMuted).toBe(true);

    const offenders = await getTopRepeatOffenders(10, 2);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]?.handleLower).toBe('hypeguy');

    // Trusting author clears autoLocalMuted
    const trusted = await recordAuthorTrust({ handle: '@HypeGuy' });
    expect(trusted.trustedCount).toBe(1);
    expect(trusted.autoLocalMuted).toBe(false);
    expect((await getAuthorReputation('hypeguy'))?.autoLocalMuted).toBe(false);
  });

  it('manages staging queue deduplication, status updates, and terminal state preservation', async () => {
    const item = await upsertStagingQueueItem(
      {
        handle: '@BotAlpha',
        displayName: 'Bot Alpha',
        reason: 'AI 自动回复 Bot',
        dimensionId: 'ai_reply_bot',
        confidence: 0.88,
        sourceTweetId: '500',
        sourceTweetSnippet: 'Spot on! This changes everything!',
        flaggedCount: 1,
      },
      1000,
    );
    expect(item.handleLower).toBe('botalpha');
    expect(item.status).toBe('pending');

    await updateStagingQueueStatus('botalpha', 'blocked', { executedAt: 2000, nowMs: 2000 });

    // Re-upserting without explicit status preserves terminal 'blocked' status
    const reupserted = await upsertStagingQueueItem(
      {
        handle: 'BotAlpha',
        displayName: 'Bot Alpha',
        reason: 'AI 自动回复 Bot',
        confidence: 0.94,
        sourceTweetId: '501',
        sourceTweetSnippet: 'Great insight!',
        flaggedCount: 2,
      },
      3000,
    );
    expect(reupserted.status).toBe('blocked');
    expect(reupserted.confidence).toBe(0.94);

    const pendingOnly = await listStagingQueue(['pending']);
    expect(pendingOnly).toHaveLength(0);

    const blockedOnly = await listStagingQueue(['blocked']);
    expect(blockedOnly).toHaveLength(1);

    await removeStagingQueueItem('botalpha');
    expect(await getStagingQueueItem('botalpha')).toBeUndefined();
  });

  it('records and prunes audit entries and accumulates daily usage stats', async () => {
    for (let i = 1; i <= 5; i++) {
      await appendAuditEntry({
        timestamp: i * 1000,
        action: 'native_block',
        handle: `bot_${i}`,
        method: 'dom_visible',
        success: true,
      });
    }

    const recent = await listRecentAuditEntries(3);
    expect(recent.map((e) => e.handle)).toEqual(['bot_5', 'bot_4', 'bot_3']);

    const pruned = await pruneAuditLog(2);
    expect(pruned).toBe(3);
    expect((await listRecentAuditEntries(10)).map((e) => e.handle)).toEqual(['bot_5', 'bot_4']);

    await incrementDailyUsage(
      {
        textInputTokens: 450,
        imageInputTokens: 280,
        stage1Calls: 1,
        hiddenTweets: 1,
        estimatedCostUsd: 0.000073,
      },
      '2026-12-14',
    );
    await incrementDailyUsage(
      {
        textInputTokens: 300,
        stage1Calls: 1,
        cacheHits: 2,
        estimatedCostUsd: 0.00003,
      },
      '2026-12-14',
    );

    const day = await getDailyUsage('2026-12-14');
    expect(day.textInputTokens).toBe(750);
    expect(day.imageInputTokens).toBe(280);
    expect(day.stage1Calls).toBe(2);
    expect(day.cacheHits).toBe(2);
    expect(day.estimatedCostUsd).toBeCloseTo(0.000103, 6);

    const week = await getRecentDailyUsage(7, new Date('2026-12-14T12:00:00').getTime());
    expect(week).toHaveLength(7);
    expect(week[6]?.date).toBe('2026-12-14');
    expect(week[6]?.stage1Calls).toBe(2);
    expect(week[6]?.aiBotsCaught).toBe(0);
  });

  it('counts only pending and failed entries in countActionableQueueItems and defaults missing aiBotsCaught safely', async () => {
    expect(
      countActionableQueueItems([
        { status: 'pending' },
        { status: 'failed' },
        { status: 'in_progress' },
        { status: 'blocked' },
        { status: 'muted' },
        { status: 'local_muted' },
        { status: 'dismissed' },
        { status: 'pending' },
      ]),
    ).toBe(3);

    // Increment aiBotsCaught on a fresh record and verify accumulation
    await incrementDailyUsage({ hiddenTweets: 3, aiBotsCaught: 2 }, '2026-12-15');
    await incrementDailyUsage({ hiddenTweets: 1, aiBotsCaught: 1 }, '2026-12-15');
    const usage = await getDailyUsage('2026-12-15');
    expect(usage.hiddenTweets).toBe(4);
    expect(usage.aiBotsCaught).toBe(3);
  });

  it('upgrades v1 IndexedDB to v2, creates by_action_evaluatedAt, and returns deterministic hidden evaluations', async () => {
    await resetDbConnectionForTests();
    await deleteDB(XP_DB_NAME);

    // Seed a v1 database without by_action_evaluatedAt
    const v1Db = await openDB(XP_DB_NAME, 1, {
      upgrade(db) {
        const decisions = db.createObjectStore(XP_DB_STORES.TWEET_DECISIONS, {
          keyPath: 'tweetId',
        });
        decisions.createIndex('by_evaluatedAt', 'evaluatedAt');
        decisions.createIndex('by_author', 'authorHandleLower');

        const fc = db.createObjectStore(XP_DB_STORES.FACT_CHECKS, { keyPath: 'tweetId' });
        fc.createIndex('by_checkedAt', 'checkedAt');

        const rep = db.createObjectStore(XP_DB_STORES.AUTHOR_REPUTATION, {
          keyPath: 'handleLower',
        });
        rep.createIndex('by_flaggedCount', 'flaggedCount');
        rep.createIndex('by_lastSeenAt', 'lastSeenAt');

        const staging = db.createObjectStore(XP_DB_STORES.STAGING_QUEUE, {
          keyPath: 'handleLower',
        });
        staging.createIndex('by_status', 'status');
        staging.createIndex('by_addedAt', 'addedAt');

        const audit = db.createObjectStore(XP_DB_STORES.ACTION_AUDIT_LOG, {
          keyPath: 'id',
          autoIncrement: true,
        });
        audit.createIndex('by_timestamp', 'timestamp');

        db.createObjectStore(XP_DB_STORES.DAILY_USAGE, { keyPath: 'date' });
      },
    });

    await v1Db.put(
      XP_DB_STORES.TWEET_DECISIONS,
      makeDecision('t_keep', { evaluatedAt: 5_000, action: 'keep', primaryReason: undefined }),
    );
    await v1Db.put(
      XP_DB_STORES.TWEET_DECISIONS,
      makeDecision('t_col_old', { evaluatedAt: 1_000, action: 'collapse' }),
    );
    await v1Db.put(
      XP_DB_STORES.TWEET_DECISIONS,
      makeDecision('t_tie_a', { evaluatedAt: 3_000, action: 'collapse' }),
    );
    await v1Db.put(
      XP_DB_STORES.TWEET_DECISIONS,
      makeDecision('t_tie_b', { evaluatedAt: 3_000, action: 'stage_block' }),
    );
    await v1Db.put(
      XP_DB_STORES.TWEET_DECISIONS,
      makeDecision('t_stage_new', { evaluatedAt: 4_000, action: 'stage_block' }),
    );
    v1Db.close();

    // Reopen at v2 via getDb()
    const v2Db = await getDb();
    expect(v2Db.version).toBe(XP_DB_VERSION);
    expect(v2Db.version).toBe(2);

    const tx = v2Db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readonly');
    expect(tx.store.indexNames.contains('by_action_evaluatedAt')).toBe(true);
    await tx.done;

    // Preserved all records including 'keep'
    expect(await getTweetDecision('t_keep')).toBeDefined();

    // Returns hidden items in descending evaluatedAt order with deterministic tweetId descending tie-breaking
    const hiddenAll = await getRecentHiddenEvaluations(10);
    expect(hiddenAll.map((r) => r.tweetId)).toEqual([
      't_stage_new',
      't_tie_b',
      't_tie_a',
      't_col_old',
    ]);

    const hiddenTop2 = await getRecentHiddenEvaluations(2);
    expect(hiddenTop2.map((r) => r.tweetId)).toEqual(['t_stage_new', 't_tie_b']);

    expect(await getRecentHiddenEvaluations(0)).toEqual([]);
  });

  it('uses by_status index for listStagingQueue and countStagingQueueByStatus with deduplication and updatedAt sort', async () => {
    await upsertStagingQueueItem(
      {
        handle: 'pending_old',
        displayName: 'Pending Old',
        reason: 'Bot',
        confidence: 0.9,
        sourceTweetId: '1',
        sourceTweetSnippet: 's1',
        flaggedCount: 1,
        status: 'pending',
      },
      1_000,
    );
    await upsertStagingQueueItem(
      {
        handle: 'in_progress_mid',
        displayName: 'In Progress',
        reason: 'Bot',
        confidence: 0.9,
        sourceTweetId: '2',
        sourceTweetSnippet: 's2',
        flaggedCount: 2,
        status: 'in_progress',
      },
      2_000,
    );
    await upsertStagingQueueItem(
      {
        handle: 'pending_new',
        displayName: 'Pending New',
        reason: 'Bot',
        confidence: 0.9,
        sourceTweetId: '3',
        sourceTweetSnippet: 's3',
        flaggedCount: 3,
        status: 'pending',
      },
      3_000,
    );
    await upsertStagingQueueItem(
      {
        handle: 'blocked_latest',
        displayName: 'Blocked',
        reason: 'Bot',
        confidence: 0.9,
        sourceTweetId: '4',
        sourceTweetSnippet: 's4',
        flaggedCount: 4,
        status: 'blocked',
      },
      4_000,
    );

    const active = await listStagingQueue(['pending', 'in_progress', 'pending']);
    expect(active.map((i) => i.handleLower)).toEqual([
      'pending_new',
      'in_progress_mid',
      'pending_old',
    ]);

    expect(await countStagingQueueByStatus(['pending', 'in_progress'])).toBe(active.length);
    expect(await countStagingQueueByStatus(['pending', 'pending'])).toBe(2);
    expect(await countStagingQueueByStatus(['dismissed'])).toBe(0);
    expect(await countStagingQueueByStatus([])).toBe(0);

    const all = await listStagingQueue();
    expect(all.map((i) => i.handleLower)).toEqual([
      'blocked_latest',
      'pending_new',
      'in_progress_mid',
      'pending_old',
    ]);
  });

  it('prunes audit log accurately for maxEntries = 2, duplicate timestamps, and maxEntries = 0', async () => {
    await appendAuditEntry({ timestamp: 1_000, action: 'stage_enqueue', handle: 'a1', method: 'system', success: true });
    await appendAuditEntry({ timestamp: 2_000, action: 'stage_enqueue', handle: 'a2', method: 'system', success: true });
    await appendAuditEntry({ timestamp: 2_000, action: 'stage_enqueue', handle: 'a3', method: 'system', success: true });
    await appendAuditEntry({ timestamp: 3_000, action: 'stage_enqueue', handle: 'a4', method: 'system', success: true });

    expect(await pruneAuditLog(10)).toBe(0);
    expect(await pruneAuditLog(2)).toBe(2);
    const remaining = await listRecentAuditEntries(10);
    expect(remaining).toHaveLength(2);
    expect(remaining[0]?.handle).toBe('a4');
    expect(remaining[1]?.timestamp).toBe(2_000);

    // pruneAuditLog(0) deletes all remaining entries without throwing on cursor.advance(0)
    expect(await pruneAuditLog(0)).toBe(2);
    expect(await listRecentAuditEntries(10)).toEqual([]);
    expect(await pruneAuditLog(0)).toBe(0);
  });

  it('batch-reads author reputations and pre-read decisions/reputations in one transaction', async () => {
    await putTweetDecision(makeDecision('pre_1', { evaluatedAt: 1_000, action: 'keep' }));
    await putAuthorReputation({
      handleLower: 'rep_user',
      handle: 'Rep_User',
      displayName: 'Rep User',
      flaggedCount: 2,
      aiBotFlags: 1,
      hypeFlags: 1,
      trustedCount: 0,
      autoLocalMuted: false,
      firstSeenAt: 1_000,
      lastSeenAt: 2_000,
      sampleReasons: ['标题党'],
    });

    const reps = await getAuthorReputationsBatch(['@Rep_User', 'rep_user', 'missing_user']);
    expect(Object.keys(reps)).toEqual(['rep_user']);
    expect(reps.rep_user?.flaggedCount).toBe(2);

    const preRead = await getEvaluationPreReadBatch(['pre_1', 'missing_tweet'], ['@Rep_User']);
    expect(Object.keys(preRead.decisions)).toEqual(['pre_1']);
    expect(Object.keys(preRead.reputations)).toEqual(['rep_user']);
  });
});

// ----------------------------------------------------------------------------
// Local Keyword & Regex Mute Tests
// ----------------------------------------------------------------------------

describe('shared/keyword-matcher', () => {
  it('normalizes and deduplicates mutedKeywords in sanitizeSettings while staying compatible with legacy settings', () => {
    // Legacy stored settings without mutedKeywords default safely to []
    const legacySanitized = sanitizeSettings({
      schemaVersion: 4,
      filter: { whitelistHandles: ['alice'] },
    });
    expect(legacySanitized.filter.mutedKeywords).toEqual([]);

    const overlyLong = 'a'.repeat(MAX_MUTED_KEYWORD_LENGTH + 1);
    const normalized = normalizeMutedKeywordList([
      '  #Giveaway  ',
      '#giveaway',
      'FREE AIRDROP',
      'free airdrop',
      '/\\b(airdrop|presale)\\b/i',
      '/\\b(airdrop|presale)\\b/i',
      '   ',
      overlyLong,
      42,
    ]);
    expect(normalized).toEqual([
      '#Giveaway',
      'FREE AIRDROP',
      '/\\b(airdrop|presale)\\b/i',
    ]);

    const sanitized = sanitizeSettings({
      filter: {
        mutedKeywords: ['  Crypto  ', 'crypto', '/BREAKING/i', '/BREAKING/i', ''],
      },
    });
    expect(sanitized.filter.mutedKeywords).toEqual(['Crypto', '/BREAKING/i']);
  });

  it('validates plain keywords and /regex/ patterns and rejects invalid/ReDoS regexes structurally', () => {
    // Safe plain keywords & everyday regexes stay accepted
    expect(validateMutedKeyword('免费领资料').ok).toBe(true);
    expect(validateMutedKeyword('/\\b(airdrop|giveaway)\\b/i')).toMatchObject({
      ok: true,
      isRegex: true,
      normalized: '/\\b(airdrop|giveaway)\\b/i',
    });
    expect(validateMutedKeyword('/^GM\\b/i').ok).toBe(true);
    expect(validateMutedKeyword('/crypto\\s+alpha/i').ok).toBe(true);
    expect(validateMutedKeyword('/ExactCase/').ok).toBe(true);
    expect(validateMutedKeyword('/\\p{Script=Han}+/u').ok).toBe(true);
    expect(validateMutedKeyword('/[a+b|c]+/i').ok).toBe(true);
    expect(validateMutedKeyword('/(?:https?:\\/\\/)?t\\.co/i').ok).toBe(true);

    // Empty, invalid syntax, unsupported flags, overly long
    expect(validateMutedKeyword('   ').ok).toBe(false);
    expect(validateMutedKeyword('//').ok).toBe(false);
    expect(validateMutedKeyword('//i').ok).toBe(false);
    expect(validateMutedKeyword('/[unclosed/i').ok).toBe(false);
    expect(validateMutedKeyword('/spam/g').ok).toBe(false);
    expect(validateMutedKeyword('x'.repeat(MAX_MUTED_KEYWORD_LENGTH + 5)).ok).toBe(false);
    expect(validateMutedKeyword(`/${'a'.repeat(MAX_MUTED_REGEX_PATTERN_LENGTH + 1)}/`).ok).toBe(
      false,
    );

    // Structural ReDoS rejections: nested quantifiers at any depth, quantified alternations,
    // multiple unbounded quantifiers/wildcards, backreferences, lookarounds, excessive bounds
    const unsafeRegexes = [
      '/(a+)+/i',
      '/((a+))+/',
      '/(((a*)))+/',
      '/(a{1,5})+/',
      '/(a+){2,}/',
      '/(a|aa)+/',
      '/(ab|a)+/i',
      '/((a|aa))+/',
      '/.*.*.*.*x/',
      '/.*.*x/',
      '/a+b+c+d/',
      '/(?=foo)bar/',
      '/(?!foo)bar/',
      '/(?<=foo)bar/',
      '/(?<!foo)bar/',
      '/(a)\\1/',
      '/(?<g>a)\\k<g>/',
      '/a{1,100}/',
    ];
    for (const pattern of unsafeRegexes) {
      expect(validateMutedKeyword(pattern).ok, `Expected unsafe regex to be rejected: ${pattern}`).toBe(
        false,
      );
      expect(compileMutedKeywordMatcher(pattern), `Expected null matcher for: ${pattern}`).toBeNull();
    }
  });

  it('caches compiled regex matchers in a bounded Map and avoids redundant RegExp compilation', () => {
    clearMutedKeywordMatcherCache();
    const OriginalRegExp = globalThis.RegExp;
    let compiledCount = 0;

    class SpyRegExp extends OriginalRegExp {
      constructor(pattern: string | RegExp, flags?: string) {
        super(pattern, flags);
        compiledCount += 1;
      }
    }
    vi.stubGlobal('RegExp', SpyRegExp);

    try {
      const pattern = '/crypto\\s+alpha/i';
      const m1 = compileMutedKeywordMatcher(pattern);
      const m2 = compileMutedKeywordMatcher(pattern);
      expect(m1).not.toBeNull();
      expect(m2).toBe(m1);
      expect(compiledCount).toBe(1);

      // Matching across multiple tweets reuses the cached matcher with zero extra compilations
      for (let idx = 0; idx < 10; idx++) {
        expect(
          matchMutedKeyword({ text: `Hot CRYPTO   ALPHA #${idx}`, hashtags: [] }, [pattern]),
        ).toBe(pattern);
      }
      expect(compiledCount).toBe(1);

      // Invalid entries are also cached as null without re-compiling
      expect(compileMutedKeywordMatcher('/[bad_regex/')).toBeNull();
      const countAfterBad = compiledCount;
      expect(compileMutedKeywordMatcher('/[bad_regex/')).toBeNull();
      expect(compiledCount).toBe(countAfterBad);
    } finally {
      vi.unstubAllGlobals();
    }

    // Bounded cache eviction keeps size <= MAX_MUTED_KEYWORD_CACHE_SIZE
    clearMutedKeywordMatcherCache();
    for (let i = 0; i < MAX_MUTED_KEYWORD_CACHE_SIZE + 50; i++) {
      compileMutedKeywordMatcher(`keyword_${i}`);
    }
    expect(getMutedKeywordMatcherCacheSize()).toBe(MAX_MUTED_KEYWORD_CACHE_SIZE);
    clearMutedKeywordMatcherCache();
  });

  it('validates filter.mutedKeywords during importSettingsJson and normalizes valid entries', () => {
    expect(() =>
      importSettingsJson(
        JSON.stringify({
          app: 'xpurify',
          settings: { filter: { mutedKeywords: 'not-an-array' } },
        }),
        DEFAULT_SETTINGS,
      ),
    ).toThrow(/filter\.mutedKeywords/);

    expect(() =>
      importSettingsJson(
        JSON.stringify({
          app: 'xpurify',
          settings: { filter: { mutedKeywords: ['#giveaway', 123] } },
        }),
        DEFAULT_SETTINGS,
      ),
    ).toThrow(/filter\.mutedKeywords/);

    const imported = importSettingsJson(
      JSON.stringify({
        app: 'xpurify',
        settings: {
          filter: {
            mutedKeywords: ['  #Giveaway ', '#giveaway', '/^GM\\b/i'],
          },
        },
      }),
      DEFAULT_SETTINGS,
    );
    expect(imported.filter.mutedKeywords).toEqual(['#Giveaway', '/^GM\\b/i']);
  });

  it('matches plain case-insensitive keywords, hashtags, and regexes while gracefully ignoring invalid regexes', () => {
    const patterns = [
      '/[invalid_regex/',
      '//i',
      '/(a+)+/',
      '/(a|aa)+/',
      '/.*.*.*.*x/',
      '免费领资料',
      '#giveaway',
      '/ExactToken/',
      '/\\b(airdrop|presale)\\b/i',
      '/^GM\\b/i',
      '/crypto\\s+alpha/i',
    ];

    // Plain case-insensitive match (with invalid/ReDoS regexes ahead of it)
    expect(
      matchMutedKeyword({ text: '点赞评论 免费领资料 立即领取', hashtags: [] }, patterns),
    ).toBe('免费领资料');

    // Hashtag match (even if only present in tweet.hashtags)
    expect(
      matchMutedKeyword({ text: 'Check this out!', hashtags: ['Giveaway'] }, patterns),
    ).toBe('#giveaway');

    // Case-sensitive /pattern/
    expect(
      matchMutedKeyword({ text: 'Claim exacttoken now', hashtags: [] }, patterns),
    ).toBeNull();
    expect(
      matchMutedKeyword({ text: 'Claim ExactToken now', hashtags: [] }, patterns),
    ).toBe('/ExactToken/');

    // Case-insensitive /pattern/i & safe everyday regexes
    expect(
      matchMutedKeyword({ text: 'Huge PRESALE live right now!', hashtags: [] }, patterns),
    ).toBe('/\\b(airdrop|presale)\\b/i');
    expect(
      matchMutedKeyword({ text: 'GM builders, have a great day', hashtags: [] }, patterns),
    ).toBe('/^GM\\b/i');
    expect(
      matchMutedKeyword({ text: 'Exclusive crypto   alpha thread', hashtags: [] }, patterns),
    ).toBe('/crypto\\s+alpha/i');

    // User-facing reason formatting
    expect(formatMutedKeywordReason('#giveaway')).toBe('本地关键词：#giveaway');
    expect(formatMutedKeywordReason('/\\bairdrop\\b/i')).toBe('本地正则：/\\bairdrop\\b/i');
  });
});

describe('Temporary Pause / Snooze helpers & settings persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('evaluates snooze active state, remaining time, and Chinese formatting accurately', () => {
    const now = 1_700_000_000_000;
    expect(isFilteringSnoozed({ enabled: true, snoozeUntil: undefined }, now)).toBe(false);
    expect(isFilteringActive({ enabled: true, snoozeUntil: undefined }, now)).toBe(true);
    expect(getRemainingSnoozeMs({ enabled: true, snoozeUntil: undefined }, now)).toBe(0);

    // Active snooze 14 minutes in the future
    const future = now + 14 * 60_000;
    expect(isFilteringSnoozed({ enabled: true, snoozeUntil: future }, now)).toBe(true);
    expect(isFilteringActive({ enabled: true, snoozeUntil: future }, now)).toBe(false);
    expect(getRemainingSnoozeMs({ enabled: true, snoozeUntil: future }, now)).toBe(14 * 60_000);

    // Disabled globally overrides snooze
    expect(isFilteringSnoozed({ enabled: false, snoozeUntil: future }, now)).toBe(false);
    expect(isFilteringActive({ enabled: false, snoozeUntil: future }, now)).toBe(false);
    expect(getRemainingSnoozeMs({ enabled: false, snoozeUntil: future }, now)).toBe(0);

    // Expired snooze (equal or past)
    expect(isFilteringSnoozed({ enabled: true, snoozeUntil: now }, now)).toBe(false);
    expect(isFilteringActive({ enabled: true, snoozeUntil: now }, now)).toBe(true);
    expect(isFilteringSnoozed({ enabled: true, snoozeUntil: now - 5_000 }, now)).toBe(false);

    // Formatting
    expect(formatRemainingSnoozeZh(0)).toBe('即将恢复');
    expect(formatRemainingSnoozeZh(30_000)).toBe('不到 1 分钟');
    expect(formatRemainingSnoozeZh(14 * 60_000)).toBe('14 分钟');
    expect(formatRemainingSnoozeZh(60 * 60_000)).toBe('1 小时');
    expect(formatRemainingSnoozeZh(75 * 60_000)).toBe('1 小时 15 分钟');
  });

  it('sanitizes, merges, projects, and exports snoozeUntil cleanly', () => {
    const future = Date.now() + 900_000;
    const snoozed = mergeSettingsPatch(DEFAULT_SETTINGS, { snoozeUntil: future });
    expect(snoozed.snoozeUntil).toBe(Math.floor(future));
    expect(toPublicSettings(snoozed).snoozeUntil).toBe(Math.floor(future));

    // Unrelated filter patch preserves active snoozeUntil
    const afterFilterPatch = mergeSettingsPatch(snoozed, {
      filter: { scope: { scanForYou: false } },
    });
    expect(afterFilterPatch.snoozeUntil).toBe(Math.floor(future));

    // Clearing snooze via snoozeUntil: 0 removes the field
    const resumed = mergeSettingsPatch(snoozed, { snoozeUntil: 0 });
    expect(resumed.snoozeUntil).toBeUndefined();
    expect('snoozeUntil' in resumed).toBe(false);

    // Toggling enabled manually clears snoozeUntil
    const disabled = mergeSettingsPatch(snoozed, { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(disabled.snoozeUntil).toBeUndefined();

    // Exported config omits ephemeral snoozeUntil
    const exported = JSON.parse(exportSettingsJson(snoozed));
    expect(exported.settings.snoozeUntil).toBeUndefined();

    // Sanitizer ignores invalid/negative snoozeUntil
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, snoozeUntil: -100 }).snoozeUntil).toBeUndefined();
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, snoozeUntil: Number.NaN }).snoozeUntil).toBeUndefined();
  });

  it('automatically clears already-expired snoozeUntil on getSettings and persists cleanup', async () => {
    const { mockChrome, store } = createMockChromeStorage();
    vi.stubGlobal('chrome', mockChrome);

    const now = 1_750_000_000_000;
    const expiredTs = now - 60_000;
    await saveSettings({ ...DEFAULT_SETTINGS, enabled: true, snoozeUntil: expiredTs });

    // Before reading at `now`, raw storage holds expired snoozeUntil
    expect((store.get(XP_STORAGE_KEYS.SETTINGS) as { snoozeUntil?: number }).snoozeUntil).toBe(
      expiredTs,
    );

    const loaded = await getSettings(now);
    expect(loaded.snoozeUntil).toBeUndefined();
    expect(isFilteringActive(loaded, now)).toBe(true);

    // Cleanup was persisted back to chrome.storage.local
    expect(
      (store.get(XP_STORAGE_KEYS.SETTINGS) as { snoozeUntil?: number }).snoozeUntil,
    ).toBeUndefined();
  });
});


