import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { toPublicSettings } from '@shared/storage';
import {
  XP_BRIDGE_CHANNEL,
  type BackgroundToContentMessage,
  type NormalizedTweet,
  type RuntimeMessage,
  type TweetEvaluationResult,
} from '@shared/types';

import { XPurifyContentController, isContextScannable } from '@content/isolated';
import { installMainHook } from '@content/main-hook';

describe('XPurifyContentController (ISOLATED world)', () => {
  let controller: XPurifyContentController | null = null;
  let runtimeListeners: Array<
    (
      msg: BackgroundToContentMessage,
      sender: chrome.runtime.MessageSender,
      sendResponse: (resp?: unknown) => void,
    ) => boolean | void
  > = [];
  let sentMessages: RuntimeMessage[] = [];

  beforeEach(() => {
    document.body.innerHTML = '';
    runtimeListeners = [];
    sentMessages = [];

    const mockChrome = {
      runtime: {
        sendMessage: vi.fn(async (msg: RuntimeMessage) => {
          sentMessages.push(msg);
          if (msg.type === 'GET_PUBLIC_SETTINGS') {
            return { ok: true, settings: toPublicSettings(DEFAULT_SETTINGS) };
          }
          if (msg.type === 'EVALUATE_TWEETS') {
            const results: Record<string, TweetEvaluationResult> = {};
            for (const t of msg.tweets) {
              results[t.tweetId] = {
                tweetId: t.tweetId,
                authorHandle: t.author.handle,
                authorHandleLower: t.author.handleLower,
                authorDisplayName: t.author.displayName,
                tweetSnippet: t.text.slice(0, 100),
                context: t.context,
                action: 'collapse',
                source: 'gemini_decision',
                primaryReason: '博眼球 / 标题党',
                primaryDimensionId: 'clickbait_hype',
                primaryProbability: 0.89,
                scores: [],
                evaluatedAt: Date.now(),
              };
            }
            return { ok: true, results, queuedIds: [] };
          }
          return { ok: true };
        }),
        onMessage: {
          addListener: vi.fn((fn) => runtimeListeners.push(fn)),
          removeListener: vi.fn((fn) => {
            runtimeListeners = runtimeListeners.filter((l) => l !== fn);
          }),
        },
      },
    };
    (globalThis as unknown as Record<string, unknown>).chrome = mockChrome;
  });

  afterEach(() => {
    controller?.stop();
    controller = null;
    vi.restoreAllMocks();
  });

  it('respects settings.enabled and scope toggles in isContextScannable', () => {
    const pub = toPublicSettings(DEFAULT_SETTINGS);
    expect(isContextScannable('for_you', pub)).toBe(true);
    expect(isContextScannable('replies', pub)).toBe(true);
    expect(isContextScannable('following', pub)).toBe(false);
    expect(isContextScannable('search', pub)).toBe(false);
    expect(isContextScannable('for_you', { ...pub, enabled: false })).toBe(false);
  });

  it('evaluates visible tweets, renders slim_pill, forwards HTTP alerts, and restores DOM when paused', async () => {
    // Prepare a home "For you" DOM cell
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
      <div data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Hype Guy</span><span>@hypeguy</span></div>
          <a href="/hypeguy/status/333333"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">BREAKING! 99% of devs don't know this one trick!</div>
        </article>
      </div>
    `;

    // Shim jsdom window.postMessage to preserve transferred MessagePorts like Chrome
    const originalPostMessage = window.postMessage.bind(window);
    let capturedPort: MessagePort | null = null;
    let sawNonceField = false;
    window.postMessage = ((data: unknown, targetOrigin?: string, transfer?: Transferable[]) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      const ports = (transfer ?? []).filter((t): t is MessagePort => t instanceof MessagePort);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
            ports,
          }),
        );
      });
    }) as typeof window.postMessage;

    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as Record<string, unknown> | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO') {
        if ('nonce' in d) sawNonceField = true;
        if (!capturedPort && e.ports?.[0]) {
          capturedPort = e.ports[0];
          capturedPort.postMessage({
            channel: XP_BRIDGE_CHANNEL,
            type: 'XP_BRIDGE_HELLO',
            ack: true,
          });
        }
      }
    };
    window.addEventListener('message', onWinMsg);

    try {
      controller = new XPurifyContentController(document, window);
      controller.start();

      // Wait for debounce flush (150ms) + async mock message round-trip
      await new Promise((r) => setTimeout(r, 240));
      window.removeEventListener('message', onWinMsg);

      expect(sawNonceField).toBe(false);
      expect(capturedPort).not.toBeNull();

      // Verify EVALUATE_TWEETS was sent and slim_pill rendered without hiding cellInnerDiv
      expect(sentMessages.some((m) => m.type === 'EVALUATE_TWEETS')).toBe(true);
      const cell = document.querySelector<HTMLElement>('div[data-testid="cellInnerDiv"]')!;
      const article = cell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
      expect(cell.style.display).not.toBe('none');
      expect(article.classList.contains('xp-article-collapsed')).toBe(true);
      const pill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
      expect(pill.classList.contains('xp-pill-calm')).toBe(true);
      expect(pill.textContent).toContain('已折叠 · 标题党');
      expect(pill.title).toContain('博眼球 / 标题党 89%');

      // Simulate MAIN-world HTTP 429 alert over MessagePort -> forwarded to background as REPORT_X_HTTP_ALERT
      capturedPort!.postMessage({
        channel: XP_BRIDGE_CHANNEL,
        type: 'XP_X_HTTP_ALERT',
        status: 429,
        url: 'https://x.com/i/api/1.1/blocks/create.json',
        reason: 'X API 返回 429',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(sentMessages.some((m) => m.type === 'REPORT_X_HTTP_ALERT' && m.status === 429)).toBe(
        true,
      );

      // Simulate MAIN-world GraphQL tweet ingestion over MessagePort
      const gqlTweet: NormalizedTweet = {
        tweetId: '333333',
        context: 'for_you',
        text: 'Full GraphQL text',
        author: {
          userId: '88',
          handle: 'hypeguy',
          handleLower: 'hypeguy',
          displayName: 'Hype Guy',
          isBlueVerified: true,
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
        source: 'graphql',
        capturedAt: Date.now(),
      };
      capturedPort!.postMessage({
        channel: XP_BRIDGE_CHANNEL,
        type: 'XP_GQL_TWEETS',
        operationName: 'HomeTimeline',
        context: 'for_you',
        tweets: [gqlTweet],
      });
      await new Promise((r) => setTimeout(r, 20));

      // Push AUTHOR_STATE_CHANGED = 'trusted' -> immediately uncollapses!
      for (const listener of runtimeListeners) {
        listener(
          { type: 'AUTHOR_STATE_CHANGED', handleLower: 'hypeguy', state: 'trusted' },
          {} as chrome.runtime.MessageSender,
          vi.fn(),
        );
      }
      expect(article.classList.contains('xp-article-collapsed')).toBe(false);
      expect(cell.querySelector('[data-xp-role="pill-bar"]')).toBeNull();

      // Push SETTINGS_UPDATED_PUSH enabled=false -> clears all XPurify UI completely
      const disabledSettings = { ...toPublicSettings(DEFAULT_SETTINGS), enabled: false };
      for (const listener of runtimeListeners) {
        listener(
          { type: 'SETTINGS_UPDATED_PUSH', settings: disabledSettings },
          {} as chrome.runtime.MessageSender,
          vi.fn(),
        );
      }
      expect(cell.querySelector('[data-xp-ui="true"]')).toBeNull();
    } finally {
      window.removeEventListener('message', onWinMsg);
      (capturedPort as MessagePort | null)?.close();
      window.postMessage = originalPostMessage;
    }
  });

  it('retries XP_BRIDGE_HELLO until main-hook replies with ack:true over MessageChannel and stops retrying', async () => {
    window.history.replaceState({}, '', '/home');

    const originalFetch = window.fetch;
    const originalPostMessage = window.postMessage.bind(window);
    let teardownMain: (() => void) | null = null;

    // Shim jsdom's window.postMessage to match real Chrome's MessageEvent (including transferred ports)
    window.postMessage = ((data: unknown, targetOrigin?: string, transfer?: Transferable[]) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      const ports = (transfer ?? []).filter((t): t is MessagePort => t instanceof MessagePort);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
            ports,
          }),
        );
      });
    }) as typeof window.postMessage;

    const helloEvents: Array<{ ack?: boolean; hasNonce: boolean; portCount: number }> = [];
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as Record<string, unknown> | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO') {
        helloEvents.push({
          ack: d.ack as boolean | undefined,
          hasNonce: 'nonce' in d,
          portCount: e.ports?.length ?? 0,
        });
      }
    };
    window.addEventListener('message', onMsg);

    try {
      // Boot ISOLATED *before* MAIN hook exists (worst-case document_start ordering)
      controller = new XPurifyContentController(document, window);
      controller.start();

      // After initial hello (0ms), wait 30ms: no MAIN hook yet, retry timers must remain armed
      await new Promise((r) => setTimeout(r, 30));
      expect(helloEvents).toHaveLength(1);
      expect(helloEvents[0]).toEqual({ ack: false, hasNonce: false, portCount: 1 });

      // Now install MAIN hook; the 80ms retry from ISOLATED MUST establish MessageChannel handshake
      teardownMain = installMainHook(window);
      await new Promise((r) => setTimeout(r, 120));

      const countAfterConnect = helloEvents.length;
      expect(countAfterConnect).toBe(2);
      // Wait past the 300ms retry timer: no further XP_BRIDGE_HELLO retries should fire after ack!
      await new Promise((r) => setTimeout(r, 250));
      expect(helloEvents.length).toBe(countAfterConnect);
      // MAIN hook must NEVER echo ack:true or any nonce onto window.postMessage
      expect(helloEvents.some((e) => e.ack === true || e.hasNonce)).toBe(false);
    } finally {
      window.removeEventListener('message', onMsg);
      teardownMain?.();
      window.postMessage = originalPostMessage;
      window.fetch = originalFetch;
    }
  });

  it('handles CACHE_CLEARED_PUSH and renders Fact-Check errorMessage as error state', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
      </div>
      <div data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Claimer</span><span>@claimer</span></div>
          <a href="/claimer/status/555555"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">We invented quantum CPU in JavaScript!</div>
        </article>
      </div>
    `;

    // Extend chrome.runtime.sendMessage mock to return a FactCheckResult carrying errorMessage
    const sendMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    const prevImpl = sendMock.getMockImplementation()!;
    sendMock.mockImplementation(async (msg: RuntimeMessage) => {
      if (msg.type === 'REQUEST_FACT_CHECK') {
        sentMessages.push(msg);
        return {
          ok: true,
          result: {
            tweetId: msg.tweet.tweetId,
            verdict: 'unverifiable',
            verdictLabelZh: '暂无法证实',
            summaryZh: '当前为免费层 API Key，联网核查需使用付费层 Key。',
            citations: [],
            modelUsed: 'gemini-helium',
            checkedAt: Date.now(),
            errorMessage: 'Free tier does not support Google Search grounding',
          },
        };
      }
      return prevImpl(msg);
    });

    controller = new XPurifyContentController(document, window);
    controller.start();
    await new Promise((r) => setTimeout(r, 220));

    const evalCountBefore = sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length;
    expect(evalCountBefore).toBeGreaterThanOrEqual(1);

    // Click Fact-Check button on collapsed pill -> must render error state (NOT loaded!)
    const fcBtn = document.querySelector<HTMLButtonElement>('[data-xp-action="fact-check"]')!;
    fcBtn.click();
    await new Promise((r) => setTimeout(r, 30));

    const fcCard = document.querySelector<HTMLElement>('[data-xp-role="fact-check-card"]')!;
    expect(fcCard.textContent).toContain('核查失败');
    expect(fcCard.querySelector('.xp-fc-error')?.textContent).toContain('免费层');

    // Push CACHE_CLEARED_PUSH (target: 'all') -> clears fact-check card, clears decision cache, and re-evaluates!
    for (const listener of runtimeListeners) {
      listener(
        { type: 'CACHE_CLEARED_PUSH', target: 'all' },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }

    expect(document.querySelector('[data-xp-role="fact-check-card"]')).toBeNull();
    await new Promise((r) => setTimeout(r, 220));
    const evalCountAfter = sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length;
    expect(evalCountAfter).toBeGreaterThan(evalCountBefore);
  });

  it('does NOT cache error_fallback results and automatically re-evaluates 2026 XDS tweets once hasApiKey becomes true', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">为你推荐</a>
        <a role="tab" aria-selected="false">正在关注</a>
      </div>
      <ul>
        <li>
          <div role="article" style="position: relative;">
            <a href="/HypeBot2026/status/2026777"></a>
            <article role="none">
              <div id="t26-author"><a href="/HypeBot2026">HypeBot</a><span>@HypeBot2026</span></div>
              <a id="t26-time" href="/HypeBot2026/status/2026777"><time datetime="2026-12-14T11:00:00Z">10m</time></a>
              <div id="t26-text">BREAKING! Comment AI to get my secret prompt!</div>
            </article>
          </div>
        </li>
      </ul>
    `;

    let keyReady = false;
    const sendMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock.mockImplementation(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        const pub = toPublicSettings(DEFAULT_SETTINGS);
        return { ok: true, settings: { ...pub, api: { ...pub.api, hasApiKey: false } } };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        const results: Record<string, TweetEvaluationResult> = {};
        for (const t of msg.tweets) {
          results[t.tweetId] = keyReady
            ? {
                tweetId: t.tweetId,
                authorHandle: t.author.handle,
                authorHandleLower: t.author.handleLower,
                authorDisplayName: t.author.displayName,
                tweetSnippet: t.text.slice(0, 100),
                context: t.context,
                action: 'collapse',
                source: 'gemini_decision',
                primaryReason: '引流诱饵',
                primaryDimensionId: 'engagement_bait',
                primaryProbability: 0.93,
                scores: [],
                evaluatedAt: Date.now(),
              }
            : {
                tweetId: t.tweetId,
                authorHandle: t.author.handle,
                authorHandleLower: t.author.handleLower,
                authorDisplayName: t.author.displayName,
                tweetSnippet: t.text.slice(0, 100),
                context: t.context,
                action: 'keep',
                source: 'error_fallback',
                scores: [],
                evaluatedAt: Date.now(),
                errorMessage: 'API key missing',
              };
        }
        return { ok: true, results, queuedIds: [] };
      }
      return { ok: true };
    });

    controller = new XPurifyContentController(document, window);
    controller.start();

    // First scan runs with no API key -> receives error_fallback (MUST NOT be cached permanently)
    await new Promise((r) => setTimeout(r, 240));
    const cell = document.querySelector<HTMLElement>('div[role="article"]')!;
    const article = cell.querySelector<HTMLElement>('article[role="none"]')!;
    expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    // Hover bar is mounted even before purification
    expect(cell.querySelector('[data-xp-role="hover-bar"]')).not.toBeNull();

    // Now user configures API key -> background pushes SETTINGS_UPDATED_PUSH with hasApiKey: true
    keyReady = true;
    const pubReady = toPublicSettings(DEFAULT_SETTINGS);
    for (const listener of runtimeListeners) {
      listener(
        {
          type: 'SETTINGS_UPDATED_PUSH',
          settings: { ...pubReady, api: { ...pubReady.api, hasApiKey: true } },
        },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }

    // Wait for automatic re-evaluation debounce + mock round-trip
    await new Promise((r) => setTimeout(r, 240));
    expect(article.classList.contains('xp-article-collapsed')).toBe(true);
    const pill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
    expect(pill.classList.contains('xp-pill-calm')).toBe(true);
    expect(pill.textContent).toContain('已折叠 · 引流诱饵');
    expect(pill.title).toContain('引流诱饵 93%');
  });

  it('auto-collapses Promoted Ads at $0 cost (zero EVALUATE_TWEETS calls) and wires 1-click 开启净化 on followed accounts', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">为你推荐</a>
        <a role="tab" aria-selected="false">正在关注</a>
      </div>
      <ul>
        <li>
          <div role="article" id="ad-home-cell" style="position: relative;">
            <a href="/ExampleSponsor/status/2026111111111111111"></a>
            <article role="none">
              <div id="ad-author"><a href="/ExampleSponsor">Example Sponsor</a><span>@ExampleSponsor</span></div>
              <div id="ad-text">Sponsored ad newsletter</div>
              <div id="ad-promoted"><span>来自 x.com 的广告</span></div>
            </article>
          </div>
        </li>
        <li>
          <div role="article" id="followed-home-cell" style="position: relative;">
            <a href="/NoisyFollow/status/2026222222222222222"></a>
            <article role="none">
              <div id="nf-author"><a href="/NoisyFollow">Noisy Follow</a><span>@NoisyFollow</span></div>
              <div id="nf-text">Promo post from followed account</div>
            </article>
          </div>
        </li>
      </ul>
    `;

    const originalPostMessage = window.postMessage.bind(window);
    let capturedPort: MessagePort | null = null;
    window.postMessage = ((data: unknown, targetOrigin?: string, transfer?: Transferable[]) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      const ports = (transfer ?? []).filter((t): t is MessagePort => t instanceof MessagePort);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
            ports,
          }),
        );
      });
    }) as typeof window.postMessage;

    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO' && !capturedPort && e.ports?.[0]) {
        capturedPort = e.ports[0];
        capturedPort.postMessage({
          channel: XP_BRIDGE_CHANNEL,
          type: 'XP_BRIDGE_HELLO',
          ack: true,
        });
      }
    };
    window.addEventListener('message', onWinMsg);

    const sendMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    const eventOrder: string[] = [];
    let resolveToggle!: () => void;
    const toggleGate = new Promise<void>((r) => {
      resolveToggle = r;
    });

    sendMock.mockImplementation(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        const pub = toPublicSettings(DEFAULT_SETTINGS);
        return { ok: true, settings: { ...pub, api: { ...pub.api, hasApiKey: true } } };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        eventOrder.push('EVALUATE_TWEETS');
        const results: Record<string, TweetEvaluationResult> = {};
        for (const t of msg.tweets) {
          results[t.tweetId] = {
            tweetId: t.tweetId,
            authorHandle: t.author.handle,
            authorHandleLower: t.author.handleLower,
            authorDisplayName: t.author.displayName,
            tweetSnippet: t.text.slice(0, 100),
            context: t.context,
            action: 'keep',
            source: 'protected_relation',
            scores: [],
            evaluatedAt: Date.now(),
          };
        }
        return { ok: true, results, queuedIds: [] };
      }
      if (msg.type === 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE') {
        eventOrder.push('TOGGLE_START');
        await toggleGate;
        eventOrder.push('TOGGLE_RESOLVED');
        return { ok: true, settings: toPublicSettings(DEFAULT_SETTINGS), unprotected: msg.unprotect };
      }
      return { ok: true };
    });

    try {
      controller = new XPurifyContentController(document, window);
      controller.start();
      await new Promise((r) => setTimeout(r, 240));
      window.removeEventListener('message', onWinMsg);

      // 1. Promoted Ad collapsed locally with ONLY [展开] and NEVER sent to EVALUATE_TWEETS
      const adCell = document.getElementById('ad-home-cell')!;
      const adArticle = adCell.querySelector<HTMLElement>('article')!;
      expect(adArticle.classList.contains('xp-article-collapsed')).toBe(true);
      const adPill = adCell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
      expect(adPill.classList.contains('xp-pill-calm-ad')).toBe(true);
      expect(adPill.textContent).toContain('已折叠广告 · @ExampleSponsor');
      expect(adPill.title).toContain('推广广告');
      expect(adPill.querySelector('[data-xp-action="stage-block"]')).toBeNull();

      const evaluatedIds = sentMessages
        .filter((m): m is Extract<RuntimeMessage, { type: 'EVALUATE_TWEETS' }> => m.type === 'EVALUATE_TWEETS')
        .flatMap((m) => m.tweets.map((t) => t.tweetId));
      expect(evaluatedIds).not.toContain('2026111111111111111');

      // 2. Inject GraphQL metadata marking @NoisyFollow as viewerFollowing=true -> hover bar shows "开启净化"
      const followedGql: NormalizedTweet = {
        tweetId: '2026222222222222222',
        context: 'for_you',
        text: 'Promo post from followed account',
        author: {
          userId: '991',
          handle: 'NoisyFollow',
          handleLower: 'noisyfollow',
          displayName: 'Noisy Follow',
          isBlueVerified: true,
          viewerFollowing: true,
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
        source: 'graphql',
        capturedAt: Date.now(),
      };
      capturedPort!.postMessage({
        channel: XP_BRIDGE_CHANNEL,
        type: 'XP_GQL_TWEETS',
        operationName: 'HomeTimeline',
        context: 'for_you',
        tweets: [followedGql],
      });
      await new Promise((r) => setTimeout(r, 25));

      const followedCell = document.getElementById('followed-home-cell')!;
      const unprotectBtn = followedCell.querySelector<HTMLButtonElement>(
        '[data-xp-action="unprotect-following"]',
      );
      expect(unprotectBtn?.textContent).toBe('开启净化');

      const evalCountBeforeUnprotect = sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length;
      eventOrder.length = 0;
      unprotectBtn!.click();

      // While TOGGLE_FOLLOWING_PROTECTION_OVERRIDE is still pending, EVALUATE_TWEETS must NOT fire yet!
      await new Promise((r) => setTimeout(r, 200));
      expect(eventOrder).toEqual(['TOGGLE_START']);
      expect(sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length).toBe(
        evalCountBeforeUnprotect,
      );

      // Once background finishes persisting the override, re-evaluation fires cleanly!
      resolveToggle();
      await new Promise((r) => setTimeout(r, 240));

      expect(
        sentMessages.some(
          (m) =>
            m.type === 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE' &&
            m.handle === 'NoisyFollow' &&
            m.unprotect === true,
        ),
      ).toBe(true);
      expect(eventOrder).toEqual(['TOGGLE_START', 'TOGGLE_RESOLVED', 'EVALUATE_TWEETS']);
      expect(sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length).toBeGreaterThan(
        evalCountBeforeUnprotect,
      );
    } finally {
      window.removeEventListener('message', onWinMsg);
      (capturedPort as MessagePort | null)?.close();
      window.postMessage = originalPostMessage;
    }
  });

  it('attaches SSR <main> article focal parentTweet & Snowflake replyLatencySec to Page-1 TweetDetail replies', async () => {
    const focalMs = Date.parse('2026-12-14T10:00:00.000Z');
    const focalId = String((BigInt(focalMs) - 1288834974657n) << 22n);
    const replyMs = Date.parse('2026-12-14T10:00:45.000Z');
    const replyId = String((BigInt(replyMs) - 1288834974657n) << 22n);

    window.history.replaceState({}, '', `/eng_lead/status/${focalId}`);
    document.body.innerHTML = `
      <main>
        <article role="none">
          <div id="f-author"><a href="/eng_lead">Alex</a><span>@eng_lead</span></div>
          <h1>Learn more words so your prompts are precise.</h1>
        </article>
        <ul>
          <li>
            <div role="article">
              <a href="/ReplyUser/status/${replyId}"></a>
              <article role="none">
                <div id="r-author"><a href="/ReplyUser">Reply User</a><span>@ReplyUser</span></div>
                <div id="r-text">Great point about vocabulary!</div>
              </article>
            </div>
          </li>
        </ul>
      </main>
    `;

    controller = new XPurifyContentController(document, window);
    controller.start();
    await new Promise((r) => setTimeout(r, 240));

    const evalMsg = sentMessages.find(
      (m): m is Extract<RuntimeMessage, { type: 'EVALUATE_TWEETS' }> => m.type === 'EVALUATE_TWEETS',
    );
    expect(evalMsg).toBeDefined();
    const sentReply = evalMsg!.tweets.find((t) => t.tweetId === replyId)!;
    expect(sentReply.parentTweet?.tweetId).toBe(focalId);
    expect(sentReply.parentTweet?.text).toBe('Learn more words so your prompts are precise.');
    expect(sentReply.replyLatencySec).toBe(45);
  });

  it('rejects forged window.postMessage payloads once connected and flushes buffered GraphQL tweets when MAIN boots before ISOLATED', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
      </div>
      <div data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Early Author</span><span>@early_author</span></div>
          <a href="/early_author/status/999000111"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">DOM preview text</div>
        </article>
      </div>
    `;

    const originalFetch = window.fetch;
    const originalPostMessage = window.postMessage.bind(window);
    let teardownMain: (() => void) | null = null;

    window.postMessage = ((data: unknown, targetOrigin?: string, transfer?: Transferable[]) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      const ports = (transfer ?? []).filter((t): t is MessagePort => t instanceof MessagePort);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
            ports,
          }),
        );
      });
    }) as typeof window.postMessage;

    const sampleHome = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-999000111',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '999000111',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '701',
                                  core: { screen_name: 'early_author', name: 'Early Author' },
                                },
                              },
                            },
                            legacy: {
                              full_text: 'Buffered GraphQL full text before isolated booted',
                              created_at: 'Mon Dec 14 11:30:00 +0000 2026',
                              extended_entities: {
                                media: [
                                  {
                                    id_str: 'm_ok_1',
                                    type: 'photo',
                                    media_url_https: 'https://pbs.twimg.com/media/valid.jpg',
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    window.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify(sampleHome), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof window.fetch;

    let observedNonce: unknown = undefined;
    const passiveListener = (e: MessageEvent): void => {
      const d = e.data as Record<string, unknown> | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && 'nonce' in d) {
        observedNonce = d.nonce;
      }
    };
    window.addEventListener('message', passiveListener);

    try {
      // Boot MAIN hook BEFORE ISOLATED and trigger an early GraphQL fetch
      teardownMain = installMainHook(window);
      await window.fetch('https://api.x.com/graphql/hash1/HomeTimeline?variables={}');
      await new Promise((r) => setTimeout(r, 20));

      // Now boot ISOLATED; buffered GraphQL tweet must be flushed over MessageChannel
      controller = new XPurifyContentController(document, window);
      controller.start();
      await new Promise((r) => setTimeout(r, 240));

      expect(observedNonce).toBeUndefined();

      // Forged window.postMessage XP_X_HTTP_ALERT from a page script must be completely ignored
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            channel: XP_BRIDGE_CHANNEL,
            type: 'XP_X_HTTP_ALERT',
            status: 429,
            url: 'https://x.com/i/api/graphql/verify-test',
            reason: 'verify-marker-429',
          },
          source: window,
          origin: window.location.origin,
        }),
      );
      await new Promise((r) => setTimeout(r, 30));
      expect(sentMessages.some((m) => m.type === 'REPORT_X_HTTP_ALERT')).toBe(false);

      // Verify the legitimate buffered GraphQL tweet (with allowlisted pbs.twimg.com media) reached EVALUATE_TWEETS
      const evalTweets = sentMessages
        .filter((m): m is Extract<RuntimeMessage, { type: 'EVALUATE_TWEETS' }> => m.type === 'EVALUATE_TWEETS')
        .flatMap((m) => m.tweets);
      const merged = evalTweets.find((t) => t.tweetId === '999000111');
      expect(merged).toBeDefined();
      expect(merged?.text).toBe('Buffered GraphQL full text before isolated booted');
      expect(merged?.media[0]?.url).toBe('https://pbs.twimg.com/media/valid.jpg');
    } finally {
      window.removeEventListener('message', passiveListener);
      teardownMain?.();
      window.postMessage = originalPostMessage;
      window.fetch = originalFetch;
    }
  });

  it('rejects bridged XP_GQL_TWEETS with non-allowlisted media URLs or malformed fields before EVALUATE_TWEETS', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
      </div>
      <div data-testid="cellInnerDiv" id="cell-bad-media">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Target One</span><span>@target_one</span></div>
          <a href="/target_one/status/777001"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Original DOM text 1</div>
        </article>
      </div>
      <div data-testid="cellInnerDiv" id="cell-good-media">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Target Two</span><span>@target_two</span></div>
          <a href="/target_two/status/777002"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Original DOM text 2</div>
        </article>
      </div>
    `;

    const originalPostMessage = window.postMessage.bind(window);
    let capturedPort: MessagePort | null = null;
    window.postMessage = ((data: unknown, targetOrigin?: string, transfer?: Transferable[]) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      const ports = (transfer ?? []).filter((t): t is MessagePort => t instanceof MessagePort);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
            ports,
          }),
        );
      });
    }) as typeof window.postMessage;

    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO' && !capturedPort && e.ports?.[0]) {
        capturedPort = e.ports[0];
        capturedPort.postMessage({
          channel: XP_BRIDGE_CHANNEL,
          type: 'XP_BRIDGE_HELLO',
          ack: true,
        });
      }
    };
    window.addEventListener('message', onWinMsg);

    try {
      controller = new XPurifyContentController(document, window);
      controller.start();
      // Wait for handshake port capture before the 150ms evaluation flush
      await new Promise((r) => setTimeout(r, 30));
      expect(capturedPort).not.toBeNull();

      const baseAuthor = {
        userId: '100',
        handle: 'target_one',
        handleLower: 'target_one',
        displayName: 'Target One',
        isBlueVerified: false,
        viewerFollowing: false,
        viewerFollowedBy: false,
        viewerBlocking: false,
        viewerMuting: false,
      };

      // Send a batch containing spoofed/malformed tweets AND one valid allowlisted tweet
      capturedPort!.postMessage({
        channel: XP_BRIDGE_CHANNEL,
        type: 'XP_GQL_TWEETS',
        operationName: 'HomeTimeline',
        context: 'for_you',
        tweets: [
          // 1. Non-allowlisted media host (attacker URL)
          {
            tweetId: '777001',
            context: 'for_you',
            text: 'SPOOFED TEXT SHOULD BE REJECTED',
            author: baseAuthor,
            isReply: false,
            isRetweet: false,
            isQuote: false,
            media: [{ id: 'm1', kind: 'photo', url: 'https://attacker.invalid/ssrf.png' }],
            expandedUrls: [],
            hashtags: [],
            source: 'graphql',
            capturedAt: Date.now(),
          },
          // 2. HTTP (non-HTTPS) twimg URL
          {
            tweetId: '777001',
            context: 'for_you',
            text: 'SPOOFED HTTP MEDIA SHOULD BE REJECTED',
            author: baseAuthor,
            isReply: false,
            isRetweet: false,
            isQuote: false,
            media: [{ id: 'm2', kind: 'photo', url: 'http://pbs.twimg.com/media/insecure.jpg' }],
            expandedUrls: [],
            hashtags: [],
            source: 'graphql',
            capturedAt: Date.now(),
          },
          // 3. Non-numeric tweetId
          {
            tweetId: 'not-a-number',
            context: 'for_you',
            text: 'BAD ID',
            author: baseAuthor,
            isReply: false,
            isRetweet: false,
            isQuote: false,
            media: [],
            expandedUrls: [],
            hashtags: [],
            source: 'graphql',
            capturedAt: Date.now(),
          },
          // 4. Oversized text (> 30,000 chars)
          {
            tweetId: '777001',
            context: 'for_you',
            text: 'A'.repeat(30_005),
            author: baseAuthor,
            isReply: false,
            isRetweet: false,
            isQuote: false,
            media: [],
            expandedUrls: [],
            hashtags: [],
            source: 'graphql',
            capturedAt: Date.now(),
          },
          // 5. Valid tweet with allowlisted video.twimg.com & abs.twimg.com HTTPS media
          {
            tweetId: '777002',
            context: 'for_you',
            text: 'Valid GraphQL enriched text',
            author: {
              ...baseAuthor,
              handle: 'target_two',
              handleLower: 'target_two',
              displayName: 'Target Two',
              avatarUrl: 'https://abs.twimg.com/sticky/default_profile_images/default.png',
            },
            isReply: false,
            isRetweet: false,
            isQuote: false,
            media: [
              {
                id: 'm_vid',
                kind: 'video_poster',
                url: 'https://video.twimg.com/ext_tw_video_thumb/123/pu/img/thumb.jpg',
              },
            ],
            expandedUrls: [],
            hashtags: [],
            source: 'graphql',
            capturedAt: Date.now(),
          },
        ],
      });

      await new Promise((r) => setTimeout(r, 240));

      const evaluatedTweets = sentMessages
        .filter((m): m is Extract<RuntimeMessage, { type: 'EVALUATE_TWEETS' }> => m.type === 'EVALUATE_TWEETS')
        .flatMap((m) => m.tweets);

      const t1 = evaluatedTweets.find((t) => t.tweetId === '777001');
      expect(t1).toBeDefined();
      // Spoofed GraphQL entries for 777001 were rejected, so DOM fallback text remained untouched with no attacker media
      expect(t1?.text).toBe('Original DOM text 1');
      expect(t1?.media).toEqual([]);

      const t2 = evaluatedTweets.find((t) => t.tweetId === '777002');
      expect(t2).toBeDefined();
      expect(t2?.text).toBe('Valid GraphQL enriched text');
      expect(t2?.media[0]?.url).toBe(
        'https://video.twimg.com/ext_tw_video_thumb/123/pu/img/thumb.jpg',
      );
      expect(evaluatedTweets.some((t) => t.tweetId === 'not-a-number')).toBe(false);
    } finally {
      window.removeEventListener('message', onWinMsg);
      (capturedPort as MessagePort | null)?.close();
      window.postMessage = originalPostMessage;
    }
  });

  it('dispatches 16 home tweets in parallel waves and renders faster batches before slow batches finish', async () => {
    window.history.replaceState({}, '', '/home');
    const cellsHtml = Array.from({ length: 16 }, (_, i) => {
      const id = `7000${String(i + 1).padStart(2, '0')}`;
      return `
        <div data-testid="cellInnerDiv" id="cell-${id}">
          <article data-testid="tweet">
            <div data-testid="User-Name"><span>User ${i}</span><span>@user_${i}</span></div>
            <a href="/user_${i}/status/${id}"><time datetime="2026-12-14T11:00:00Z">1m</time></a>
            <div data-testid="tweetText">BREAKING hype post number ${i}</div>
          </article>
        </div>
      `;
    }).join('');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
      ${cellsHtml}
    `;

    let activeCalls = 0;
    let maxConcurrentCalls = 0;
    const pendingBatches: Array<{
      tweets: NormalizedTweet[];
      resolve: () => void;
    }> = [];

    const makeCollapseResponse = (tweets: NormalizedTweet[]) => {
      const results: Record<string, TweetEvaluationResult> = {};
      for (const t of tweets) {
        results[t.tweetId] = {
          tweetId: t.tweetId,
          authorHandle: t.author.handle,
          authorHandleLower: t.author.handleLower,
          authorDisplayName: t.author.displayName,
          tweetSnippet: t.text.slice(0, 100),
          context: t.context,
          action: 'collapse',
          source: 'gemini_decision',
          primaryReason: '博眼球 / 标题党',
          primaryDimensionId: 'clickbait_hype',
          primaryProbability: 0.91,
          scores: [],
          evaluatedAt: Date.now(),
        };
      }
      return { ok: true, results, queuedIds: [] };
    };

    const sendMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock.mockImplementation(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        const pub = toPublicSettings(DEFAULT_SETTINGS);
        return { ok: true, settings: { ...pub, api: { ...pub.api, apiTier: 'paid', hasApiKey: true } } };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        activeCalls++;
        if (activeCalls > maxConcurrentCalls) maxConcurrentCalls = activeCalls;

        await new Promise<void>((resolve) => {
          pendingBatches.push({ tweets: msg.tweets, resolve });
        });

        activeCalls--;
        return makeCollapseResponse(msg.tweets);
      }
      return { ok: true };
    });

    controller = new XPurifyContentController(document, window);
    controller.start();

    // Wait for debounce flush (150ms) so parallel EVALUATE_TWEETS calls are dispatched
    await new Promise((r) => setTimeout(r, 220));

    // Must dispatch multiple batches concurrently (fails immediately if serial awaits return)
    expect(pendingBatches.length).toBe(4);
    expect(maxConcurrentCalls).toBeGreaterThan(1);

    // Resolve batch #2 (fast) while batch #1 (slow) is still pending
    const slowBatch = pendingBatches[0]!;
    const fastBatch = pendingBatches[1]!;
    fastBatch.resolve();
    await new Promise((r) => setTimeout(r, 20));

    // Fast batch tweets MUST render collapsed immediately while slow batch is still in flight
    for (const t of fastBatch.tweets) {
      const cell = document.getElementById(`cell-${t.tweetId}`)!;
      const article = cell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
      expect(article.classList.contains('xp-article-collapsed')).toBe(true);
      expect(cell.querySelector('[data-xp-role="pill-bar"]')).not.toBeNull();
    }
    for (const t of slowBatch.tweets) {
      const cell = document.getElementById(`cell-${t.tweetId}`)!;
      const article = cell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
      expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    }

    // Resolve remaining batches and verify all 16 tweets collapse
    slowBatch.resolve();
    pendingBatches[2]!.resolve();
    pendingBatches[3]!.resolve();
    await new Promise((r) => setTimeout(r, 30));

    for (let i = 0; i < 16; i++) {
      const id = `7000${String(i + 1).padStart(2, '0')}`;
      const article = document.querySelector<HTMLElement>(`#cell-${id} article[data-testid="tweet"]`)!;
      expect(article.classList.contains('xp-article-collapsed')).toBe(true);
    }
  });

  it('deduplicates overlapping scrolls across pooled batches and clears inFlightIds after rejected IPC responses', async () => {
    window.history.replaceState({}, '', '/home');
    const makeCellHtml = (idx: number): string => {
      const id = `8000${String(idx).padStart(2, '0')}`;
      return `
        <div data-testid="cellInnerDiv" id="overlap-cell-${id}">
          <article data-testid="tweet">
            <div data-testid="User-Name"><span>Overlap ${idx}</span><span>@overlap_${idx}</span></div>
            <a href="/overlap_${idx}/status/${id}"><time datetime="2026-12-14T11:00:00Z">1m</time></a>
            <div data-testid="tweetText">Overlapping scroll tweet ${idx}</div>
          </article>
        </div>
      `;
    };

    const feedContainer = document.createElement('div');
    feedContainer.id = 'feed-list';
    feedContainer.innerHTML = Array.from({ length: 20 }, (_, i) => makeCellHtml(i + 1)).join('');

    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
    `;
    document.body.appendChild(feedContainer);

    const pendingCalls: Array<{
      tweets: NormalizedTweet[];
      resolve: () => void;
      reject: (err: Error) => void;
    }> = [];
    const sendCountsByTweetId = new Map<string, number>();
    let shouldHoldCalls = true;

    const sendMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock.mockImplementation(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        const pub = toPublicSettings(DEFAULT_SETTINGS);
        return { ok: true, settings: { ...pub, api: { ...pub.api, apiTier: 'paid', hasApiKey: true } } };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        for (const t of msg.tweets) {
          sendCountsByTweetId.set(t.tweetId, (sendCountsByTweetId.get(t.tweetId) ?? 0) + 1);
        }

        if (shouldHoldCalls) {
          await new Promise<void>((resolve, reject) => {
            pendingCalls.push({ tweets: msg.tweets, resolve, reject });
          });
        }

        const results: Record<string, TweetEvaluationResult> = {};
        for (const t of msg.tweets) {
          results[t.tweetId] = {
            tweetId: t.tweetId,
            authorHandle: t.author.handle,
            authorHandleLower: t.author.handleLower,
            authorDisplayName: t.author.displayName,
            tweetSnippet: t.text.slice(0, 100),
            context: t.context,
            action: 'collapse',
            source: 'gemini_decision',
            primaryReason: '博眼球 / 标题党',
            primaryDimensionId: 'clickbait_hype',
            primaryProbability: 0.92,
            scores: [],
            evaluatedAt: Date.now(),
          };
        }
        return { ok: true, results, queuedIds: [] };
      }
      return { ok: true };
    });

    controller = new XPurifyContentController(document, window);
    controller.start();

    // Wait for first flush: 20 tweets -> 5 batches of 4, bounded to 4 concurrent workers
    // (batches 1-4 in flight, batch 5 queued in worker pool with IDs already in inFlightIds)
    await new Promise((r) => setTimeout(r, 220));
    expect(pendingCalls.length).toBe(4);

    // Trigger an overlapping scroll while batches 1-4 are in flight and batch 5 is still queued:
    // append 2 new tweets AND push a settings refresh that re-scans all mounted cells.
    feedContainer.insertAdjacentHTML('beforeend', makeCellHtml(21) + makeCellHtml(22));
    const pubSettings = {
      ...toPublicSettings(DEFAULT_SETTINGS),
      api: { ...toPublicSettings(DEFAULT_SETTINGS).api, apiTier: 'paid' as const, hasApiKey: true },
    };
    for (const listener of runtimeListeners) {
      listener(
        { type: 'SETTINGS_UPDATED_PUSH', settings: pubSettings },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }

    await new Promise((r) => setTimeout(r, 220));

    // Only the 2 new tweets should have been dispatched in the overlapping flush —
    // NONE of the 20 original tweets (including pooled batch 5) may be duplicated!
    for (let i = 1; i <= 20; i++) {
      const id = `8000${String(i).padStart(2, '0')}`;
      expect(sendCountsByTweetId.get(id) ?? 0).toBeLessThanOrEqual(1);
    }
    expect(sendCountsByTweetId.get('800021')).toBe(1);
    expect(sendCountsByTweetId.get('800022')).toBe(1);

    // Reject batch #1 IPC call and resolve the rest
    const rejectedBatch = pendingCalls[0]!;
    const rejectedIds = rejectedBatch.tweets.map((t) => t.tweetId);
    shouldHoldCalls = false;
    rejectedBatch.reject(new Error('Simulated IPC failure'));
    for (let i = 1; i < pendingCalls.length; i++) {
      pendingCalls[i]!.resolve();
    }

    await new Promise((r) => setTimeout(r, 50));

    // Wait for batch 5 (which was pulled from the pool after batch 1 settled) to finish
    for (let i = 1; i <= 20; i++) {
      const id = `8000${String(i).padStart(2, '0')}`;
      expect(sendCountsByTweetId.get(id)).toBe(1);
    }

    // Rejected batch's tweets must NOT be collapsed yet, and their inFlightIds MUST have been cleared
    for (const id of rejectedIds) {
      const article = document.querySelector<HTMLElement>(`#overlap-cell-${id} article[data-testid="tweet"]`)!;
      expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    }

    // Trigger another scan -> rejected tweets MUST be retried (proving inFlightIds cleared in finally)
    for (const listener of runtimeListeners) {
      listener(
        { type: 'SETTINGS_UPDATED_PUSH', settings: pubSettings },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }

    await new Promise((r) => setTimeout(r, 240));

    for (const id of rejectedIds) {
      expect(sendCountsByTweetId.get(id)).toBe(2);
      const article = document.querySelector<HTMLElement>(`#overlap-cell-${id} article[data-testid="tweet"]`)!;
      expect(article.classList.contains('xp-article-collapsed')).toBe(true);
    }
  });
});
