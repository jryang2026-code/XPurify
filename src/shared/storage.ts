import {
  ALL_BUILT_IN_DIMENSION_IDS,
  DEFAULT_BATCH_EXECUTION_STATE,
  DEFAULT_CIRCUIT_BREAKER_STATE,
  DEFAULT_SETTINGS,
  DIMENSION_METADATA,
  INTENSITY_PRESET_CONFIGS,
  NEGATIVE_DIMENSION_IDS,
  SAFETY_LIMIT_BOUNDS,
  SETTINGS_SCHEMA_VERSION,
  XP_STORAGE_KEYS,
  createDefaultDimensions,
} from './constants';
import { normalizeMutedKeywordList } from './keyword-matcher';
import type {
  ApiTierMode,
  BatchExecutionState,
  BuiltInDimensionId,
  CircuitBreakerState,
  CustomRule,
  DecisionModelId,
  DeepPartial,
  DimensionAction,
  DimensionConfig,
  ExtensionSettings,
  FactCheckModelId,
  FilterIntensityPreset,
  FilterSettings,
  HiddenDisplayMode,
  ImageResolutionMode,
  NativeActionPreference,
  PublicExtensionSettings,
  StagingQueueItem,
} from './types';

// ----------------------------------------------------------------------------
// Pure Sanitization & Normalization Utilities
// ----------------------------------------------------------------------------

export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, '').toLowerCase();
}

export function normalizeHandleList(handles: unknown): string[] {
  if (!Array.isArray(handles)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of handles) {
    if (typeof item !== 'string') continue;
    const norm = normalizeHandle(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/**
 * Counts staging queue entries that still require user review or retry
 * (`pending` and `failed`). Shared across Popup, Side Panel, and toolbar badge.
 */
export function countActionableQueueItems(
  items: readonly Pick<StagingQueueItem, 'status'>[],
): number {
  let count = 0;
  for (const item of items) {
    if (item.status === 'pending' || item.status === 'failed') {
      count++;
    }
  }
  return count;
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNumber(value, min, max, fallback));
}

export function sanitizeSnoozeUntil(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

/**
 * Returns true when filtering is globally enabled AND currently paused by an
 * unexpired temporary snooze timestamp.
 */
export function isFilteringSnoozed(
  settings: Pick<ExtensionSettings, 'enabled' | 'snoozeUntil'>,
  nowMs = Date.now(),
): boolean {
  if (!settings.enabled) return false;
  return (
    typeof settings.snoozeUntil === 'number' &&
    Number.isFinite(settings.snoozeUntil) &&
    settings.snoozeUntil > nowMs
  );
}

/**
 * Returns true when filtering should actively scan and collapse tweets
 * (globally enabled and not currently snoozed).
 */
export function isFilteringActive(
  settings: Pick<ExtensionSettings, 'enabled' | 'snoozeUntil'>,
  nowMs = Date.now(),
): boolean {
  return settings.enabled && !isFilteringSnoozed(settings, nowMs);
}

/**
 * Returns remaining snooze duration in milliseconds (0 when not snoozed or expired).
 */
export function getRemainingSnoozeMs(
  settings: Pick<ExtensionSettings, 'enabled' | 'snoozeUntil'>,
  nowMs = Date.now(),
): number {
  if (!isFilteringSnoozed(settings, nowMs)) return 0;
  return Math.max(0, (settings.snoozeUntil as number) - nowMs);
}

/**
 * Formats remaining snooze time in concise Chinese (e.g. "14 分钟", "1 小时", "不到 1 分钟").
 */
export function formatRemainingSnoozeZh(remainingMs: number): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return '即将恢复';
  }
  if (remainingMs < 60_000) {
    return '不到 1 分钟';
  }
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes} 分钟`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
}

export function sanitizeRuleId(rawId: unknown, fallbackIndex = 0): string {
  const base =
    typeof rawId === 'string'
      ? rawId
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, '_')
          .replace(/_+/g, '_')
          .slice(0, 48)
      : '';
  return base.length > 0 ? base : `rule_${Date.now()}_${fallbackIndex}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

const VALID_DISPLAY_MODES: readonly HiddenDisplayMode[] = ['slim_pill', 'blur_tag', 'full_hide'];
const PRESET_ORDER: readonly Exclude<FilterIntensityPreset, 'custom'>[] = [
  'gentle',
  'balanced',
  'strict',
];
const VALID_API_TIERS: readonly ApiTierMode[] = ['paid', 'free'];
const VALID_DECISION_MODELS: readonly DecisionModelId[] = [
  'gemini-decision-2',
  'gemini-decision-1',
];
const VALID_IMAGE_RES: readonly ImageResolutionMode[] = ['off', 'low', 'medium'];
const VALID_FACT_CHECK_MODELS: readonly FactCheckModelId[] = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
];
const VALID_DIMENSION_ACTIONS: readonly DimensionAction[] = ['collapse', 'stage_block'];
const VALID_NATIVE_ACTIONS: readonly NativeActionPreference[] = ['block', 'mute', 'local_mute'];

/**
 * Exact v0.1 (schemaVersion 1) dimension defaults used for non-destructive
 * smart migration to v0.2 calibrated thresholds while preserving user overrides.
 */
const V1_DIMENSION_DEFAULTS: Partial<
  Record<BuiltInDimensionId, { threshold: number; action: DimensionAction }>
> = {
  clickbait_hype: { threshold: 0.72, action: 'collapse' },
  implausible_tech: { threshold: 0.72, action: 'collapse' },
  rehashed_old_tech: { threshold: 0.75, action: 'collapse' },
  ai_reply_bot: { threshold: 0.70, action: 'stage_block' },
  engagement_bait: { threshold: 0.72, action: 'collapse' },
  toxic_shill_slop: { threshold: 0.75, action: 'collapse' },
};

function sanitizeCustomRules(raw: unknown): CustomRule[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const rules: CustomRule[] = [];

  for (let i = 0; i < raw.length; i++) {
    const rec = asRecord(raw[i]);
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 80) : '';
    const instruction =
      typeof rec.instruction === 'string' ? rec.instruction.trim().slice(0, 800) : '';
    if (!name || !instruction) continue;

    let id = sanitizeRuleId(rec.id, i);
    while (seenIds.has(id)) {
      id = `${id.slice(0, 42)}_${i}`;
    }
    seenIds.add(id);

    const rule: CustomRule = {
      id,
      name,
      instruction,
      threshold: clampNumber(
        rec.threshold,
        SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
        SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
        0.72,
      ),
      enabled: asBool(rec.enabled, true),
      action: asEnum(rec.action, VALID_DIMENSION_ACTIONS, 'collapse'),
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now(),
    };

    if (typeof rec.trueDescription === 'string' && rec.trueDescription.trim()) {
      rule.trueDescription = rec.trueDescription.trim().slice(0, 400);
    }
    if (typeof rec.falseDescription === 'string' && rec.falseDescription.trim()) {
      rule.falseDescription = rec.falseDescription.trim().slice(0, 400);
    }

    rules.push(rule);
  }

  return rules;
}

/**
 * Builds a partial settings patch applying one of the 3 built-in intensity presets
 * (`gentle` | `balanced` | `strict`) without touching user API keys, whitelist,
 * custom rules, or per-dimension enabled/action overrides.
 */
export function buildIntensityPresetPatch(
  preset: Exclude<FilterIntensityPreset, 'custom'>,
): DeepPartial<ExtensionSettings> {
  const cfg = INTENSITY_PRESET_CONFIGS[preset];
  return {
    filter: {
      intensityPreset: preset,
      calmPillStyle: cfg.calmPillStyle,
      builderProtectionThreshold: cfg.builderProtectionThreshold,
      dimensions: {
        clickbait_hype: { threshold: cfg.thresholds.clickbait_hype },
        implausible_tech: { threshold: cfg.thresholds.implausible_tech },
        rehashed_old_tech: { threshold: cfg.thresholds.rehashed_old_tech },
        engagement_bait: { threshold: cfg.thresholds.engagement_bait },
        toxic_shill_slop: { threshold: cfg.thresholds.toxic_shill_slop },
        ai_reply_bot: { threshold: cfg.thresholds.ai_reply_bot },
        genuine_builder: { threshold: cfg.builderProtectionThreshold },
      },
    },
  };
}

/**
 * Infers which built-in intensity preset matches the current thresholds,
 * or returns `'custom'` when any threshold differs from all 3 presets.
 */
export function detectIntensityPreset(
  filter: Pick<FilterSettings, 'dimensions' | 'builderProtectionThreshold'>,
): FilterIntensityPreset {
  for (const presetId of PRESET_ORDER) {
    const cfg = INTENSITY_PRESET_CONFIGS[presetId];
    if (Math.abs(filter.builderProtectionThreshold - cfg.builderProtectionThreshold) >= 1e-6) {
      continue;
    }
    const allNegMatch = NEGATIVE_DIMENSION_IDS.every(
      (id) => Math.abs(filter.dimensions[id].threshold - cfg.thresholds[id]) < 1e-6,
    );
    if (allNegMatch) {
      return presetId;
    }
  }
  return 'custom';
}

export function sanitizeSettings(raw: unknown): ExtensionSettings {
  const root = asRecord(raw);
  const rawApi = asRecord(root.api);
  const rawFilter = asRecord(root.filter);
  const rawDimensions = asRecord(rawFilter.dimensions);
  const rawEscalation = asRecord(rawFilter.escalation);
  const rawScope = asRecord(rawFilter.scope);
  const rawSafety = asRecord(root.safety);

  const rawVersion =
    typeof root.schemaVersion === 'number' && Number.isFinite(root.schemaVersion)
      ? root.schemaVersion
      : undefined;
  const hasRawDimensions = Object.keys(rawDimensions).length > 0;
  const shouldMigrateV1ToV2 =
    rawVersion === 1 || (rawVersion === undefined && hasRawDimensions);

  const defaultDims = createDefaultDimensions();
  const dimensions = {} as Record<BuiltInDimensionId, DimensionConfig>;

  for (const id of ALL_BUILT_IN_DIMENSION_IDS) {
    const def = defaultDims[id];
    const meta = DIMENSION_METADATA[id];
    const incoming = asRecord(rawDimensions[id]);
    let threshold = clampNumber(
      incoming.threshold,
      SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
      SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
      meta.defaultThreshold,
    );
    let action = asEnum(incoming.action, VALID_DIMENSION_ACTIONS, meta.defaultAction);

    if (shouldMigrateV1ToV2) {
      const v1Default = V1_DIMENSION_DEFAULTS[id];
      if (v1Default) {
        const matchedV1Threshold =
          typeof incoming.threshold === 'number' &&
          Math.abs(threshold - v1Default.threshold) < 1e-6;
        const matchedV1Action =
          incoming.action === undefined || action === v1Default.action;

        if (id === 'ai_reply_bot') {
          if (matchedV1Threshold && matchedV1Action) {
            threshold = meta.defaultThreshold;
            action = meta.defaultAction;
          } else if (matchedV1Threshold && action === meta.defaultAction) {
            threshold = meta.defaultThreshold;
          }
        } else if (matchedV1Threshold) {
          threshold = meta.defaultThreshold;
        }
      }
    }

    dimensions[id] = {
      id,
      enabled: asBool(incoming.enabled, def.enabled),
      threshold,
      action,
    };
  }

  // Keep genuine_builder dimension & top-level builderProtection flags synchronized
  const builderProtectionEnabled = asBool(
    rawFilter.builderProtectionEnabled,
    dimensions.genuine_builder.enabled,
  );
  const builderProtectionThreshold = clampNumber(
    rawFilter.builderProtectionThreshold,
    SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
    SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
    dimensions.genuine_builder.threshold,
  );
  dimensions.genuine_builder.enabled = builderProtectionEnabled;
  dimensions.genuine_builder.threshold = builderProtectionThreshold;

  const detectedPreset = detectIntensityPreset({
    dimensions,
    builderProtectionThreshold,
  });
  const calmPillStyle = asBool(
    rawFilter.calmPillStyle,
    DEFAULT_SETTINGS.filter.calmPillStyle,
  );

  const minDelaySec = clampInt(
    rawSafety.minDelaySec,
    SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_FLOOR,
    SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_CEIL,
    DEFAULT_SETTINGS.safety.minDelaySec,
  );
  const maxDelaySec = clampInt(
    rawSafety.maxDelaySec,
    minDelaySec,
    SAFETY_LIMIT_BOUNDS.MAX_DELAY_SEC_CEIL,
    Math.max(minDelaySec, DEFAULT_SETTINGS.safety.maxDelaySec),
  );

  const snoozeUntil = sanitizeSnoozeUntil(root.snoozeUntil);

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    enabled: asBool(root.enabled, DEFAULT_SETTINGS.enabled),
    ...(snoozeUntil !== undefined ? { snoozeUntil } : {}),
    api: {
      geminiApiKey:
        typeof rawApi.geminiApiKey === 'string'
          ? rawApi.geminiApiKey.trim()
          : DEFAULT_SETTINGS.api.geminiApiKey,
      apiTier: asEnum(rawApi.apiTier, VALID_API_TIERS, DEFAULT_SETTINGS.api.apiTier),
      decisionModel: asEnum(
        rawApi.decisionModel,
        VALID_DECISION_MODELS,
        DEFAULT_SETTINGS.api.decisionModel,
      ),
      imageResolution: asEnum(
        rawApi.imageResolution,
        VALID_IMAGE_RES,
        DEFAULT_SETTINGS.api.imageResolution,
      ),
      maxImagesPerTweet: clampInt(
        rawApi.maxImagesPerTweet,
        SAFETY_LIMIT_BOUNDS.MAX_IMAGES_MIN,
        SAFETY_LIMIT_BOUNDS.MAX_IMAGES_MAX,
        DEFAULT_SETTINGS.api.maxImagesPerTweet,
      ),
      factCheckModel: asEnum(
        rawApi.factCheckModel === 'gemini-4-hydrogen'
          ? 'gemini-helium'
          : rawApi.factCheckModel,
        VALID_FACT_CHECK_MODELS,
        DEFAULT_SETTINGS.api.factCheckModel,
      ),
      factCheckUseUrlContext: asBool(
        rawApi.factCheckUseUrlContext,
        DEFAULT_SETTINGS.api.factCheckUseUrlContext,
      ),
      requestTimeoutMs: clampInt(
        rawApi.requestTimeoutMs,
        3000,
        60000,
        DEFAULT_SETTINGS.api.requestTimeoutMs,
      ),
      cacheTtlHours: clampInt(
        rawApi.cacheTtlHours,
        1,
        720,
        DEFAULT_SETTINGS.api.cacheTtlHours,
      ),
    },
    filter: {
      displayMode: asEnum(
        rawFilter.displayMode,
        VALID_DISPLAY_MODES,
        DEFAULT_SETTINGS.filter.displayMode,
      ),
      intensityPreset: detectedPreset,
      calmPillStyle,
      dimensions,
      customRules: sanitizeCustomRules(rawFilter.customRules),
      builderProtectionEnabled,
      builderProtectionThreshold,
      escalation: {
        enabled: asBool(rawEscalation.enabled, DEFAULT_SETTINGS.filter.escalation.enabled),
        repeatOffenderThreshold: clampInt(
          rawEscalation.repeatOffenderThreshold,
          SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MIN,
          SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MAX,
          DEFAULT_SETTINGS.filter.escalation.repeatOffenderThreshold,
        ),
        autoLocalMute: asBool(
          rawEscalation.autoLocalMute,
          DEFAULT_SETTINGS.filter.escalation.autoLocalMute,
        ),
        autoStageForBlock: asBool(
          rawEscalation.autoStageForBlock,
          DEFAULT_SETTINGS.filter.escalation.autoStageForBlock,
        ),
      },
      scope: {
        scanForYou: asBool(rawScope.scanForYou, DEFAULT_SETTINGS.filter.scope.scanForYou),
        scanReplies: asBool(rawScope.scanReplies, DEFAULT_SETTINGS.filter.scope.scanReplies),
        scanFollowing: asBool(
          rawScope.scanFollowing,
          DEFAULT_SETTINGS.filter.scope.scanFollowing,
        ),
        scanSearch: asBool(rawScope.scanSearch, DEFAULT_SETTINGS.filter.scope.scanSearch),
        protectFollowing: asBool(
          rawScope.protectFollowing,
          DEFAULT_SETTINGS.filter.scope.protectFollowing,
        ),
        protectFollowers: asBool(
          rawScope.protectFollowers,
          DEFAULT_SETTINGS.filter.scope.protectFollowers,
        ),
        protectThreadOp: asBool(
          rawScope.protectThreadOp,
          DEFAULT_SETTINGS.filter.scope.protectThreadOp,
        ),
        hidePromotedAds: asBool(
          rawScope.hidePromotedAds,
          DEFAULT_SETTINGS.filter.scope.hidePromotedAds,
        ),
      },
      whitelistHandles: normalizeHandleList(rawFilter.whitelistHandles),
      unprotectedFollowingHandles: normalizeHandleList(rawFilter.unprotectedFollowingHandles),
      localMuteHandles: normalizeHandleList(rawFilter.localMuteHandles),
      mutedKeywords: normalizeMutedKeywordList(rawFilter.mutedKeywords),
    },
    safety: {
      defaultQueueAction: asEnum(
        rawSafety.defaultQueueAction,
        VALID_NATIVE_ACTIONS,
        DEFAULT_SETTINGS.safety.defaultQueueAction,
      ),
      minDelaySec,
      maxDelaySec,
      dailyBlockLimit: clampInt(
        rawSafety.dailyBlockLimit,
        SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MIN,
        SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MAX,
        DEFAULT_SETTINGS.safety.dailyBlockLimit,
      ),
      window15MinLimit: clampInt(
        rawSafety.window15MinLimit,
        SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MIN,
        SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MAX,
        DEFAULT_SETTINGS.safety.window15MinLimit,
      ),
      circuitBreakerCooldownHours: clampInt(
        rawSafety.circuitBreakerCooldownHours,
        SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MIN,
        SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MAX,
        DEFAULT_SETTINGS.safety.circuitBreakerCooldownHours,
      ),
      allowOffscreenHelperTab: asBool(
        rawSafety.allowOffscreenHelperTab,
        DEFAULT_SETTINGS.safety.allowOffscreenHelperTab,
      ),
      showBadgeCount: asBool(
        rawSafety.showBadgeCount,
        DEFAULT_SETTINGS.safety.showBadgeCount,
      ),
    },
  };
}

export function mergeSettingsPatch(
  current: ExtensionSettings,
  patch: DeepPartial<ExtensionSettings>,
): ExtensionSettings {
  const mergedDimensions: Record<string, unknown> = { ...current.filter.dimensions };
  if (patch.filter?.dimensions) {
    for (const id of ALL_BUILT_IN_DIMENSION_IDS) {
      const dimPatch = patch.filter.dimensions[id];
      if (dimPatch) {
        mergedDimensions[id] = {
          ...current.filter.dimensions[id],
          ...dimPatch,
        };
      }
    }
  }

  // Handle synchronized builderProtection updates regardless of which field caller patched
  const patchedBuilderDim = patch.filter?.dimensions?.genuine_builder;
  const builderProtectionEnabled =
    patch.filter?.builderProtectionEnabled ??
    patchedBuilderDim?.enabled ??
    current.filter.builderProtectionEnabled;
  const builderProtectionThreshold =
    patch.filter?.builderProtectionThreshold ??
    patchedBuilderDim?.threshold ??
    current.filter.builderProtectionThreshold;

  const hasSnoozePatch = Object.prototype.hasOwnProperty.call(patch, 'snoozeUntil');
  const hasEnabledPatch = Object.prototype.hasOwnProperty.call(patch, 'enabled');
  const nextSnoozeUntil = hasSnoozePatch
    ? sanitizeSnoozeUntil(patch.snoozeUntil)
    : hasEnabledPatch
      ? undefined
      : current.snoozeUntil;

  const merged: unknown = {
    ...current,
    ...patch,
    snoozeUntil: nextSnoozeUntil,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    api: {
      ...current.api,
      ...patch.api,
    },
    filter: {
      ...current.filter,
      ...patch.filter,
      builderProtectionEnabled,
      builderProtectionThreshold,
      dimensions: mergedDimensions,
      escalation: {
        ...current.filter.escalation,
        ...patch.filter?.escalation,
      },
      scope: {
        ...current.filter.scope,
        ...patch.filter?.scope,
      },
    },
    safety: {
      ...current.safety,
      ...patch.safety,
    },
  };

  return sanitizeSettings(merged);
}

/**
 * Produces a sanitized settings object that NEVER contains `geminiApiKey`.
 * Use whenever sending settings into x.com content scripts.
 */
export function toPublicSettings(settings: ExtensionSettings): PublicExtensionSettings {
  const { geminiApiKey, ...restApi } = settings.api;
  const snoozeUntil = sanitizeSnoozeUntil(settings.snoozeUntil);
  return {
    schemaVersion: settings.schemaVersion,
    enabled: settings.enabled,
    ...(snoozeUntil !== undefined ? { snoozeUntil } : {}),
    api: {
      ...restApi,
      hasApiKey: geminiApiKey.trim().length > 0,
    },
    filter: settings.filter,
    safety: settings.safety,
  };
}

// ----------------------------------------------------------------------------
// Export / Import Helpers (strips BYOK API key by default)
// ----------------------------------------------------------------------------

interface ExportedConfigEnvelope {
  app: 'xpurify';
  schemaVersion: number;
  exportedAt: string;
  settings: ExtensionSettings;
}

export function exportSettingsJson(settings: ExtensionSettings, includeApiKey = false): string {
  const sanitized = sanitizeSettings(settings);
  const { snoozeUntil: _omittedSnooze, ...exportableSettings } = sanitized;
  const payload: ExportedConfigEnvelope = {
    app: 'xpurify',
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: {
      ...exportableSettings,
      api: {
        ...exportableSettings.api,
        geminiApiKey: includeApiKey ? exportableSettings.api.geminiApiKey : '',
      },
    },
  };
  return JSON.stringify(payload, null, 2);
}

const VALID_INTENSITY_PRESETS: readonly FilterIntensityPreset[] = [
  'gentle',
  'balanced',
  'strict',
  'custom',
];
const VALID_IMPORT_FACT_CHECK_MODELS: readonly string[] = [
  ...VALID_FACT_CHECK_MODELS,
  'gemini-4-hydrogen', // legacy v3 model ID migrated to gemini-helium
];
const RECOGNIZED_TOP_LEVEL_SETTINGS_KEYS = new Set(['enabled', 'api', 'filter', 'safety']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertBooleanIfDefined(value: unknown, fieldPath: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(`配置字段 "${fieldPath}" 必须是布尔值（true 或 false）`);
  }
}

function assertStringIfDefined(value: unknown, fieldPath: string): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`配置字段 "${fieldPath}" 必须是字符串`);
  }
}

function assertEnumIfDefined(
  value: unknown,
  allowed: readonly string[],
  fieldPath: string,
): void {
  if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value))) {
    throw new Error(
      `配置字段 "${fieldPath}" 的值无效，允许值为：${allowed.join(' / ')}`,
    );
  }
}

function assertNumberRangeIfDefined(
  value: unknown,
  min: number,
  max: number,
  fieldPath: string,
  options?: { integer?: boolean },
): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`配置字段 "${fieldPath}" 必须是有效数字`);
  }
  if (options?.integer && !Number.isInteger(value)) {
    throw new Error(`配置字段 "${fieldPath}" 必须是整数`);
  }
  if (value < min || value > max) {
    throw new Error(`配置字段 "${fieldPath}" 超出允许范围（${min} ~ ${max}）`);
  }
}

function assertStringArrayIfDefined(value: unknown, fieldPath: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    throw new Error(`配置字段 "${fieldPath}" 必须是字符串数组`);
  }
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string') {
      throw new Error(`配置字段 "${fieldPath}[${i}]" 必须是字符串`);
    }
  }
}

function validateRawSettingsObject(rawSettings: Record<string, unknown>): void {
  const keys = Object.keys(rawSettings);
  const hasRecognizedKey = keys.some((k) => RECOGNIZED_TOP_LEVEL_SETTINGS_KEYS.has(k));
  if (!hasRecognizedKey) {
    throw new Error(
      '配置文件缺少有效的 XPurify 设置字段（至少需要包含 enabled、api、filter 或 safety）',
    );
  }

  if (rawSettings.schemaVersion !== undefined) {
    if (
      typeof rawSettings.schemaVersion !== 'number' ||
      !Number.isInteger(rawSettings.schemaVersion) ||
      rawSettings.schemaVersion < 1
    ) {
      throw new Error('配置字段 "schemaVersion" 必须是大于等于 1 的整数');
    }
  }

  assertBooleanIfDefined(rawSettings.enabled, 'enabled');
  if (rawSettings.snoozeUntil !== undefined && rawSettings.snoozeUntil !== null) {
    if (
      typeof rawSettings.snoozeUntil !== 'number' ||
      !Number.isFinite(rawSettings.snoozeUntil) ||
      rawSettings.snoozeUntil < 0
    ) {
      throw new Error('配置字段 "snoozeUntil" 必须是有效非负时间戳数字');
    }
  }

  if (rawSettings.api !== undefined) {
    if (!isPlainObject(rawSettings.api)) {
      throw new Error('配置字段 "api" 必须是对象');
    }
    const api = rawSettings.api;
    assertStringIfDefined(api.geminiApiKey, 'api.geminiApiKey');
    assertEnumIfDefined(api.apiTier, VALID_API_TIERS, 'api.apiTier');
    assertEnumIfDefined(api.decisionModel, VALID_DECISION_MODELS, 'api.decisionModel');
    assertEnumIfDefined(api.imageResolution, VALID_IMAGE_RES, 'api.imageResolution');
    assertNumberRangeIfDefined(
      api.maxImagesPerTweet,
      SAFETY_LIMIT_BOUNDS.MAX_IMAGES_MIN,
      SAFETY_LIMIT_BOUNDS.MAX_IMAGES_MAX,
      'api.maxImagesPerTweet',
      { integer: true },
    );
    assertEnumIfDefined(
      api.factCheckModel,
      VALID_IMPORT_FACT_CHECK_MODELS,
      'api.factCheckModel',
    );
    assertBooleanIfDefined(api.factCheckUseUrlContext, 'api.factCheckUseUrlContext');
    assertNumberRangeIfDefined(api.requestTimeoutMs, 3000, 60000, 'api.requestTimeoutMs');
    assertNumberRangeIfDefined(api.cacheTtlHours, 1, 720, 'api.cacheTtlHours');
  }

  if (rawSettings.filter !== undefined) {
    if (!isPlainObject(rawSettings.filter)) {
      throw new Error('配置字段 "filter" 必须是对象');
    }
    const filter = rawSettings.filter;
    assertEnumIfDefined(filter.displayMode, VALID_DISPLAY_MODES, 'filter.displayMode');
    assertEnumIfDefined(
      filter.intensityPreset,
      VALID_INTENSITY_PRESETS,
      'filter.intensityPreset',
    );
    assertBooleanIfDefined(filter.calmPillStyle, 'filter.calmPillStyle');
    assertBooleanIfDefined(
      filter.builderProtectionEnabled,
      'filter.builderProtectionEnabled',
    );
    assertNumberRangeIfDefined(
      filter.builderProtectionThreshold,
      SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
      SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
      'filter.builderProtectionThreshold',
    );

    if (filter.dimensions !== undefined) {
      if (!isPlainObject(filter.dimensions)) {
        throw new Error('配置字段 "filter.dimensions" 必须是对象');
      }
      for (const [dimId, dimVal] of Object.entries(filter.dimensions)) {
        if (!(ALL_BUILT_IN_DIMENSION_IDS as readonly string[]).includes(dimId)) {
          throw new Error(`未知的内置过滤维度 "${dimId}"`);
        }
        if (!isPlainObject(dimVal)) {
          throw new Error(`配置字段 "filter.dimensions.${dimId}" 必须是对象`);
        }
        if (dimVal.id !== undefined && dimVal.id !== dimId) {
          throw new Error(
            `配置字段 "filter.dimensions.${dimId}.id" 必须与维度键名 "${dimId}" 一致`,
          );
        }
        assertBooleanIfDefined(dimVal.enabled, `filter.dimensions.${dimId}.enabled`);
        assertNumberRangeIfDefined(
          dimVal.threshold,
          SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
          SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
          `filter.dimensions.${dimId}.threshold`,
        );
        assertEnumIfDefined(
          dimVal.action,
          VALID_DIMENSION_ACTIONS,
          `filter.dimensions.${dimId}.action`,
        );
      }
    }

    if (filter.customRules !== undefined) {
      if (!Array.isArray(filter.customRules)) {
        throw new Error('配置字段 "filter.customRules" 必须是数组');
      }
      for (let i = 0; i < filter.customRules.length; i++) {
        const rule = filter.customRules[i];
        const prefix = `filter.customRules[${i}]`;
        if (!isPlainObject(rule)) {
          throw new Error(`配置字段 "${prefix}" 必须是对象`);
        }
        assertStringIfDefined(rule.id, `${prefix}.id`);
        if (typeof rule.name !== 'string' || rule.name.trim().length === 0) {
          throw new Error(`配置字段 "${prefix}.name" 必须是非空字符串`);
        }
        if (typeof rule.instruction !== 'string' || rule.instruction.trim().length === 0) {
          throw new Error(`配置字段 "${prefix}.instruction" 必须是非空字符串`);
        }
        assertStringIfDefined(rule.trueDescription, `${prefix}.trueDescription`);
        assertStringIfDefined(rule.falseDescription, `${prefix}.falseDescription`);
        assertNumberRangeIfDefined(
          rule.threshold,
          SAFETY_LIMIT_BOUNDS.THRESHOLD_MIN,
          SAFETY_LIMIT_BOUNDS.THRESHOLD_MAX,
          `${prefix}.threshold`,
        );
        assertBooleanIfDefined(rule.enabled, `${prefix}.enabled`);
        assertEnumIfDefined(rule.action, VALID_DIMENSION_ACTIONS, `${prefix}.action`);
        if (
          rule.createdAt !== undefined &&
          (typeof rule.createdAt !== 'number' || !Number.isFinite(rule.createdAt))
        ) {
          throw new Error(`配置字段 "${prefix}.createdAt" 必须是有效时间戳数字`);
        }
      }
    }

    if (filter.escalation !== undefined) {
      if (!isPlainObject(filter.escalation)) {
        throw new Error('配置字段 "filter.escalation" 必须是对象');
      }
      const esc = filter.escalation;
      assertBooleanIfDefined(esc.enabled, 'filter.escalation.enabled');
      assertNumberRangeIfDefined(
        esc.repeatOffenderThreshold,
        SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MIN,
        SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MAX,
        'filter.escalation.repeatOffenderThreshold',
        { integer: true },
      );
      assertBooleanIfDefined(esc.autoLocalMute, 'filter.escalation.autoLocalMute');
      assertBooleanIfDefined(esc.autoStageForBlock, 'filter.escalation.autoStageForBlock');
    }

    if (filter.scope !== undefined) {
      if (!isPlainObject(filter.scope)) {
        throw new Error('配置字段 "filter.scope" 必须是对象');
      }
      const scope = filter.scope;
      assertBooleanIfDefined(scope.scanForYou, 'filter.scope.scanForYou');
      assertBooleanIfDefined(scope.scanReplies, 'filter.scope.scanReplies');
      assertBooleanIfDefined(scope.scanFollowing, 'filter.scope.scanFollowing');
      assertBooleanIfDefined(scope.scanSearch, 'filter.scope.scanSearch');
      assertBooleanIfDefined(scope.protectFollowing, 'filter.scope.protectFollowing');
      assertBooleanIfDefined(scope.protectFollowers, 'filter.scope.protectFollowers');
      assertBooleanIfDefined(scope.protectThreadOp, 'filter.scope.protectThreadOp');
      assertBooleanIfDefined(scope.hidePromotedAds, 'filter.scope.hidePromotedAds');
    }

    assertStringArrayIfDefined(filter.whitelistHandles, 'filter.whitelistHandles');
    assertStringArrayIfDefined(
      filter.unprotectedFollowingHandles,
      'filter.unprotectedFollowingHandles',
    );
    assertStringArrayIfDefined(filter.localMuteHandles, 'filter.localMuteHandles');
    assertStringArrayIfDefined(filter.mutedKeywords, 'filter.mutedKeywords');
  }

  if (rawSettings.safety !== undefined) {
    if (!isPlainObject(rawSettings.safety)) {
      throw new Error('配置字段 "safety" 必须是对象');
    }
    const safety = rawSettings.safety;
    assertEnumIfDefined(
      safety.defaultQueueAction,
      VALID_NATIVE_ACTIONS,
      'safety.defaultQueueAction',
    );
    assertNumberRangeIfDefined(
      safety.minDelaySec,
      SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_FLOOR,
      SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_CEIL,
      'safety.minDelaySec',
    );
    assertNumberRangeIfDefined(
      safety.maxDelaySec,
      SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_FLOOR,
      SAFETY_LIMIT_BOUNDS.MAX_DELAY_SEC_CEIL,
      'safety.maxDelaySec',
    );
    if (
      typeof safety.minDelaySec === 'number' &&
      typeof safety.maxDelaySec === 'number' &&
      safety.maxDelaySec < safety.minDelaySec
    ) {
      throw new Error('配置字段 "safety.maxDelaySec" 不能小于 "safety.minDelaySec"');
    }
    assertNumberRangeIfDefined(
      safety.dailyBlockLimit,
      SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MIN,
      SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MAX,
      'safety.dailyBlockLimit',
    );
    assertNumberRangeIfDefined(
      safety.window15MinLimit,
      SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MIN,
      SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MAX,
      'safety.window15MinLimit',
    );
    assertNumberRangeIfDefined(
      safety.circuitBreakerCooldownHours,
      SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MIN,
      SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MAX,
      'safety.circuitBreakerCooldownHours',
    );
    assertBooleanIfDefined(safety.allowOffscreenHelperTab, 'safety.allowOffscreenHelperTab');
    assertBooleanIfDefined(safety.showBadgeCount, 'safety.showBadgeCount');
  }
}

export function importSettingsJson(
  json: string,
  existingSettings?: ExtensionSettings,
): ExtensionSettings {
  if (typeof json !== 'string' || json.trim().length === 0) {
    throw new Error('配置文件内容为空');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('配置文件不是有效的 JSON 格式');
  }

  if (!isPlainObject(parsed)) {
    throw new Error('配置文件顶层必须是 JSON 对象');
  }
  if (Object.keys(parsed).length === 0) {
    throw new Error('配置文件内容为空或结构无效');
  }

  const isEnvelope = 'app' in parsed || 'settings' in parsed;
  let rawSettingsObj: Record<string, unknown>;

  if (isEnvelope) {
    if ('app' in parsed && parsed.app !== 'xpurify') {
      throw new Error('不支持的配置来源：app 字段必须为 "xpurify"');
    }
    if (!isPlainObject(parsed.settings)) {
      throw new Error('配置文件中的 "settings" 字段必须是有效的对象');
    }
    if (
      parsed.schemaVersion !== undefined &&
      (typeof parsed.schemaVersion !== 'number' ||
        !Number.isInteger(parsed.schemaVersion) ||
        parsed.schemaVersion < 1)
    ) {
      throw new Error('配置字段 "schemaVersion" 必须是大于等于 1 的整数');
    }
    if (parsed.exportedAt !== undefined && typeof parsed.exportedAt !== 'string') {
      throw new Error('配置字段 "exportedAt" 必须是字符串');
    }
    rawSettingsObj = parsed.settings;
  } else {
    rawSettingsObj = parsed;
  }

  const rawSettings: Record<string, unknown> =
    isEnvelope &&
    rawSettingsObj.schemaVersion === undefined &&
    typeof parsed.schemaVersion === 'number'
      ? { schemaVersion: parsed.schemaVersion, ...rawSettingsObj }
      : { ...rawSettingsObj };

  validateRawSettingsObject(rawSettings);

  // Support partial configs that specify a built-in intensityPreset without explicit dimensions
  let normalizedInput: Record<string, unknown> = rawSettings;
  if (isPlainObject(rawSettings.filter)) {
    const rawFilter = rawSettings.filter;
    const preset = rawFilter.intensityPreset;
    const hasDimensions =
      isPlainObject(rawFilter.dimensions) && Object.keys(rawFilter.dimensions).length > 0;
    if (
      (preset === 'gentle' || preset === 'balanced' || preset === 'strict') &&
      !hasDimensions
    ) {
      const presetCfg = INTENSITY_PRESET_CONFIGS[preset];
      const presetDims: Record<string, unknown> = {};
      for (const dimId of NEGATIVE_DIMENSION_IDS) {
        presetDims[dimId] = { threshold: presetCfg.thresholds[dimId] };
      }
      presetDims.genuine_builder = { threshold: presetCfg.builderProtectionThreshold };
      normalizedInput = {
        ...rawSettings,
        filter: {
          ...rawFilter,
          builderProtectionThreshold:
            rawFilter.builderProtectionThreshold ?? presetCfg.builderProtectionThreshold,
          dimensions: presetDims,
        },
      };
    }
  }

  const imported = sanitizeSettings(normalizedInput);

  // Preserve existing BYOK key when imported backup intentionally omitted/redacted it
  if (!imported.api.geminiApiKey && existingSettings?.api.geminiApiKey) {
    imported.api.geminiApiKey = existingSettings.api.geminiApiKey;
  }

  return imported;
}

// ----------------------------------------------------------------------------
// chrome.storage.local Typed Accessors
// ----------------------------------------------------------------------------

function getLocalStorage(): chrome.storage.LocalStorageArea {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('chrome.storage.local is unavailable in this environment');
  }
  return chrome.storage.local;
}

export async function getSettings(nowMs = Date.now()): Promise<ExtensionSettings> {
  const storage = getLocalStorage();
  const data = await storage.get(XP_STORAGE_KEYS.SETTINGS);
  const raw = data[XP_STORAGE_KEYS.SETTINGS];
  const sanitized = sanitizeSettings(raw);
  let needsPersist = false;

  if (sanitized.snoozeUntil !== undefined && sanitized.snoozeUntil <= nowMs) {
    delete sanitized.snoozeUntil;
    needsPersist = true;
  }

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const storedVersion = (raw as Record<string, unknown>).schemaVersion;
    if (typeof storedVersion !== 'number' || storedVersion < SETTINGS_SCHEMA_VERSION) {
      needsPersist = true;
    }
  }

  if (needsPersist) {
    await storage.set({ [XP_STORAGE_KEYS.SETTINGS]: sanitized });
  }

  return sanitized;
}

export async function saveSettings(settings: ExtensionSettings): Promise<ExtensionSettings> {
  const sanitized = sanitizeSettings(settings);
  const storage = getLocalStorage();
  await storage.set({ [XP_STORAGE_KEYS.SETTINGS]: sanitized });
  return sanitized;
}

export async function updateSettings(
  patch: DeepPartial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next = mergeSettingsPatch(current, patch);
  return saveSettings(next);
}

export type HandleListKey =
  | 'whitelistHandles'
  | 'unprotectedFollowingHandles'
  | 'localMuteHandles';

export async function addHandleToList(
  listKey: HandleListKey,
  handle: string,
): Promise<ExtensionSettings> {
  const norm = normalizeHandle(handle);
  const current = await getSettings();
  if (!norm) return current;

  const existing = current.filter[listKey];
  if (existing.includes(norm)) return current;

  return updateSettings({
    filter: {
      [listKey]: [...existing, norm],
    },
  });
}

export async function removeHandleFromList(
  listKey: HandleListKey,
  handle: string,
): Promise<ExtensionSettings> {
  const norm = normalizeHandle(handle);
  const current = await getSettings();
  if (!norm) return current;

  const filtered = current.filter[listKey].filter((h) => h !== norm);
  if (filtered.length === current.filter[listKey].length) return current;

  return updateSettings({
    filter: {
      [listKey]: filtered,
    },
  });
}

export function onSettingsChanged(
  listener: (newSettings: ExtensionSettings, oldSettings: ExtensionSettings) => void,
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => undefined;
  }

  const handler = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    const change = changes[XP_STORAGE_KEYS.SETTINGS];
    if (!change) return;
    listener(sanitizeSettings(change.newValue), sanitizeSettings(change.oldValue));
  };

  chrome.storage.onChanged.addListener(handler);
  return () => {
    chrome.storage.onChanged.removeListener(handler);
  };
}

// ----------------------------------------------------------------------------
// Persistent Safety / Batch Runtime State (Survives MV3 SW Idle Shutdown)
// ----------------------------------------------------------------------------

export async function getCircuitBreakerState(): Promise<CircuitBreakerState> {
  const storage = getLocalStorage();
  const data = await storage.get(XP_STORAGE_KEYS.CIRCUIT_BREAKER);
  const raw = asRecord(data[XP_STORAGE_KEYS.CIRCUIT_BREAKER]);
  return {
    tripped: asBool(raw.tripped, DEFAULT_CIRCUIT_BREAKER_STATE.tripped),
    trippedAt: typeof raw.trippedAt === 'number' ? raw.trippedAt : undefined,
    resumeAt: typeof raw.resumeAt === 'number' ? raw.resumeAt : undefined,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
    httpStatus: typeof raw.httpStatus === 'number' ? raw.httpStatus : undefined,
  };
}

export async function setCircuitBreakerState(state: CircuitBreakerState): Promise<void> {
  const storage = getLocalStorage();
  await storage.set({ [XP_STORAGE_KEYS.CIRCUIT_BREAKER]: state });
}

export function isCircuitBreakerActive(
  state: CircuitBreakerState,
  nowMs = Date.now(),
): boolean {
  if (!state.tripped) return false;
  if (typeof state.resumeAt === 'number' && nowMs >= state.resumeAt) return false;
  return true;
}

export async function getBatchExecutionState(): Promise<BatchExecutionState> {
  const storage = getLocalStorage();
  const data = await storage.get(XP_STORAGE_KEYS.BATCH_STATE);
  const raw = asRecord(data[XP_STORAGE_KEYS.BATCH_STATE]);
  return {
    running: asBool(raw.running, DEFAULT_BATCH_EXECUTION_STATE.running),
    paused: asBool(raw.paused, DEFAULT_BATCH_EXECUTION_STATE.paused),
    actionType: asEnum(
      raw.actionType,
      VALID_NATIVE_ACTIONS,
      DEFAULT_BATCH_EXECUTION_STATE.actionType,
    ),
    pendingHandles: normalizeHandleList(raw.pendingHandles),
    totalCount: clampInt(raw.totalCount, 0, 10000, 0),
    completedCount: clampInt(raw.completedCount, 0, 10000, 0),
    failedCount: clampInt(raw.failedCount, 0, 10000, 0),
    currentHandle: typeof raw.currentHandle === 'string' ? raw.currentHandle : undefined,
    nextScheduledAt: typeof raw.nextScheduledAt === 'number' ? raw.nextScheduledAt : undefined,
    actionsLast15Min: clampInt(raw.actionsLast15Min, 0, 1000, 0),
    actionsToday: clampInt(raw.actionsToday, 0, 10000, 0),
    lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : undefined,
  };
}

export async function setBatchExecutionState(state: BatchExecutionState): Promise<void> {
  const storage = getLocalStorage();
  await storage.set({ [XP_STORAGE_KEYS.BATCH_STATE]: state });
}

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export async function getRecentActionTimestamps(nowMs = Date.now()): Promise<number[]> {
  const storage = getLocalStorage();
  const data = await storage.get(XP_STORAGE_KEYS.RECENT_ACTION_TIMESTAMPS);
  const raw = data[XP_STORAGE_KEYS.RECENT_ACTION_TIMESTAMPS];
  if (!Array.isArray(raw)) return [];
  const cutoff24h = nowMs - TWENTY_FOUR_HOURS_MS;
  return raw.filter(
    (ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff24h,
  );
}

export async function getActionWindowCounts(
  nowMs = Date.now(),
): Promise<{ actionsLast15Min: number; actionsToday: number }> {
  const timestamps = await getRecentActionTimestamps(nowMs);
  const cutoff15m = nowMs - FIFTEEN_MIN_MS;
  const actionsLast15Min = timestamps.filter((ts) => ts >= cutoff15m).length;
  return {
    actionsLast15Min,
    actionsToday: timestamps.length,
  };
}

export async function recordNativeActionTimestamp(
  nowMs = Date.now(),
): Promise<{ actionsLast15Min: number; actionsToday: number }> {
  const storage = getLocalStorage();
  const existing = await getRecentActionTimestamps(nowMs);
  const updated = [...existing, nowMs];
  await storage.set({ [XP_STORAGE_KEYS.RECENT_ACTION_TIMESTAMPS]: updated });
  const cutoff15m = nowMs - FIFTEEN_MIN_MS;
  return {
    actionsLast15Min: updated.filter((ts) => ts >= cutoff15m).length,
    actionsToday: updated.length,
  };
}
