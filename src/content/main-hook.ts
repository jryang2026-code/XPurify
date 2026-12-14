// ============================================================================
// XPurify MAIN-World Network Interceptor (world: "MAIN", run_at: "document_start")
// Self-contained IIFE: hooks BOTH window.fetch and XMLHttpRequest to capture
// X GraphQL responses without disrupting X's own response streams, buffers
// early-load payloads until ISOLATED handshake, and emits HTTP 429/403/lock
// alerts immediately to trip the background circuit breaker.
// ============================================================================

import {
  XP_BRIDGE_CHANNEL,
  type MainWorldBridgeMessage,
  type NormalizedTweet,
  type TweetContext,
} from '@shared/types';
import { extractOperationName, parseGraphQLResponse } from './graphql-parser';

const HOOK_FLAG = '__XPURIFY_MAIN_HOOK_INSTALLED__';
const MAX_BUFFERED_TWEETS = 250;
const MAX_BUFFERED_ALERTS = 20;

interface BufferedTweetBatch {
  operationName: string;
  context: TweetContext;
  tweets: NormalizedTweet[];
}

interface BufferedHttpAlert {
  status: number;
  url: string;
  reason: string;
}

interface XhrMeta {
  method: string;
  url: string;
}

const WRITE_ACTION_URL_FRAGMENTS = [
  '/blocks/create',
  '/mutes/users/create',
  '/blocks/destroy',
  '/mutes/users/destroy',
  '/friendships/',
  '/ModerateTweet',
  '/CreateTweet',
  '/BlockUser',
  '/MuteUser',
];

const X_API_URL_RE =
  /\/i\/api\/|^https:\/\/api\.(?:x|twitter)\.com\/(?:graphql|1\.1|2)\//i;

function isXApiUrl(url: string): boolean {
  return X_API_URL_RE.test(url);
}

function isWriteActionUrl(url: string): boolean {
  return WRITE_ACTION_URL_FRAGMENTS.some((frag) => url.includes(frag));
}

function detectLockOrChallengeInBody(bodyText: string): { status: number; reason: string } | null {
  if (!bodyText || bodyText.length > 200_000) return null;
  // Check common X account lock / rate limit / challenge JSON error payloads
  if (/"code"\s*:\s*326\b/.test(bodyText)) {
    return { status: 403, reason: 'X 账号触发安全验证锁定 (error code 326)' };
  }
  if (/"code"\s*:\s*64\b/.test(bodyText)) {
    return { status: 403, reason: 'X 账号受限或暂停提示 (error code 64)' };
  }
  if (/"code"\s*:\s*88\b/.test(bodyText)) {
    return { status: 429, reason: 'X API 频率限制 (error code 88)' };
  }
  if (/arkose|funcaptcha|account_locked|login_challenge/i.test(bodyText)) {
    return { status: 403, reason: 'X 响应包含反自动化验证挑战' };
  }
  return null;
}

function resolveFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof input === 'object' && input !== null && 'url' in input) {
    return typeof input.url === 'string' ? input.url : '';
  }
  return '';
}

export function installMainHook(win: Window = window): () => void {
  const flaggedWin = win as unknown as Record<string, unknown>;
  if (flaggedWin[HOOK_FLAG]) {
    return () => undefined;
  }
  flaggedWin[HOOK_FLAG] = true;

  let activeNonce: string | null = null;
  let bufferedTweetCount = 0;
  const tweetBuffer: BufferedTweetBatch[] = [];
  const alertBuffer: BufferedHttpAlert[] = [];

  const postToBridge = (msg: MainWorldBridgeMessage): void => {
    try {
      const origin = win.location?.origin;
      const targetOrigin = origin && origin !== 'null' ? origin : '*';
      win.postMessage(msg, targetOrigin);
    } catch {
      // Never throw into X's runtime
    }
  };

  const emitTweetBatch = (
    operationName: string,
    context: TweetContext,
    tweets: NormalizedTweet[],
  ): void => {
    if (tweets.length === 0) return;

    if (activeNonce) {
      postToBridge({
        channel: XP_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'XP_GQL_TWEETS',
        operationName,
        context,
        tweets,
      });
      return;
    }

    tweetBuffer.push({ operationName, context, tweets });
    bufferedTweetCount += tweets.length;
    while (bufferedTweetCount > MAX_BUFFERED_TWEETS && tweetBuffer.length > 1) {
      const dropped = tweetBuffer.shift();
      if (dropped) {
        bufferedTweetCount -= dropped.tweets.length;
      }
    }
    if (bufferedTweetCount > MAX_BUFFERED_TWEETS && tweetBuffer.length === 1 && tweetBuffer[0]) {
      tweetBuffer[0].tweets = tweetBuffer[0].tweets.slice(-MAX_BUFFERED_TWEETS);
      bufferedTweetCount = tweetBuffer[0].tweets.length;
    }
  };

  const emitHttpAlert = (status: number, url: string, reason: string): void => {
    if (activeNonce) {
      postToBridge({
        channel: XP_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'XP_X_HTTP_ALERT',
        status,
        url,
        reason,
      });
      return;
    }

    alertBuffer.push({ status, url, reason });
    while (alertBuffer.length > MAX_BUFFERED_ALERTS) {
      alertBuffer.shift();
    }
  };

  const flushBuffers = (): void => {
    if (!activeNonce) return;
    while (alertBuffer.length > 0) {
      const alert = alertBuffer.shift();
      if (!alert) continue;
      postToBridge({
        channel: XP_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'XP_X_HTTP_ALERT',
        status: alert.status,
        url: alert.url,
        reason: alert.reason,
      });
    }
    while (tweetBuffer.length > 0) {
      const batch = tweetBuffer.shift();
      if (!batch) continue;
      postToBridge({
        channel: XP_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'XP_GQL_TWEETS',
        operationName: batch.operationName,
        context: batch.context,
        tweets: batch.tweets,
      });
    }
    bufferedTweetCount = 0;
  };

  const handleBridgeMessage = (event: MessageEvent): void => {
    try {
      if (event.source !== win) return;
      if (win.location?.origin && win.location.origin !== 'null' && event.origin !== win.location.origin) {
        return;
      }
      const data = event.data as Partial<MainWorldBridgeMessage> | null;
      if (!data || data.channel !== XP_BRIDGE_CHANNEL) return;
      if (data.type !== 'XP_BRIDGE_HELLO') return;
      if (data.ack === true) return;
      if (typeof data.nonce !== 'string' || data.nonce.length === 0) return;

      // Update active nonce (if new) and always reply with ack: true
      activeNonce = data.nonce;
      postToBridge({
        channel: XP_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'XP_BRIDGE_HELLO',
        ack: true,
      });
      flushBuffers();
    } catch {
      // Fail silently
    }
  };

  win.addEventListener('message', handleBridgeMessage);

  const inspectApiOutcome = (url: string, status: number, bodyText?: string): void => {
    if (status === 429) {
      emitHttpAlert(429, url, 'X API 返回 429 频率受限');
      return;
    }
    if (status === 403 && isWriteActionUrl(url)) {
      emitHttpAlert(403, url, 'X 写操作接口返回 403（可能触发风控或验证头失效）');
      return;
    }
    if (bodyText && (status >= 400 || isWriteActionUrl(url))) {
      const detected = detectLockOrChallengeInBody(bodyText);
      if (detected) {
        emitHttpAlert(detected.status, url, detected.reason);
      }
    }
  };

  const extractFocalIdFromUrl = (url: string): string | undefined => {
    try {
      const decoded = decodeURIComponent(url);
      const match = decoded.match(/"focalTweetId"\s*:\s*"(\d+)"/);
      return match?.[1];
    } catch {
      return undefined;
    }
  };

  const processGraphQLJson = (operationName: string, json: unknown, url?: string): void => {
    try {
      const requestedFocalId =
        operationName === 'TweetDetail' && url ? extractFocalIdFromUrl(url) : undefined;
      const parsed = parseGraphQLResponse(operationName, json, Date.now(), requestedFocalId);
      if (parsed.tweets.length > 0) {
        emitTweetBatch(operationName, parsed.context, parsed.tweets);
      }
    } catch {
      // Never propagate parse exceptions to host page
    }
  };

  // --------------------------------------------------------------------------
  // Hook 1: window.fetch
  // --------------------------------------------------------------------------
  const originalFetch = win.fetch?.bind(win);
  if (typeof originalFetch === 'function') {
    const patchedFetch: typeof window.fetch = async (input, init) => {
      const url = resolveFetchUrl(input);
      const response = await originalFetch(input, init);

      try {
        if (url && isXApiUrl(url)) {
          const status = response.status;
          const opName = extractOperationName(url);

          if (status === 429 || (status === 403 && isWriteActionUrl(url))) {
            inspectApiOutcome(url, status);
          } else if (opName && response.ok) {
            const clone = response.clone();
            clone
              .json()
              .then((json: unknown) => {
                processGraphQLJson(opName, json, url);
              })
              .catch(() => {
                // Ignore non-JSON or aborted stream
              });
          } else if (status >= 400 || isWriteActionUrl(url)) {
            const clone = response.clone();
            clone
              .text()
              .then((text: string) => {
                inspectApiOutcome(url, status, text);
              })
              .catch(() => {
                // Ignore stream errors
              });
          }
        }
      } catch {
        // Never disrupt host fetch
      }

      return response;
    };

    win.fetch = patchedFetch;
  }

  // --------------------------------------------------------------------------
  // Hook 2: XMLHttpRequest.prototype.open / send
  // --------------------------------------------------------------------------
  const XhrCtor = (win as Window & typeof globalThis).XMLHttpRequest;
  const origOpen = XhrCtor?.prototype?.open;
  const origSend = XhrCtor?.prototype?.send;
  const xhrMetaMap = new WeakMap<XMLHttpRequest, XhrMeta>();

  if (XhrCtor && origOpen && origSend) {
    XhrCtor.prototype.open = function patchedOpen(
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      try {
        const resolvedUrl = typeof url === 'string' ? url : url.href;
        xhrMetaMap.set(this, { method: method.toUpperCase(), url: resolvedUrl });
      } catch {
        // Ignore
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (origOpen as (...args: any[]) => void).call(this, method, url, ...rest);
    };

    XhrCtor.prototype.send = function patchedSend(
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      try {
        const meta = xhrMetaMap.get(this);
        if (meta && isXApiUrl(meta.url)) {
          const onLoad = (): void => {
            try {
              const status = this.status;
              const opName = extractOperationName(meta.url);

              if (status === 429 || (status === 403 && isWriteActionUrl(meta.url))) {
                inspectApiOutcome(meta.url, status);
                return;
              }

              if (opName && status >= 200 && status < 300) {
                if (this.responseType === 'json' && this.response) {
                  processGraphQLJson(opName, this.response, meta.url);
                } else if (
                  (this.responseType === '' || this.responseType === 'text') &&
                  typeof this.responseText === 'string' &&
                  this.responseText.length > 0
                ) {
                  processGraphQLJson(opName, JSON.parse(this.responseText), meta.url);
                }
                return;
              }

              if (
                (status >= 400 || isWriteActionUrl(meta.url)) &&
                (this.responseType === '' || this.responseType === 'text') &&
                typeof this.responseText === 'string'
              ) {
                inspectApiOutcome(meta.url, status, this.responseText);
              }
            } catch {
              // Fail silently
            }
          };

          this.addEventListener('load', onLoad, { once: true });
        }
      } catch {
        // Never disrupt host XHR
      }
      return origSend.call(this, body);
    };
  }

  return () => {
    win.removeEventListener('message', handleBridgeMessage);
    if (originalFetch) {
      win.fetch = originalFetch;
    }
    if (XhrCtor && origOpen && origSend) {
      XhrCtor.prototype.open = origOpen;
      XhrCtor.prototype.send = origSend;
    }
    delete flaggedWin[HOOK_FLAG];
  };
}

// Auto-install in browser runtime unless explicitly disabled by unit tests
const globalFlags = globalThis as unknown as Record<string, unknown>;
const isVitestEnv =
  typeof process !== 'undefined' &&
  typeof process.env === 'object' &&
  process.env !== null &&
  Boolean(process.env.VITEST);
if (typeof window !== 'undefined' && !globalFlags.__XPURIFY_TEST_NO_AUTO_INSTALL__ && !isVitestEnv) {
  installMainHook(window);
}
