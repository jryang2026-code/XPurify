import type {
  BackgroundBroadcastEvent,
  BackgroundToContentMessage,
  RuntimeMessage,
  RuntimeMessageResponseMap,
} from '@shared/types';

export type RuntimeMessageByType<T extends RuntimeMessage['type']> = Extract<
  RuntimeMessage,
  { type: T }
>;

export type SafeRuntimeResult<T extends RuntimeMessage['type']> =
  | { ok: true; data: RuntimeMessageResponseMap[T]; error?: undefined; code?: undefined }
  | { ok: false; data?: undefined; error: string; code?: string };

function parseWireResponse<T extends RuntimeMessage['type']>(
  raw: unknown,
  lastErrorMsg?: string,
): SafeRuntimeResult<T> {
  if (lastErrorMsg) {
    return { ok: false, error: lastErrorMsg };
  }
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, error: '后台服务未返回有效响应，请检查扩展状态' };
  }

  const record = raw as Record<string, unknown>;
  if (record.ok === false) {
    const error =
      typeof record.error === 'string' && record.error.trim().length > 0
        ? record.error
        : '后台处理请求失败';
    const code = typeof record.code === 'string' ? record.code : undefined;
    return { ok: false, error, code };
  }

  if (record.ok === true) {
    const payload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (k !== 'ok') {
        payload[k] = v;
      }
    }
    return {
      ok: true,
      data: payload as RuntimeMessageResponseMap[T],
    };
  }

  return { ok: false, error: '后台返回了未知格式的响应' };
}

/**
 * Strictly typed Chrome Runtime IPC wrapper.
 * Supports both callback-style Chrome MV3 runtime.sendMessage (with lastError)
 * and Promise-returning mocks in unit tests.
 */
export function sendRuntimeMessage<T extends RuntimeMessage['type']>(
  msg: RuntimeMessageByType<T>,
): Promise<SafeRuntimeResult<T>>;
export function sendRuntimeMessage<M extends RuntimeMessage>(
  msg: M,
): Promise<SafeRuntimeResult<M['type']>>;
export function sendRuntimeMessage<T extends RuntimeMessage['type']>(
  msg: RuntimeMessageByType<T>,
): Promise<SafeRuntimeResult<T>> {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      resolve({ ok: false, error: 'Chrome 扩展运行时不可用' });
      return;
    }

    let settled = false;
    const finish = (raw: unknown, lastErrorMsg?: string) => {
      if (settled) return;
      settled = true;
      resolve(parseWireResponse<T>(raw, lastErrorMsg));
    };

    try {
      const sendFn = chrome.runtime.sendMessage as unknown as (
        this: typeof chrome.runtime,
        message: RuntimeMessageByType<T>,
        callback: (response: unknown) => void,
      ) => unknown;

      const maybePromise = sendFn.call(chrome.runtime, msg, (response: unknown) => {
        const errMsg = chrome.runtime?.lastError?.message;
        finish(response, errMsg);
      });

      if (
        maybePromise !== null &&
        typeof maybePromise === 'object' &&
        'then' in maybePromise &&
        typeof (maybePromise as PromiseLike<unknown>).then === 'function'
      ) {
        (maybePromise as PromiseLike<unknown>).then(
          (res) => finish(res),
          (err: unknown) =>
            finish(undefined, err instanceof Error ? err.message : String(err)),
        );
      }
    } catch (err) {
      finish(undefined, err instanceof Error ? err.message : String(err));
    }
  });
}

export function isBackgroundBroadcastEvent(msg: unknown): msg is BackgroundBroadcastEvent {
  if (typeof msg !== 'object' || msg === null) return false;
  const t = (msg as Record<string, unknown>).type;
  return (
    t === 'XP_BROADCAST_DASHBOARD_DIRTY' ||
    t === 'XP_BROADCAST_BATCH_STATE' ||
    t === 'XP_BROADCAST_CIRCUIT_BREAKER'
  );
}

export function subscribeBroadcastEvents(
  listener: (event: BackgroundBroadcastEvent) => void,
): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) {
    return () => undefined;
  }

  const handler = (message: unknown): void => {
    if (isBackgroundBroadcastEvent(message)) {
      listener(message);
    }
  };

  chrome.runtime.onMessage.addListener(handler);
  return () => {
    chrome.runtime.onMessage.removeListener(handler);
  };
}

export function openOptionsPage(): void {
  if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL && chrome.tabs?.create) {
    void chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
  }
}

async function queryActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return undefined;
  try {
    const tabs = await new Promise<chrome.tabs.Tab[]>((resolve) => {
      let settled = false;
      const done = (result: chrome.tabs.Tab[] | undefined) => {
        if (settled) return;
        settled = true;
        resolve(Array.isArray(result) ? result : []);
      };
      const queryFn = chrome.tabs.query as unknown as (
        this: typeof chrome.tabs,
        q: chrome.tabs.QueryInfo,
        cb: (tabs: chrome.tabs.Tab[]) => void,
      ) => unknown;
      const maybePromise = queryFn.call(
        chrome.tabs,
        { active: true, currentWindow: true },
        (res) => done(res),
      );

      if (
        maybePromise &&
        typeof (maybePromise as PromiseLike<chrome.tabs.Tab[]>).then === 'function'
      ) {
        (maybePromise as PromiseLike<chrome.tabs.Tab[]>).then(
          (res) => done(res),
          () => done([]),
        );
      }
    });
    return tabs[0];
  } catch {
    return undefined;
  }
}

export interface ActiveTabTarget {
  tabId?: number;
  windowId?: number;
}

export async function queryActiveTabTarget(): Promise<ActiveTabTarget> {
  const activeTab = await queryActiveTab();
  return {
    tabId: activeTab?.id,
    windowId: activeTab?.windowId,
  };
}

/**
 * Opens Chrome Side Panel while preserving the user gesture.
 * When `chrome.sidePanel.open` is available and a pre-queried `windowId` or `tabId`
 * is provided, calls `chrome.sidePanel.open(...)` SYNCHRONOUSLY before any `await`.
 */
export function openSidePanelFromUi(
  target?: ActiveTabTarget,
): Promise<SafeRuntimeResult<'OPEN_SIDE_PANEL'>> {
  if (
    typeof chrome !== 'undefined' &&
    typeof chrome.sidePanel?.open === 'function' &&
    (typeof target?.windowId === 'number' || typeof target?.tabId === 'number')
  ) {
    const openOptions: chrome.sidePanel.OpenOptions =
      typeof target.windowId === 'number'
        ? { windowId: target.windowId }
        : { tabId: target.tabId as number };
    try {
      return Promise.resolve(chrome.sidePanel.open(openOptions)).then(
        () => ({ ok: true as const, data: { opened: true } }),
        (err: unknown) => ({
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } catch (err) {
      return Promise.resolve({
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return (async () => {
    const resolvedTabId =
      typeof target?.tabId === 'number' ? target.tabId : (await queryActiveTab())?.id;
    return sendRuntimeMessage({
      type: 'OPEN_SIDE_PANEL',
      tabId: resolvedTabId,
    });
  })();
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function openExternalUrl(url: string): void {
  if (!isSafeHttpUrl(url)) return;
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    try {
      void chrome.tabs.create({ url });
      return;
    } catch {
      // Fall through to window.open
    }
  }
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function buildTweetUrl(tweetId: string, authorHandle?: string): string {
  const cleanHandle = (authorHandle ?? '').trim().replace(/^@+/, '');
  const safeId = encodeURIComponent(tweetId);
  if (cleanHandle) {
    return `https://x.com/${encodeURIComponent(cleanHandle)}/status/${safeId}`;
  }
  return `https://x.com/i/web/status/${safeId}`;
}

export function buildProfileUrl(handle: string): string {
  const cleanHandle = handle.trim().replace(/^@+/, '');
  return `https://x.com/${encodeURIComponent(cleanHandle)}`;
}

export async function scrollToTweetOrOpen(
  tweetId: string,
  authorHandle?: string,
): Promise<{ scrolled: boolean; openedTab: boolean }> {
  const activeTab = await queryActiveTab();
  const isXTab =
    typeof activeTab?.url === 'string' &&
    /^https:\/\/(x\.com|twitter\.com)\//i.test(activeTab.url);

  if (isXTab && typeof activeTab?.id === 'number' && chrome.tabs?.sendMessage) {
    const msg: BackgroundToContentMessage = {
      type: 'SCROLL_TO_TWEET',
      tweetId,
    };
    const scrolled = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (val: boolean) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      try {
        const sendTabMsg = chrome.tabs.sendMessage as unknown as (
          this: typeof chrome.tabs,
          tabId: number,
          message: BackgroundToContentMessage,
          cb: (response: unknown) => void,
        ) => unknown;

        const maybePromise = sendTabMsg.call(
          chrome.tabs,
          activeTab.id as number,
          msg,
          (response: unknown) => {
            if (chrome.runtime?.lastError) {
              done(false);
              return;
            }
            if (typeof response === 'object' && response !== null) {
              const rec = response as Record<string, unknown>;
              done(rec.ok !== false && rec.found !== false);
              return;
            }
            done(true);
          },
        );

        if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
          (maybePromise as PromiseLike<unknown>).then(
            (response) => {
              if (typeof response === 'object' && response !== null) {
                const rec = response as Record<string, unknown>;
                done(rec.ok !== false && rec.found !== false);
              } else {
                done(true);
              }
            },
            () => done(false),
          );
        }
      } catch {
        done(false);
      }
    });

    if (scrolled) {
      return { scrolled: true, openedTab: false };
    }
  }

  openExternalUrl(buildTweetUrl(tweetId, authorHandle));
  return { scrolled: false, openedTab: true };
}

// ----------------------------------------------------------------------------
// Display Formatting Helpers
// ----------------------------------------------------------------------------

export function formatPercent(probability: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(probability) ? probability : 0));
  return `${Math.round(clamped * 100)}%`;
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.0000';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return tokens.toLocaleString('en-US');
}

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec}秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}天前`;
}

export function formatClockTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatCountdown(targetMs?: number, nowMs = Date.now()): string {
  if (typeof targetMs !== 'number' || !Number.isFinite(targetMs)) return '0秒';
  const remainingSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (remainingSec < 60) return `${remainingSec}秒`;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  if (mins < 60) return `${mins}分${secs > 0 ? `${secs}秒` : ''}`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}小时${remMins > 0 ? `${remMins}分` : ''}`;
}
