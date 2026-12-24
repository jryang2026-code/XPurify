import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import {
  DEFAULT_BATCH_EXECUTION_STATE,
  DEFAULT_CIRCUIT_BREAKER_STATE,
  DEFAULT_SETTINGS,
  createEmptyDailyUsage,
} from '@shared/constants';
import { mergeSettingsPatch } from '@shared/storage';
import type {
  BackgroundBroadcastEvent,
  DashboardSnapshot,
  DeepPartial,
  ExtensionSettings,
  RuntimeMessage,
  RuntimeMessageResponseMap,
} from '@shared/types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export type MockMessageHandler = (
  msg: RuntimeMessage,
) =>
  | ({ ok: true } & RuntimeMessageResponseMap[RuntimeMessage['type']])
  | { ok: false; error: string; code?: string }
  | Promise<
      | ({ ok: true } & RuntimeMessageResponseMap[RuntimeMessage['type']])
      | { ok: false; error: string; code?: string }
    >;

export interface ChromeMockController {
  sentMessages: RuntimeMessage[];
  openOptionsPageSpy: ReturnType<typeof vi.fn>;
  sidePanelOpenSpy: ReturnType<typeof vi.fn>;
  tabsQuerySpy: ReturnType<typeof vi.fn>;
  tabsSendMessageSpy: ReturnType<typeof vi.fn>;
  tabsCreateSpy: ReturnType<typeof vi.fn>;
  emitBroadcast: (event: BackgroundBroadcastEvent) => Promise<void>;
  emitStorageChange: (changes: Record<string, chrome.storage.StorageChange>) => Promise<void>;
  setLastError: (message: string | undefined) => void;
  setActiveTab: (tab: Partial<chrome.tabs.Tab> | undefined) => void;
}

export function installChromeMock(
  handler: MockMessageHandler,
  options?: { enableSidePanelApi?: boolean },
): ChromeMockController {
  const sentMessages: RuntimeMessage[] = [];
  const runtimeListeners = new Set<(msg: unknown) => void>();
  const storageListeners = new Set<
    (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
  >();

  let currentLastError: { message: string } | undefined;
  let activeTab: Partial<chrome.tabs.Tab> | undefined = {
    id: 42,
    windowId: 7,
    url: 'https://x.com/home',
    active: true,
  };

  const openOptionsPageSpy = vi.fn();
  const sidePanelOpenSpy = vi.fn().mockResolvedValue(undefined);
  const tabsCreateSpy = vi.fn().mockResolvedValue({ id: 99 });
  const tabsSendMessageSpy = vi.fn(
    (
      _tabId: number,
      _msg: unknown,
      cb?: (resp: unknown) => void,
    ) => {
      if (cb) cb({ ok: true, found: true });
      return undefined;
    },
  );
  const tabsQuerySpy = vi.fn(
    (
      _queryInfo: chrome.tabs.QueryInfo,
      cb?: (tabs: chrome.tabs.Tab[]) => void,
    ) => {
      const list = activeTab ? [activeTab as chrome.tabs.Tab] : [];
      if (cb) cb(list);
      return undefined;
    },
  );

  const sendMessage = vi.fn(
    (msg: RuntimeMessage, callback?: (response: unknown) => void) => {
      sentMessages.push(msg);
      const resultOrPromise = handler(msg);
      if (callback) {
        Promise.resolve(resultOrPromise).then((res) => {
          callback(res);
        });
        return undefined;
      }
      return Promise.resolve(resultOrPromise);
    },
  );

  const mockChrome = {
    runtime: {
      get lastError() {
        return currentLastError;
      },
      sendMessage,
      openOptionsPage: openOptionsPageSpy,
      getURL: (path: string) => `chrome-extension://test-id/${path}`,
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => runtimeListeners.add(fn),
        removeListener: (fn: (msg: unknown) => void) => runtimeListeners.delete(fn),
      },
    },
    storage: {
      onChanged: {
        addListener: (
          fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
        ) => storageListeners.add(fn),
        removeListener: (
          fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
        ) => storageListeners.delete(fn),
      },
    },
    tabs: {
      query: tabsQuerySpy,
      sendMessage: tabsSendMessageSpy,
      create: tabsCreateSpy,
    },
    ...(options?.enableSidePanelApi
      ? {
          sidePanel: {
            open: sidePanelOpenSpy,
          },
        }
      : {}),
  };

  vi.stubGlobal('chrome', mockChrome);

  return {
    sentMessages,
    openOptionsPageSpy,
    sidePanelOpenSpy,
    tabsQuerySpy,
    tabsSendMessageSpy,
    tabsCreateSpy,
    setLastError: (message) => {
      currentLastError = message ? { message } : undefined;
    },
    setActiveTab: (tab) => {
      activeTab = tab;
    },
    emitBroadcast: async (event) => {
      await act(async () => {
        for (const fn of runtimeListeners) {
          fn(event);
        }
        await Promise.resolve();
      });
    },
    emitStorageChange: async (changes) => {
      await act(async () => {
        for (const fn of storageListeners) {
          fn(changes, 'local');
        }
        await Promise.resolve();
      });
    },
  };
}

export function createMockSettings(
  patch?: DeepPartial<ExtensionSettings>,
): ExtensionSettings {
  const base = mergeSettingsPatch(DEFAULT_SETTINGS, {
    api: { geminiApiKey: 'test-gemini-auth-key-001' },
    filter: { scope: { hidePromotedAds: true } },
  });
  return patch ? mergeSettingsPatch(base, patch) : base;
}

export function createMockSnapshot(
  overrides?: Partial<DashboardSnapshot>,
): DashboardSnapshot {
  const now = Date.now();
  const today = '2026-12-14';
  const settings = overrides?.settings ?? createMockSettings();
  return {
    settings,
    todayStats: {
      ...createEmptyDailyUsage(today),
      textInputTokens: 48200,
      imageInputTokens: 5600,
      stage1Calls: 120,
      stage2Calls: 3,
      cacheHits: 65,
      localMuteHits: 15,
      hiddenTweets: 28,
      stagedAuthors: 4,
      nativeBlocksExecuted: 2,
      nativeMutesExecuted: 1,
      estimatedCostUsd: 0.0054,
    },
    recentStats: [
      {
        ...createEmptyDailyUsage('2026-12-12'),
        stage1Calls: 90,
        cacheHits: 40,
        localMuteHits: 10,
        hiddenTweets: 19,
        estimatedCostUsd: 0.0041,
      },
      {
        ...createEmptyDailyUsage('2026-12-13'),
        stage1Calls: 110,
        cacheHits: 55,
        localMuteHits: 12,
        hiddenTweets: 24,
        estimatedCostUsd: 0.0049,
      },
    ],
    stagingQueue: [
      {
        handleLower: 'aibot_reply99',
        handle: 'AiBot_Reply99',
        displayName: 'AI Growth Bot',
        reason: 'AI 自动回复 Bot',
        dimensionId: 'ai_reply_bot',
        confidence: 0.94,
        sourceTweetId: '1880000001',
        sourceTweetSnippet: 'Not just a tool, it is a paradigm shift! Check my bio!',
        flaggedCount: 4,
        status: 'pending',
        addedAt: now - 180_000,
        updatedAt: now - 60_000,
      },
      {
        handleLower: 'hype_guru',
        handle: 'Hype_Guru',
        displayName: '100x Hype',
        reason: '反智 / 违背技术常识吹牛',
        dimensionId: 'implausible_tech',
        confidence: 0.91,
        sourceTweetId: '1880000002',
        sourceTweetSnippet: 'RIP PostgreSQL! I replaced all databases with 3 lines of bash.',
        flaggedCount: 2,
        status: 'pending',
        addedAt: now - 300_000,
        updatedAt: now - 120_000,
      },
    ],
    recentEvaluations: [
      {
        tweetId: '1880000003',
        authorHandle: 'alice_dev',
        authorHandleLower: 'alice_dev',
        authorDisplayName: 'Alice Dev',
        tweetSnippet: 'Just open-sourced our Rust benchmark harness with reproducible flamegraphs.',
        context: 'for_you',
        action: 'keep',
        source: 'gemini_decision',
        protectedByBuilder: true,
        builderProbability: 0.92,
        scores: [
          {
            id: 'clickbait_hype',
            label: '博眼球 / 夸张标题党',
            probability: 0.31,
            confidence: 0.88,
            threshold: 0.65,
            triggered: false,
          },
          {
            id: 'genuine_builder',
            label: '真工程师 / Builder 保护',
            probability: 0.92,
            confidence: 0.95,
            threshold: 0.65,
            triggered: true,
            isPositive: true,
          },
        ],
        evaluatedAt: now - 30_000,
      },
      {
        tweetId: '1880000004',
        authorHandle: 'rate_limited_post',
        authorHandleLower: 'rate_limited_post',
        authorDisplayName: 'Rate Limited Author',
        tweetSnippet: 'Some tweet scanned during transient API error.',
        context: 'for_you',
        action: 'keep',
        source: 'error_fallback',
        scores: [],
        errorMessage: 'HTTP 429: Gemini quota exceeded',
        evaluatedAt: now - 45_000,
      },
      {
        tweetId: '1880000001',
        authorHandle: 'AiBot_Reply99',
        authorHandleLower: 'aibot_reply99',
        authorDisplayName: 'AI Growth Bot',
        tweetSnippet: 'Not just a tool, it is a paradigm shift! Check my bio!',
        context: 'replies',
        action: 'stage_block',
        source: 'gemini_decision',
        primaryReason: 'AI 自动回复 Bot',
        primaryDimensionId: 'ai_reply_bot',
        primaryProbability: 0.94,
        builderProbability: 0.04,
        scores: [
          {
            id: 'ai_reply_bot',
            label: 'AI 自动回复 Bot',
            probability: 0.94,
            confidence: 0.92,
            threshold: 0.85,
            triggered: true,
          },
          {
            id: 'genuine_builder',
            label: '真工程师 / Builder 保护',
            probability: 0.04,
            confidence: 0.9,
            threshold: 0.65,
            triggered: false,
            isPositive: true,
          },
        ],
        evaluatedAt: now - 60_000,
      },
      {
        tweetId: '1880000002',
        authorHandle: 'Hype_Guru',
        authorHandleLower: 'hype_guru',
        authorDisplayName: '100x Hype',
        tweetSnippet: 'RIP PostgreSQL! I replaced all databases with 3 lines of bash.',
        tweetText:
          'RIP PostgreSQL! I replaced all production databases with 3 lines of bash. Benchmark details: https://example.com/fake-bench',
        expandedUrls: ['https://example.com/fake-bench'],
        tweetCreatedAt: '2026-12-14T10:00:00Z',
        context: 'for_you',
        action: 'collapse',
        source: 'gemini_decision',
        primaryReason: '反智 / 违背技术常识吹牛',
        primaryDimensionId: 'implausible_tech',
        primaryProbability: 0.91,
        builderProbability: 0.08,
        scores: [
          {
            id: 'implausible_tech',
            label: '反智 / 违背技术常识吹牛',
            probability: 0.91,
            confidence: 0.89,
            threshold: 0.68,
            triggered: true,
          },
        ],
        evaluatedAt: now - 120_000,
      },
    ],
    recentHidden: [
      {
        tweetId: '1880000001',
        authorHandle: 'AiBot_Reply99',
        authorHandleLower: 'aibot_reply99',
        authorDisplayName: 'AI Growth Bot',
        tweetSnippet: 'Not just a tool, it is a paradigm shift! Check my bio!',
        context: 'replies',
        action: 'stage_block',
        source: 'gemini_decision',
        primaryReason: 'AI 自动回复 Bot',
        primaryDimensionId: 'ai_reply_bot',
        primaryProbability: 0.94,
        builderProbability: 0.04,
        scores: [
          {
            id: 'ai_reply_bot',
            label: 'AI 自动回复 Bot',
            probability: 0.94,
            confidence: 0.92,
            threshold: 0.85,
            triggered: true,
          },
          {
            id: 'genuine_builder',
            label: '真工程师 / Builder 保护',
            probability: 0.04,
            confidence: 0.9,
            threshold: 0.65,
            triggered: false,
            isPositive: true,
          },
        ],
        evaluatedAt: now - 60_000,
      },
      {
        tweetId: '1880000002',
        authorHandle: 'Hype_Guru',
        authorHandleLower: 'hype_guru',
        authorDisplayName: '100x Hype',
        tweetSnippet: 'RIP PostgreSQL! I replaced all databases with 3 lines of bash.',
        tweetText:
          'RIP PostgreSQL! I replaced all production databases with 3 lines of bash. Benchmark details: https://example.com/fake-bench',
        expandedUrls: ['https://example.com/fake-bench'],
        tweetCreatedAt: '2026-12-14T10:00:00Z',
        context: 'for_you',
        action: 'collapse',
        source: 'gemini_decision',
        primaryReason: '反智 / 违背技术常识吹牛',
        primaryDimensionId: 'implausible_tech',
        primaryProbability: 0.91,
        builderProbability: 0.08,
        scores: [
          {
            id: 'implausible_tech',
            label: '反智 / 违背技术常识吹牛',
            probability: 0.91,
            confidence: 0.89,
            threshold: 0.68,
            triggered: true,
          },
        ],
        evaluatedAt: now - 120_000,
      },
    ],
    repeatOffenders: [
      {
        handleLower: 'aibot_reply99',
        handle: 'AiBot_Reply99',
        displayName: 'AI Growth Bot',
        flaggedCount: 4,
        aiBotFlags: 3,
        hypeFlags: 1,
        trustedCount: 0,
        autoLocalMuted: true,
        firstSeenAt: now - 86_400_000,
        lastSeenAt: now - 60_000,
        sampleReasons: ['AI 自动回复 Bot', '互动 / 引流诱饵'],
        lastTweetId: '1880000001',
      },
    ],
    auditLog: [
      {
        id: 1,
        timestamp: now - 90_000,
        action: 'native_block',
        handle: 'spammer_one',
        handleLower: 'spammer_one',
        method: 'dom_visible',
        success: true,
        detail: '批量拉黑队列执行成功',
      },
      {
        id: 2,
        timestamp: now - 240_000,
        action: 'local_mute',
        handle: 'AiBot_Reply99',
        handleLower: 'aibot_reply99',
        method: 'local_only',
        success: true,
        detail: '累计违规达到 3 次自动本地屏蔽',
      },
    ],
    batchState: {
      ...DEFAULT_BATCH_EXECUTION_STATE,
      actionsToday: 3,
      actionsLast15Min: 1,
    },
    circuitBreaker: { ...DEFAULT_CIRCUIT_BREAKER_STATE },
    ...overrides,
  };
}

export interface RenderedHarness {
  container: HTMLDivElement;
  unmount: () => Promise<void>;
}

export async function renderUi(element: React.ReactElement): Promise<RenderedHarness> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;

  await act(async () => {
    root = createRoot(container);
    root.render(element);
  });
  await flushPromises();

  return {
    container,
    unmount: async () => {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
    },
  };
}

export async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

export async function clickEl(el: Element | null): Promise<void> {
  if (!el) throw new Error('clickEl: target element not found');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flushPromises();
}

export async function pressKey(el: Element | null, key: string): Promise<void> {
  if (!el) throw new Error('pressKey: target element not found');
  await act(async () => {
    (el as HTMLElement).focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await flushPromises();
}

export async function setInputValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null,
  value: string,
): Promise<void> {
  if (!el) throw new Error('setInputValue: target element not found');
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  await act(async () => {
    descriptor?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flushPromises();
}
