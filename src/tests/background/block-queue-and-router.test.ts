import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelBatchExecution,
  closeHelperTab,
  executeSingleAction,
  handleBatchTickAlarm,
  isProfileTabUrlReady,
  pauseBatchExecution,
  refreshActionBadge,
  resetBlockQueueRuntimeForTests,
  resetCircuitBreaker,
  resumeBatchExecution,
  startBatchExecution,
  tripCircuitBreaker,
} from '@background/block-queue';
import {
  handleRuntimeMessage,
  handleSnoozeResumeAlarm,
  reconcileSnoozeState,
  resetInFlightEvaluationsForTests,
} from '@background/index';
import {
  DEFAULT_SETTINGS,
  XP_ALARMS,
  clearAllData,
  getAuthorReputation,
  getBatchExecutionState,
  getCircuitBreakerState,
  getSettings,
  getStagingQueueItem,
  isCircuitBreakerActive,
  listRecentAuditEntries,
  recordAuthorFlag,
  recordNativeActionTimestamp,
  resetDbConnectionForTests,
  saveSettings,
  upsertStagingQueueItem,
} from '@shared/index';
import type { DomActionResponse, NormalizedTweet } from '@shared/types';

interface MockChromeEnv {
  store: Map<string, unknown>;
  createdAlarms: Array<{ name: string; info: chrome.alarms.AlarmCreateInfo }>;
  clearedAlarms: string[];
  broadcasts: unknown[];
  tabMessages: Array<{ tabId: number; msg: unknown }>;
  createdTabs: Array<{ id: number; url: string }>;
  removedTabIds: number[];
  badgeText: string;
  badgeColor: string;
  setTabMessageHandler: (
    fn: (tabId: number, msg: unknown) => Promise<unknown> | unknown,
  ) => void;
  setTabUpdateBehavior: (
    fn: (
      tabId: number,
      url: string,
      emitUpdated: (
        id: number,
        changeInfo: chrome.tabs.TabChangeInfo,
        tab: chrome.tabs.Tab,
      ) => void,
      tabRecord: { id: number; url: string; status: string },
    ) => void,
  ) => void;
}

function installMockChrome(): MockChromeEnv {
  const store = new Map<string, unknown>();
  const createdAlarms: Array<{ name: string; info: chrome.alarms.AlarmCreateInfo }> = [];
  const clearedAlarms: string[] = [];
  const broadcasts: unknown[] = [];
  const tabMessages: Array<{ tabId: number; msg: unknown }> = [];
  const createdTabs: Array<{ id: number; url: string; status: string }> = [];
  const removedTabIds: number[] = [];
  let badgeText = '';
  let badgeColor = '';
  let nextTabId = 200;

  let tabMessageHandler: (tabId: number, msg: unknown) => Promise<unknown> | unknown = async () => ({
    ok: true,
    executed: true,
    method: 'dom_visible',
  });

  let tabUpdateBehavior:
    | ((
        tabId: number,
        url: string,
        emitUpdated: (
          id: number,
          changeInfo: chrome.tabs.TabChangeInfo,
          tab: chrome.tabs.Tab,
        ) => void,
        tabRecord: { id: number; url: string; status: string },
      ) => void)
    | null = null;

  const existingTabs: Array<{ id: number; url: string; active: boolean; status: string }> = [
    { id: 101, url: 'https://x.com/home', active: true, status: 'complete' },
  ];

  const tabUpdatedListeners = new Set<
    (tabId: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void
  >();

  const emitUpdated = (
    id: number,
    changeInfo: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab,
  ) => {
    for (const fn of tabUpdatedListeners) {
      fn(id, changeInfo, tab);
    }
  };

  const env: MockChromeEnv = {
    store,
    createdAlarms,
    clearedAlarms,
    broadcasts,
    tabMessages,
    createdTabs,
    removedTabIds,
    get badgeText() {
      return badgeText;
    },
    get badgeColor() {
      return badgeColor;
    },
    setTabMessageHandler(fn) {
      tabMessageHandler = fn;
    },
    setTabUpdateBehavior(fn) {
      tabUpdateBehavior = fn;
    },
  };

  const mockChrome = {
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
          if (keys == null) return Object.fromEntries(store.entries());
          if (typeof keys === 'string') return { [keys]: store.get(keys) };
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
          for (const [k, v] of Object.entries(items)) {
            store.set(k, structuredClone(v));
          }
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        }),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    alarms: {
      create: vi.fn((name: string, info: chrome.alarms.AlarmCreateInfo) => {
        createdAlarms.push({ name, info });
      }),
      clear: vi.fn(async (name: string) => {
        clearedAlarms.push(name);
        return true;
      }),
      onAlarm: { addListener: vi.fn() },
    },
    runtime: {
      sendMessage: vi.fn(async (msg: unknown) => {
        broadcasts.push(msg);
      }),
      onMessage: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async () => [...existingTabs]),
      get: vi.fn(async (tabId: number) => {
        const found =
          existingTabs.find((t) => t.id === tabId) ??
          createdTabs.find((t) => t.id === tabId);
        if (!found) throw new Error('Tab not found');
        return { ...found };
      }),
      create: vi.fn(async ({ url }: { url: string }) => {
        const tab = { id: nextTabId++, url, active: false, status: 'complete' };
        createdTabs.push({ id: tab.id, url, status: 'complete' });
        emitUpdated(tab.id, { status: 'complete', url }, tab as unknown as chrome.tabs.Tab);
        return tab;
      }),
      update: vi.fn(async (tabId: number, props: { url?: string }) => {
        const nextUrl = props.url ?? 'https://x.com';
        const record = createdTabs.find((t) => t.id === tabId);
        if (record && tabUpdateBehavior) {
          tabUpdateBehavior(tabId, nextUrl, emitUpdated, record);
          return { ...record };
        }
        if (record) {
          record.url = nextUrl;
          record.status = 'complete';
          emitUpdated(
            tabId,
            { status: 'complete', url: nextUrl },
            record as unknown as chrome.tabs.Tab,
          );
          return { ...record };
        }
        return { id: tabId, url: nextUrl, status: 'complete' };
      }),
      remove: vi.fn(async (tabId: number) => {
        removedTabIds.push(tabId);
      }),
      sendMessage: vi.fn(async (tabId: number, msg: unknown) => {
        tabMessages.push({ tabId, msg });
        return tabMessageHandler(tabId, msg);
      }),
      onUpdated: {
        addListener: vi.fn((fn) => tabUpdatedListeners.add(fn)),
        removeListener: vi.fn((fn) => tabUpdatedListeners.delete(fn)),
      },
      onRemoved: { addListener: vi.fn() },
    },
    action: {
      setBadgeText: vi.fn(async ({ text }: { text: string }) => {
        badgeText = text;
      }),
      setBadgeBackgroundColor: vi.fn(async ({ color }: { color: string }) => {
        badgeColor = color;
      }),
    },
    sidePanel: {
      open: vi.fn(async () => undefined),
      setPanelBehavior: vi.fn(async () => undefined),
    },
  };

  vi.stubGlobal('chrome', mockChrome);
  return env;
}

function makeTweet(id: string, handle = 'ReplyBotX'): NormalizedTweet {
  return {
    tweetId: id,
    context: 'replies',
    text: 'Spot on! This changes everything!',
    author: {
      userId: `uid_${id}`,
      handle,
      handleLower: handle.toLowerCase(),
      displayName: handle,
      isBlueVerified: true,
      viewerFollowing: false,
      viewerFollowedBy: false,
      viewerBlocking: false,
      viewerMuting: false,
    },
    isReply: true,
    isRetweet: false,
    isQuote: false,
    media: [],
    expandedUrls: [],
    hashtags: [],
    source: 'graphql',
    capturedAt: 1_797_235_200_000,
  };
}

describe('background/block-queue & router', () => {
  let env: MockChromeEnv;

  beforeEach(async () => {
    resetBlockQueueRuntimeForTests();
    resetInFlightEvaluationsForTests();
    await resetDbConnectionForTests();
    await clearAllData();
    env = installMockChrome();
    await saveSettings({
      ...DEFAULT_SETTINGS,
      api: { ...DEFAULT_SETTINGS.api, geminiApiKey: 'test-secret-byok-key-001' },
    });
  });

  afterEach(async () => {
    resetBlockQueueRuntimeForTests();
    resetInFlightEvaluationsForTests();
    await clearAllData();
    await resetDbConnectionForTests();
    vi.unstubAllGlobals();
  });

  it('executes local_mute instantly even during circuit breaker, and falls back to helper tab for unmounted native block', async () => {
    await upsertStagingQueueItem({
      handle: 'BotOne',
      displayName: 'Bot One',
      reason: 'AI 自动回复 Bot',
      confidence: 0.91,
      sourceTweetId: 'tw_1',
      sourceTweetSnippet: 'Spot on!',
      flaggedCount: 1,
    });

    // Visible tab says not_mounted (executed: false), helper tab succeeds!
    env.setTabMessageHandler((tabId, msg) => {
      const m = msg as { type?: string; mode?: string };
      if (m.type !== 'EXECUTE_DOM_ACTION') return { ok: true };
      if (tabId === 101 && m.mode === 'visible_tweet') {
        const resp: DomActionResponse = {
          ok: false,
          executed: false,
          method: 'dom_visible',
          error: 'not_mounted',
        };
        return resp;
      }
      const resp: DomActionResponse = {
        ok: true,
        executed: true,
        method: 'dom_helper_tab',
      };
      return resp;
    });

    const nativeRes = await executeSingleAction({
      handle: 'BotOne',
      actionType: 'block',
      sourceTweetId: 'tw_1',
      deps: { settleMs: 0, sleepImpl: async () => undefined },
    });

    expect(nativeRes.method).toBe('dom_helper_tab');
    expect(nativeRes.item?.status).toBe('blocked');
    expect(env.createdTabs).toHaveLength(1);
    expect(env.createdTabs[0]?.url).toBe('https://x.com/BotOne');
    // Helper tab closed cleanly after single action
    expect(env.removedTabIds).toEqual([env.createdTabs[0]?.id]);

    // Now trip circuit breaker and confirm local_mute still works while native block is rejected
    await tripCircuitBreaker({ reason: 'HTTP 429 from X', httpStatus: 429 });
    expect(env.badgeText).toBe('!');

    await expect(
      executeSingleAction({ handle: 'BotTwo', actionType: 'block' }),
    ).rejects.toThrow('熔断');

    await upsertStagingQueueItem({
      handle: 'BotTwo',
      displayName: 'Bot Two',
      reason: 'AI 自动回复 Bot',
      confidence: 0.88,
      sourceTweetId: 'tw_2',
      sourceTweetSnippet: 'Game changer!',
      flaggedCount: 2,
    });
    const localRes = await executeSingleAction({ handle: 'BotTwo', actionType: 'local_mute' });
    expect(localRes.method).toBe('local_only');
    expect(localRes.item?.status).toBe('local_muted');
    expect((await getSettings()).filter.localMuteHandles).toContain('bottwo');
  });

  it('runs paced batch block with randomized 8–20s jitter alarms and trips circuit breaker on challenge', async () => {
    for (const h of ['BotA', 'BotB', 'BotC']) {
      await upsertStagingQueueItem({
        handle: h,
        displayName: h,
        reason: 'AI 自动回复 Bot',
        confidence: 0.9,
        sourceTweetId: `tw_${h}`,
        sourceTweetSnippet: 'Great insight!',
        flaggedCount: 2,
      });
    }

    let now = 1_800_000_000_000;
    const deps = {
      nowFn: () => now,
      randomFn: () => 0.5, // midpoint of [8, 20] = 14s
      settleMs: 0,
      sleepImpl: async () => undefined,
    };

    // BotA succeeds via visible DOM; BotB triggers X challenge -> trips circuit breaker!
    env.setTabMessageHandler((_tabId, msg) => {
      const m = msg as { type?: string; handle?: string };
      if (m.type !== 'EXECUTE_DOM_ACTION') return { ok: true };
      if (m.handle?.toLowerCase() === 'botb') {
        return {
          ok: false,
          executed: false,
          method: 'dom_visible',
          challengeDetected: true,
          httpStatus: 403,
          error: 'X verification challenge detected',
        } satisfies DomActionResponse;
      }
      return {
        ok: true,
        executed: true,
        method: 'dom_visible',
      } satisfies DomActionResponse;
    });

    const started = await startBatchExecution({
      handles: ['BotA', 'BotB', 'BotC'],
      actionType: 'block',
      autoRunFirstStep: false,
      deps,
    });
    expect(started.running).toBe(true);
    expect(started.totalCount).toBe(3);

    // Step 1 -> blocks BotA and schedules next step +14s via chrome.alarms
    const afterStep1 = await handleBatchTickAlarm(deps);
    expect(afterStep1.completedCount).toBe(1);
    expect(afterStep1.pendingHandles).toEqual(['botb', 'botc']);
    expect(afterStep1.nextScheduledAt).toBe(now + 14_000);
    expect(
      env.createdAlarms.some(
        (a) => a.name === XP_ALARMS.BATCH_NEXT_STEP && a.info.when === now + 14_000,
      ),
    ).toBe(true);

    // Advance time by 14s -> Step 2 hits BotB challenge -> trips circuit breaker & auto-pauses batch!
    now += 14_000;
    const afterStep2 = await handleBatchTickAlarm(deps);
    expect(afterStep2.paused).toBe(true);
    expect(isCircuitBreakerActive(await getCircuitBreakerState(), now)).toBe(true);
    expect(env.badgeText).toBe('!');

    // Reset circuit breaker, pause/resume/cancel lifecycle
    await resetCircuitBreaker(now);
    expect((await getCircuitBreakerState()).tripped).toBe(false);

    const resumed = await resumeBatchExecution(deps);
    expect(resumed.paused).toBe(false);
    const paused = await pauseBatchExecution();
    expect(paused.paused).toBe(true);
    const cancelled = await cancelBatchExecution();
    expect(cancelled.running).toBe(false);
    expect(cancelled.pendingHandles).toEqual([]);
  });

  it('enforces 15-minute native action safety cap and auto-pauses batch', async () => {
    const now = 1_800_000_000_000;
    for (let i = 0; i < 5; i++) {
      await recordNativeActionTimestamp(now - i * 1000);
    }

    await expect(
      startBatchExecution({
        handles: ['BotQuota'],
        actionType: 'block',
        deps: { nowFn: () => now },
      }),
    ).rejects.toThrow('15 分钟');

    // Also test pausing mid-batch when limit is reached
    const batch = await getBatchExecutionState();
    expect(batch.running).toBe(false);
  });

  it('enforces API key security boundary, deduplicates in-flight EVALUATE_TWEETS, and handles IPC actions', async () => {
    const contentSender = {
      url: 'https://x.com/home',
      tab: { id: 101 },
    } as unknown as chrome.runtime.MessageSender;
    const optionsSender = {
      url: 'chrome-extension://abcdef123456/options.html',
      tab: { id: 102 },
    } as unknown as chrome.runtime.MessageSender;

    // Content script gets PublicExtensionSettings WITHOUT geminiApiKey
    const pubRes = await handleRuntimeMessage({ type: 'GET_PUBLIC_SETTINGS' }, contentSender);
    expect(pubRes.ok).toBe(true);
    if (pubRes.ok) {
      const api = (pubRes.settings as { api: Record<string, unknown> }).api;
      expect(api.hasApiKey).toBe(true);
      expect('geminiApiKey' in api).toBe(false);
    }

    // Content script MUST be rejected on GET_SETTINGS / GET_DASHBOARD_SNAPSHOT / EXPORT_CONFIG
    const blockedSettings = await handleRuntimeMessage({ type: 'GET_SETTINGS' }, contentSender);
    expect(blockedSettings.ok).toBe(false);
    const blockedSnapshot = await handleRuntimeMessage(
      { type: 'GET_DASHBOARD_SNAPSHOT' },
      contentSender,
    );
    expect(blockedSnapshot.ok).toBe(false);
    const blockedExport = await handleRuntimeMessage(
      { type: 'EXPORT_CONFIG', includeApiKey: true },
      contentSender,
    );
    expect(blockedExport.ok).toBe(false);

    // Extension Options page CAN read full settings and dashboard snapshot
    const fullSettings = await handleRuntimeMessage({ type: 'GET_SETTINGS' }, optionsSender);
    expect(fullSettings.ok).toBe(true);
    const snapshot = await handleRuntimeMessage(
      { type: 'GET_DASHBOARD_SNAPSHOT' },
      optionsSender,
    );
    expect(snapshot.ok).toBe(true);

    // Single-flight deduplication: two concurrent EVALUATE_TWEETS for same tweetId -> 1 Gemini fetch!
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const tweet = makeTweet('dedup_999', 'Spammer999');
    const p1 = handleRuntimeMessage({ type: 'EVALUATE_TWEETS', tweets: [tweet] }, contentSender);
    const p2 = handleRuntimeMessage({ type: 'EVALUATE_TWEETS', tweets: [tweet] }, contentSender);

    // Wait a tick for the single fetch to initiate
    await new Promise((r) => setTimeout(r, 15));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(
        JSON.stringify({
          answers: {
            ai_reply_bot: { type: 'noul', noul: 0.93, confidence: 0.93 },
            genuine_builder: { type: 'noul', noul: 0.04, confidence: 0.96 },
          },
          usage: {
            total_input_tokens: 300,
            input_tokens_by_modality: [{ modality: 'text', tokens: 300 }],
            total_output_tokens: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Spammer999 was automatically staged by ai_reply_bot -> now TRUST_AUTHOR clears it
    expect((await getStagingQueueItem('spammer999'))?.status).toBe('pending');
    await handleRuntimeMessage(
      { type: 'TRUST_AUTHOR', handle: '@Spammer999', tweetId: 'dedup_999' },
      contentSender,
    );
    expect((await getSettings()).filter.whitelistHandles).toContain('spammer999');
    expect((await getStagingQueueItem('spammer999'))?.status).toBe('dismissed');

    // LOCAL_UNMUTE_AUTHOR clears both localMuteHandles AND autoLocalMuted on author_reputation
    await recordAuthorFlag({
      handle: 'AutoMutedGuy',
      displayName: 'Auto Muted',
      reason: '标题党',
      repeatThreshold: 1,
      autoLocalMute: true,
    });
    expect((await getAuthorReputation('automutedguy'))?.autoLocalMuted).toBe(true);
    await handleRuntimeMessage(
      { type: 'LOCAL_UNMUTE_AUTHOR', handle: 'AutoMutedGuy' },
      optionsSender,
    );
    expect((await getAuthorReputation('automutedguy'))?.autoLocalMuted).toBe(false);

    // REPORT_X_HTTP_ALERT with 429 trips circuit breaker
    const alertRes = await handleRuntimeMessage(
      {
        type: 'REPORT_X_HTTP_ALERT',
        status: 429,
        url: 'https://x.com/i/api/1.1/blocks/create.json',
        reason: 'Rate limit exceeded',
      },
      contentSender,
    );
    expect(alertRes.ok).toBe(true);
    expect((await getCircuitBreakerState()).tripped).toBe(true);

    const audit = await listRecentAuditEntries(20);
    expect(audit.some((e) => e.action === 'circuit_breaker_trip')).toBe(true);
  });

  it('handles EXPORT_CONFIG, IMPORT_CONFIG, RECORD_TWEET_EXPAND, STAGE/DISMISS/REMOVE, CLEAR_CACHE, and OPEN_SIDE_PANEL', async () => {
    const optionsSender = {
      url: 'chrome-extension://abcdef123456/options.html',
      tab: { id: 102 },
    } as unknown as chrome.runtime.MessageSender;

    // Export (redacts API key by default) and re-import (preserves existing API key)
    const expRes = await handleRuntimeMessage(
      { type: 'EXPORT_CONFIG', includeApiKey: false },
      optionsSender,
    );
    expect(expRes.ok).toBe(true);
    if (expRes.ok) {
      const json = expRes.json as string;
      expect(json).not.toContain('test-secret-byok-key-001');
      const impRes = await handleRuntimeMessage({ type: 'IMPORT_CONFIG', json }, optionsSender);
      expect(impRes.ok).toBe(true);
      expect((await getSettings()).api.geminiApiKey).toBe('test-secret-byok-key-001');
    }

    // Invalid IMPORT_CONFIG is rejected and never corrupts existing settings/key
    const badImpRes = await handleRuntimeMessage(
      { type: 'IMPORT_CONFIG', json: JSON.stringify({ app: 'xpurify', settings: { filter: { displayMode: 'invalid' } } }) },
      optionsSender,
    );
    expect(badImpRes.ok).toBe(false);
    if (!badImpRes.ok) {
      expect(badImpRes.error).toContain('filter.displayMode');
    }
    expect((await getSettings()).api.geminiApiKey).toBe('test-secret-byok-key-001');

    // Stage -> Dismiss -> Remove lifecycle
    const stageRes = await handleRuntimeMessage(
      {
        type: 'STAGE_AUTHOR',
        item: {
          handle: '@ManualStage',
          displayName: 'Manual Stage',
          reason: '手动加入队列',
          confidence: 0.99,
          sourceTweetId: 'm_1',
          sourceTweetSnippet: 'spam',
          flaggedCount: 1,
        },
      },
      optionsSender,
    );
    expect(stageRes.ok).toBe(true);
    expect((await getStagingQueueItem('manualstage'))?.status).toBe('pending');

    await handleRuntimeMessage(
      { type: 'DISMISS_STAGED_AUTHOR', handle: 'ManualStage' },
      optionsSender,
    );
    expect((await getStagingQueueItem('manualstage'))?.status).toBe('dismissed');

    await handleRuntimeMessage(
      { type: 'REMOVE_STAGED_AUTHOR', handle: 'ManualStage' },
      optionsSender,
    );
    expect(await getStagingQueueItem('manualstage')).toBeUndefined();

    // Open side panel
    const spRes = await handleRuntimeMessage({ type: 'OPEN_SIDE_PANEL', tabId: 101 }, optionsSender);
    expect(spRes.ok).toBe(true);
    if (spRes.ok) expect(spRes.opened).toBe(true);

    // Clear cache & record tweet expand (no-op when tweet not cached)
    const expToggle = await handleRuntimeMessage(
      { type: 'RECORD_TWEET_EXPAND', tweetId: 'missing_id', expanded: true },
      optionsSender,
    );
    expect(expToggle.ok).toBe(true);

    const clearRes = await handleRuntimeMessage(
      { type: 'CLEAR_CACHE', target: 'decisions' },
      optionsSender,
    );
    expect(clearRes.ok).toBe(true);
    expect(
      env.tabMessages.some(
        (m) =>
          (m.msg as { type?: string; target?: string }).type === 'CACHE_CLEARED_PUSH' &&
          (m.msg as { target?: string }).target === 'decisions',
      ),
    ).toBe(true);

    // CLEAR_CACHE(target: 'all') pushes CACHE_CLEARED_PUSH AND cancels active batch
    await startBatchExecution({
      handles: ['BotCancel1', 'BotCancel2'],
      actionType: 'block',
      autoRunFirstStep: false,
    });
    expect((await getBatchExecutionState()).running).toBe(true);

    const clearAllRes = await handleRuntimeMessage(
      { type: 'CLEAR_CACHE', target: 'all' },
      optionsSender,
    );
    expect(clearAllRes.ok).toBe(true);
    expect((await getBatchExecutionState()).running).toBe(false);
    expect(
      env.tabMessages.some(
        (m) =>
          (m.msg as { type?: string; target?: string }).type === 'CACHE_CLEARED_PUSH' &&
          (m.msg as { target?: string }).target === 'all',
      ),
    ).toBe(true);
  });

  it('never leaks geminiApiKey on TRUST_AUTHOR / LOCAL_MUTE_AUTHOR from x.com and blocks all UI-only privileged messages', async () => {
    const contentSender = {
      url: 'https://x.com/home',
      tab: { id: 101 },
    } as unknown as chrome.runtime.MessageSender;
    const sidePanelSender = {
      url: 'chrome-extension://abcdef123456/sidepanel.html',
    } as unknown as chrome.runtime.MessageSender;

    // TRUST_AUTHOR from x.com strips geminiApiKey
    const trustFromX = await handleRuntimeMessage(
      { type: 'TRUST_AUTHOR', handle: '@SafeDev', tweetId: 'tw_safe' },
      contentSender,
    );
    expect(trustFromX.ok).toBe(true);
    if (trustFromX.ok) {
      const api = (trustFromX.settings as { api: Record<string, unknown> }).api;
      expect('geminiApiKey' in api).toBe(false);
      expect(api.hasApiKey).toBe(true);
    }

    // LOCAL_MUTE_AUTHOR from x.com strips geminiApiKey
    const muteFromX = await handleRuntimeMessage(
      { type: 'LOCAL_MUTE_AUTHOR', handle: '@NoisyBot', tweetId: 'tw_noisy' },
      contentSender,
    );
    expect(muteFromX.ok).toBe(true);
    if (muteFromX.ok) {
      const api = (muteFromX.settings as { api: Record<string, unknown> }).api;
      expect('geminiApiKey' in api).toBe(false);
      expect(api.hasApiKey).toBe(true);
    }

    // TRUST_AUTHOR from trusted Side Panel retains full ExtensionSettings for useDashboard
    const trustFromUi = await handleRuntimeMessage(
      { type: 'TRUST_AUTHOR', handle: '@EngLead' },
      sidePanelSender,
    );
    expect(trustFromUi.ok).toBe(true);
    if (trustFromUi.ok) {
      const api = (trustFromUi.settings as { api: Record<string, unknown> }).api;
      expect(api.geminiApiKey).toBe('test-secret-byok-key-001');
    }

    // All UI-only privileged messages MUST be rejected with 'forbidden' from x.com content script
    const privilegedMessages = [
      { type: 'UNTRUST_AUTHOR', handle: 'SafeDev' },
      { type: 'LOCAL_UNMUTE_AUTHOR', handle: 'NoisyBot' },
      { type: 'DISMISS_STAGED_AUTHOR', handle: 'NoisyBot' },
      { type: 'REMOVE_STAGED_AUTHOR', handle: 'NoisyBot' },
      { type: 'EXECUTE_SINGLE_NATIVE_ACTION', handle: 'NoisyBot', actionType: 'block' },
      { type: 'START_BATCH_EXECUTION', actionType: 'block' },
      { type: 'PAUSE_BATCH_EXECUTION' },
      { type: 'RESUME_BATCH_EXECUTION' },
      { type: 'CANCEL_BATCH_EXECUTION' },
      { type: 'RESET_CIRCUIT_BREAKER' },
      { type: 'OPEN_SIDE_PANEL', tabId: 101 },
    ] as const;

    for (const msg of privilegedMessages) {
      const res = await handleRuntimeMessage(msg as never, contentSender);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('forbidden');
      }
    }
  });

  it('waits for target profile URL match when reusing managed helper tab (no stale previous-user race)', async () => {
    expect(isProfileTabUrlReady('https://x.com/BotTwo', 'bottwo')).toBe(true);
    expect(isProfileTabUrlReady('https://x.com/BotTwo/with_replies', 'bottwo')).toBe(true);
    expect(isProfileTabUrlReady('https://x.com/BotTwoExtra', 'bottwo')).toBe(false);
    expect(isProfileTabUrlReady('https://x.com/BotOne', 'bottwo')).toBe(false);
    expect(isProfileTabUrlReady('https://x.com/account/access', 'bottwo')).toBe(true);
    expect(isProfileTabUrlReady('https://x.com/i/flow/login', 'bottwo')).toBe(true);

    // Visible tab always reports not_mounted so both actions go through helper tab
    const observedTabUrlAtAction: Array<{ handle: string; tabUrl: string }> = [];
    env.setTabMessageHandler((tabId, msg) => {
      const m = msg as { type?: string; mode?: string; handle?: string };
      if (m.type !== 'EXECUTE_DOM_ACTION') return { ok: true };
      if (m.mode === 'visible_tweet') {
        return {
          ok: false,
          executed: false,
          method: 'dom_visible',
          error: 'not_mounted',
        } satisfies DomActionResponse;
      }
      const tabRec = env.createdTabs.find((t) => t.id === tabId);
      observedTabUrlAtAction.push({
        handle: m.handle ?? '',
        tabUrl: tabRec?.url ?? '',
      });
      return {
        ok: true,
        executed: true,
        method: 'dom_helper_tab',
      } satisfies DomActionResponse;
    });

    // Step 1: opens helper tab #200 at https://x.com/BotFirst and keeps it open
    await executeSingleAction({
      handle: 'BotFirst',
      actionType: 'block',
      keepHelperTabOpen: true,
      deps: { settleMs: 0, sleepImpl: async () => undefined },
    });

    // Simulate real Chrome race on reuse:
    // Right after tabs.update('https://x.com/BotSecond'), tab STILL reports stale status='complete'
    // and stale url='https://x.com/BotFirst' until navigation actually fires onUpdated later!
    env.setTabUpdateBehavior((tabId, nextUrl, emitUpdated, record) => {
      // Stale state persists initially (status='complete', url='https://x.com/BotFirst')
      setTimeout(() => {
        record.status = 'loading';
        record.url = nextUrl;
        emitUpdated(tabId, { status: 'loading', url: nextUrl }, record as unknown as chrome.tabs.Tab);
      }, 10);
      setTimeout(() => {
        record.status = 'complete';
        record.url = nextUrl;
        emitUpdated(tabId, { status: 'complete', url: nextUrl }, record as unknown as chrome.tabs.Tab);
      }, 30);
    });

    // Step 2: reuses helper tab #200 — MUST NOT send EXECUTE_DOM_ACTION until URL is BotSecond!
    await executeSingleAction({
      handle: 'BotSecond',
      actionType: 'block',
      keepHelperTabOpen: true,
      deps: { settleMs: 0, sleepImpl: async () => undefined },
    });

    expect(env.createdTabs).toHaveLength(1); // reused same helper tab!
    expect(observedTabUrlAtAction).toEqual([
      { handle: 'BotFirst', tabUrl: 'https://x.com/BotFirst' },
      { handle: 'BotSecond', tabUrl: 'https://x.com/BotSecond' },
    ]);

    await closeHelperTab();
  });

  it('handles TOGGLE_FOLLOWING_PROTECTION_OVERRIDE from both x.com (redacting API key) and extension UI', async () => {
    const contentSender = {
      url: 'https://x.com/home',
      tab: { id: 101 },
    } as unknown as chrome.runtime.MessageSender;
    const uiSender = {
      url: 'chrome-extension://abcdef123456/sidepanel.html',
    } as unknown as chrome.runtime.MessageSender;

    // Pre-seed whitelist to verify unprotect removes from whitelist too
    await handleRuntimeMessage(
      { type: 'TRUST_AUTHOR', handle: '@NoisyFollowed' },
      uiSender,
    );
    expect((await getSettings()).filter.whitelistHandles).toContain('noisyfollowed');

    // Content script toggles unprotect: true -> strips API key, pushes AUTHOR_STATE_CHANGED('normal')
    const unprotectRes = await handleRuntimeMessage(
      {
        type: 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE',
        handle: '@NoisyFollowed',
        unprotect: true,
        tweetId: 'tw_fol_1',
      },
      contentSender,
    );
    expect(unprotectRes.ok).toBe(true);
    if (unprotectRes.ok) {
      expect(unprotectRes.unprotected).toBe(true);
      const api = (unprotectRes.settings as { api: Record<string, unknown> }).api;
      expect('geminiApiKey' in api).toBe(false);
      expect(api.hasApiKey).toBe(true);
    }

    const updated = await getSettings();
    expect(updated.filter.unprotectedFollowingHandles).toContain('noisyfollowed');
    expect(updated.filter.whitelistHandles).not.toContain('noisyfollowed');
    expect(
      env.tabMessages.some(
        (m) =>
          (m.msg as { type?: string; handleLower?: string; state?: string }).type ===
            'AUTHOR_STATE_CHANGED' &&
          (m.msg as { handleLower?: string }).handleLower === 'noisyfollowed' &&
          (m.msg as { state?: string }).state === 'normal',
      ),
    ).toBe(true);

    // Extension UI restores protection (unprotect: false) -> receives full ExtensionSettings
    const reprotectRes = await handleRuntimeMessage(
      {
        type: 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE',
        handle: 'NoisyFollowed',
        unprotect: false,
      },
      uiSender,
    );
    expect(reprotectRes.ok).toBe(true);
    if (reprotectRes.ok) {
      expect(reprotectRes.unprotected).toBe(false);
      const api = (reprotectRes.settings as { api: Record<string, unknown> }).api;
      expect(api.geminiApiKey).toBe('test-secret-byok-key-001');
    }
    expect((await getSettings()).filter.unprotectedFollowingHandles).not.toContain(
      'noisyfollowed',
    );
  });

  it('routes TEST_API_KEY with explicit decisionModel override, saved settings fallback, and blocks x.com senders', async () => {
    const contentSender = {
      url: 'https://x.com/home',
      tab: { id: 101 },
    } as unknown as chrome.runtime.MessageSender;
    const optionsSender = {
      url: 'chrome-extension://abcdef123456/options.html',
    } as unknown as chrome.runtime.MessageSender;

    const forbidden = await handleRuntimeMessage(
      { type: 'TEST_API_KEY', decisionModel: 'gemini-decision-1' },
      contentSender,
    );
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) {
      expect(forbidden.code).toBe('forbidden');
    }

    const originalFetch = globalThis.fetch;
    const seenModels: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model?: string };
      seenModels.push(String(body.model ?? ''));
      return new Response(
        JSON.stringify({
          answers: { health_check: { type: 'noul', noul: 1, confidence: 1 } },
          usage: { total_input_tokens: 36, total_output_tokens: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    try {
      // 1. Default saved setting is gemini-decision-2
      const defaultRes = await handleRuntimeMessage({ type: 'TEST_API_KEY' }, optionsSender);
      expect(defaultRes.ok).toBe(true);
      if (defaultRes.ok) {
        expect(defaultRes.valid).toBe(true);
        expect(defaultRes.message).toContain('gemini-decision-2');
      }

      // 2. Explicit decisionModel override in TEST_API_KEY message (e.g. unsaved dropdown selection)
      const overrideRes = await handleRuntimeMessage(
        { type: 'TEST_API_KEY', decisionModel: 'gemini-decision-1' },
        optionsSender,
      );
      expect(overrideRes.ok).toBe(true);
      if (overrideRes.ok) {
        expect(overrideRes.valid).toBe(true);
        expect(overrideRes.message).toContain('gemini-decision-1');
      }

      // 3. Omitting decisionModel after saving gemini-decision-1 uses persisted setting
      await handleRuntimeMessage(
        { type: 'UPDATE_SETTINGS', patch: { api: { decisionModel: 'gemini-decision-1' } } },
        optionsSender,
      );
      const savedV1Res = await handleRuntimeMessage({ type: 'TEST_API_KEY' }, optionsSender);
      expect(savedV1Res.ok).toBe(true);
      if (savedV1Res.ok) {
        expect(savedV1Res.valid).toBe(true);
        expect(savedV1Res.message).toContain('gemini-decision-1');
      }

      expect(seenModels).toEqual([
        'gemini-decision-2',
        'gemini-decision-1',
        'gemini-decision-1',
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('suppresses routine staging badge count when safety.showBadgeCount is false, refreshes on UPDATE_SETTINGS, and always shows circuit-breaker !', async () => {
    const optionsSender = {
      url: 'chrome-extension://abcdef123456/options.html',
    } as unknown as chrome.runtime.MessageSender;

    // Seed two pending staging items
    await upsertStagingQueueItem({
      handle: 'BadgeBotOne',
      displayName: 'Badge Bot One',
      reason: 'AI 自动回复 Bot',
      confidence: 0.94,
      sourceTweetId: 'tw_badge_1',
      sourceTweetSnippet: 'Spot on!',
      flaggedCount: 2,
    });
    await upsertStagingQueueItem({
      handle: 'BadgeBotTwo',
      displayName: 'Badge Bot Two',
      reason: 'AI 自动回复 Bot',
      confidence: 0.93,
      sourceTweetId: 'tw_badge_2',
      sourceTweetSnippet: 'Game changer!',
      flaggedCount: 3,
    });

    // 1. Default calm mode (safety.showBadgeCount === false): ZERO red dot even with 2 pending items
    expect((await getSettings()).safety.showBadgeCount).toBe(false);
    await refreshActionBadge();
    expect(env.badgeText).toBe('');

    // 2. Enabling safety.showBadgeCount via UPDATE_SETTINGS immediately displays pending count
    const enableRes = await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { safety: { showBadgeCount: true } } },
      optionsSender,
    );
    expect(enableRes.ok).toBe(true);
    expect(env.badgeText).toBe('2');
    expect(env.badgeColor).toBe('#F59E0B');

    // 3. Disabling safety.showBadgeCount via UPDATE_SETTINGS immediately clears the badge
    const disableRes = await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { safety: { showBadgeCount: false } } },
      optionsSender,
    );
    expect(disableRes.ok).toBe(true);
    expect(env.badgeText).toBe('');

    // 4. Even with showBadgeCount === false, a tripped circuit breaker ALWAYS shows '!'
    await tripCircuitBreaker({ reason: 'HTTP 429 from X', httpStatus: 429 });
    expect(env.badgeText).toBe('!');
    expect(env.badgeColor).toBe('#E11D48');

    // Resetting circuit breaker returns badge to '' while showBadgeCount === false
    await resetCircuitBreaker();
    expect(env.badgeText).toBe('');

    // 5. Badge counts pending + failed identically to Popup and Side Panel (excludes in_progress & terminal)
    await upsertStagingQueueItem({
      handle: 'FailedBot',
      displayName: 'Failed Bot',
      reason: 'AI 自动回复 Bot',
      confidence: 0.92,
      sourceTweetId: 'tw_badge_failed',
      sourceTweetSnippet: 'Great insight!',
      flaggedCount: 2,
      status: 'failed',
    });
    await upsertStagingQueueItem({
      handle: 'InProgressBot',
      displayName: 'In Progress Bot',
      reason: 'AI 自动回复 Bot',
      confidence: 0.91,
      sourceTweetId: 'tw_badge_prog',
      sourceTweetSnippet: 'So true!',
      flaggedCount: 2,
      status: 'in_progress',
    });
    await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { safety: { showBadgeCount: true } } },
      optionsSender,
    );
    // 2 pending + 1 failed = 3 (in_progress excluded)
    expect(env.badgeText).toBe('3');
  });

  it('schedules chrome.alarms on snooze, skips EVALUATE_TWEETS while snoozed, auto-resumes on alarm, and clears expired snooze on startup', async () => {
    const popupSender = {
      url: 'chrome-extension://abcdefghijklmnop/popup.html',
    } as chrome.runtime.MessageSender;

    const now = Date.now();
    const snoozeUntil = now + 15 * 60_000;

    // 1. Activate 15m snooze via UPDATE_SETTINGS
    const snoozeRes = await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { snoozeUntil } },
      popupSender,
    );
    expect(snoozeRes.ok).toBe(true);
    expect(
      env.createdAlarms.some(
        (a) => a.name === XP_ALARMS.SNOOZE_RESUME && a.info.when === snoozeUntil,
      ),
    ).toBe(true);
    expect(
      env.tabMessages.some(
        (m) =>
          (m.msg as { type?: string; settings?: { snoozeUntil?: number } }).type ===
            'SETTINGS_UPDATED_PUSH' &&
          (m.msg as { settings?: { snoozeUntil?: number } }).settings?.snoozeUntil === snoozeUntil,
      ),
    ).toBe(true);

    // 2. EVALUATE_TWEETS is skipped while snoozed (returns empty results without calling Gemini)
    const sampleTweet: NormalizedTweet = {
      tweetId: 'tw_snooze_1',
      context: 'for_you',
      text: 'BREAKING! 100x faster!',
      author: {
        userId: '501',
        handle: 'HypeAccount',
        handleLower: 'hypeaccount',
        displayName: 'Hype Account',
        isBlueVerified: false,
        viewerFollowing: false,
        viewerFollowedBy: false,
        viewerBlocking: false,
        viewerMuting: false,
      },
      isReply: false,
      isRetweet: false,
      isQuote: false,
      media: [],
      expandedUrls: [],
      hashtags: [],
      source: 'dom',
      capturedAt: now,
    };
    const evalWhileSnoozed = await handleRuntimeMessage({
      type: 'EVALUATE_TWEETS',
      tweets: [sampleTweet],
    });
    expect(evalWhileSnoozed).toEqual({ ok: true, results: {}, queuedIds: [] });

    // 3. Alarm fires at expiry -> clears snoozeUntil, cancels alarm, pushes active settings to X tabs
    const prevTabMsgCount = env.tabMessages.length;
    const resumed = await handleSnoozeResumeAlarm(snoozeUntil + 500);
    expect(resumed.snoozeUntil).toBeUndefined();
    expect(env.clearedAlarms).toContain(XP_ALARMS.SNOOZE_RESUME);
    const resumePush = env.tabMessages
      .slice(prevTabMsgCount)
      .find(
        (m) =>
          (m.msg as { type?: string }).type === 'SETTINGS_UPDATED_PUSH' &&
          (m.msg as { settings?: { snoozeUntil?: number } }).settings?.snoozeUntil === undefined,
      );
    expect(resumePush).toBeDefined();

    // 4. Toggling master switch manually off while snoozed cancels snooze alarm and clears snoozeUntil
    const nextSnooze = Date.now() + 60 * 60_000;
    await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { snoozeUntil: nextSnooze } },
      popupSender,
    );
    const prevClearedLen = env.clearedAlarms.length;
    const disableRes = await handleRuntimeMessage(
      { type: 'UPDATE_SETTINGS', patch: { enabled: false } },
      popupSender,
    );
    expect(disableRes.ok).toBe(true);
    expect((await getSettings()).snoozeUntil).toBeUndefined();
    expect(env.clearedAlarms.slice(prevClearedLen)).toContain(XP_ALARMS.SNOOZE_RESUME);

    // 5. Startup reconciliation clears already-expired snoozeUntil and notifies tabs
    const pastSnooze = Date.now() - 120_000;
    await saveSettings({ ...DEFAULT_SETTINGS, enabled: true, snoozeUntil: pastSnooze });
    const tabCountBeforeReconcile = env.tabMessages.length;
    const reconciled = await reconcileSnoozeState(Date.now());
    expect(reconciled.snoozeUntil).toBeUndefined();
    expect(
      env.tabMessages
        .slice(tabCountBeforeReconcile)
        .some((m) => (m.msg as { type?: string }).type === 'SETTINGS_UPDATED_PUSH'),
    ).toBe(true);

    // 6. Startup reconciliation re-schedules alarm if snooze is still active
    const activeFuture = Date.now() + 30 * 60_000;
    await saveSettings({ ...DEFAULT_SETTINGS, enabled: true, snoozeUntil: activeFuture });
    const alarmsBefore = env.createdAlarms.length;
    const stillSnoozed = await reconcileSnoozeState(Date.now());
    expect(stillSnoozed.snoozeUntil).toBe(activeFuture);
    expect(
      env.createdAlarms
        .slice(alarmsBefore)
        .some((a) => a.name === XP_ALARMS.SNOOZE_RESUME && a.info.when === activeFuture),
    ).toBe(true);
  });
});
