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

    // Capture the nonce sent in XP_BRIDGE_HELLO
    let capturedNonce = '';
    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string; nonce?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO' && d.nonce) {
        capturedNonce = d.nonce;
      }
    };
    window.addEventListener('message', onWinMsg);

    controller = new XPurifyContentController(document, window);
    controller.start();

    // Wait for debounce flush (150ms) + async mock message round-trip
    await new Promise((r) => setTimeout(r, 240));
    window.removeEventListener('message', onWinMsg);

    expect(capturedNonce).not.toBe('');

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

    // Simulate MAIN-world HTTP 429 alert -> forwarded to background as REPORT_X_HTTP_ALERT
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: XP_BRIDGE_CHANNEL,
          nonce: capturedNonce,
          type: 'XP_X_HTTP_ALERT',
          status: 429,
          url: 'https://x.com/i/api/1.1/blocks/create.json',
          reason: 'X API 返回 429',
        },
        source: window,
        origin: window.location.origin,
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(sentMessages.some((m) => m.type === 'REPORT_X_HTTP_ALERT' && m.status === 429)).toBe(true);

    // Simulate MAIN-world GraphQL tweet ingestion with matching nonce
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
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: XP_BRIDGE_CHANNEL,
          nonce: capturedNonce,
          type: 'XP_GQL_TWEETS',
          operationName: 'HomeTimeline',
          context: 'for_you',
          tweets: [gqlTweet],
        },
        source: window,
        origin: window.location.origin,
      }),
    );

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
  });

  it('retries XP_BRIDGE_HELLO until main-hook replies with ack:true (no self-echo race)', async () => {
    window.history.replaceState({}, '', '/home');

    const originalFetch = window.fetch;
    const originalPostMessage = window.postMessage.bind(window);
    let teardownMain: (() => void) | null = null;

    // Shim jsdom's window.postMessage to match real Chrome's MessageEvent (source=window, origin=location.origin),
    // which faithfully reproduces the same-window self-echo that caused the original handshake race.
    window.postMessage = ((data: unknown, targetOrigin?: string) => {
      if (targetOrigin && targetOrigin !== '*' && targetOrigin !== window.location.origin) return;
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
          }),
        );
      });
    }) as typeof window.postMessage;

    const ackEvents: Array<{ ack?: boolean; nonce?: string }> = [];
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string; ack?: boolean; nonce?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO') {
        ackEvents.push({ ack: d.ack, nonce: d.nonce });
      }
    };
    window.addEventListener('message', onMsg);

    try {
      // Boot ISOLATED *before* MAIN hook exists (worst-case document_start ordering)
      controller = new XPurifyContentController(document, window);
      controller.start();

      // After initial hello (0ms), wait 30ms: ISOLATED received its own ack:false echo,
      // MUST ignore it and keep retry timers armed.
      await new Promise((r) => setTimeout(r, 30));
      expect(ackEvents.some((e) => e.ack === false)).toBe(true);
      expect(ackEvents.some((e) => e.ack === true)).toBe(false);

      // Now install MAIN hook; the 80ms retry from ISOLATED MUST establish handshake and receive ack: true
      teardownMain = installMainHook(window);
      await new Promise((r) => setTimeout(r, 110));

      expect(ackEvents.filter((e) => e.ack === false).length).toBeGreaterThanOrEqual(2);
      expect(ackEvents.some((e) => e.ack === true)).toBe(true);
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

    let capturedNonce = '';
    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string; nonce?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO' && d.nonce) {
        capturedNonce = d.nonce;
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
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: XP_BRIDGE_CHANNEL,
          nonce: capturedNonce,
          type: 'XP_GQL_TWEETS',
          operationName: 'HomeTimeline',
          context: 'for_you',
          tweets: [followedGql],
        },
        source: window,
        origin: window.location.origin,
      }),
    );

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

  it('rolls back local state, re-enables buttons, and shows inline error notices when in-feed mutations fail', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
      <div id="flagged-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Spammer</span><span>@spammer</span></div>
          <a href="/spammer/status/400001"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">BREAKING! Secret trick!</div>
        </article>
      </div>
      <div id="kept-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Normal Dev</span><span>@normaldev</span></div>
          <a href="/normaldev/status/400002"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Writing clean TypeScript code.</div>
        </article>
      </div>
      <div id="followed-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Noisy Follow</span><span>@noisyfollow</span></div>
          <a href="/noisyfollow/status/400003"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Buy my AI course now!</div>
        </article>
      </div>
    `;

    const mockSend = vi.fn(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        return { ok: true, settings: toPublicSettings(DEFAULT_SETTINGS) };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        const results: Record<string, TweetEvaluationResult> = {};
        for (const t of msg.tweets) {
          results[t.tweetId] =
            t.tweetId === '400001'
              ? {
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
                }
              : {
                  tweetId: t.tweetId,
                  authorHandle: t.author.handle,
                  authorHandleLower: t.author.handleLower,
                  authorDisplayName: t.author.displayName,
                  tweetSnippet: t.text.slice(0, 100),
                  context: t.context,
                  action: 'keep',
                  source: 'gemini_decision',
                  scores: [],
                  evaluatedAt: Date.now(),
                };
        }
        return { ok: true, results, queuedIds: [] };
      }
      if (
        msg.type === 'TRUST_AUTHOR' ||
        msg.type === 'STAGE_AUTHOR' ||
        msg.type === 'LOCAL_MUTE_AUTHOR' ||
        msg.type === 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE'
      ) {
        return { ok: false, error: 'storage error' };
      }
      return { ok: true };
    });

    (globalThis as unknown as { chrome: { runtime: { sendMessage: typeof mockSend } } }).chrome.runtime.sendMessage =
      mockSend;

    let capturedNonce = '';
    const onWinMsg = (e: MessageEvent): void => {
      const d = e.data as { channel?: string; type?: string; nonce?: string } | null;
      if (d?.channel === XP_BRIDGE_CHANNEL && d.type === 'XP_BRIDGE_HELLO' && d.nonce) {
        capturedNonce = d.nonce;
      }
    };
    window.addEventListener('message', onWinMsg);

    controller = new XPurifyContentController(document, window);
    controller.start();
    await new Promise((r) => setTimeout(r, 240));
    window.removeEventListener('message', onWinMsg);

    // Ingest GraphQL metadata for @noisyfollow so viewerFollowing=true renders 开启净化
    const followedGql: NormalizedTweet = {
      tweetId: '400003',
      context: 'for_you',
      text: 'Buy my AI course now!',
      author: {
        userId: '777',
        handle: 'NoisyFollow',
        handleLower: 'noisyfollow',
        displayName: 'Noisy Follow',
        isBlueVerified: false,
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
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: XP_BRIDGE_CHANNEL,
          nonce: capturedNonce,
          type: 'XP_GQL_TWEETS',
          operationName: 'HomeTimeline',
          context: 'for_you',
          tweets: [followedGql],
        },
        source: window,
        origin: window.location.origin,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));

    // 1) Failed TRUST_AUTHOR on flagged tweet -> rolls back to collapsed, re-enables 信任, shows inline error
    const flaggedCell = document.getElementById('flagged-cell')!;
    const flaggedArticle = flaggedCell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
    expect(flaggedArticle.classList.contains('xp-article-collapsed')).toBe(true);
    flaggedCell.querySelector<HTMLButtonElement>('[data-xp-action="trust"]')!.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(flaggedArticle.classList.contains('xp-article-collapsed')).toBe(true);
    const restoredTrustBtn = flaggedCell.querySelector<HTMLButtonElement>('[data-xp-action="trust"]')!;
    expect(restoredTrustBtn.disabled).toBe(false);
    expect(restoredTrustBtn.textContent).toBe('信任');
    expect(flaggedCell.querySelector('[data-xp-role="action-error"]')?.textContent).toContain(
      'storage error',
    );

    // 2) Failed STAGE_AUTHOR on flagged tweet -> rolls back staged state, restores 拉黑 button, shows inline error
    flaggedCell.querySelector<HTMLButtonElement>('[data-xp-action="stage-block"]')!.click();
    await new Promise((r) => setTimeout(r, 30));

    const restoredStageBtn = flaggedCell.querySelector<HTMLButtonElement>(
      '[data-xp-action="stage-block"]',
    )!;
    expect(restoredStageBtn.disabled).toBe(false);
    expect(restoredStageBtn.textContent).toBe('拉黑');
    expect(restoredStageBtn.classList.contains('xp-btn-staged')).toBe(false);
    expect(flaggedCell.querySelector('[data-xp-role="action-error"]')?.textContent).toContain(
      'storage error',
    );

    // 3) Failed LOCAL_MUTE_AUTHOR on kept tweet -> rolls back to kept, re-enables 屏蔽作者, shows inline error
    const keptCell = document.getElementById('kept-cell')!;
    const keptArticle = keptCell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
    expect(keptArticle.classList.contains('xp-article-collapsed')).toBe(false);
    keptCell.querySelector<HTMLButtonElement>('[data-xp-action="local-mute"]')!.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(keptArticle.classList.contains('xp-article-collapsed')).toBe(false);
    const restoredMuteBtn = keptCell.querySelector<HTMLButtonElement>('[data-xp-action="local-mute"]')!;
    expect(restoredMuteBtn.disabled).toBe(false);
    expect(restoredMuteBtn.textContent).toBe('屏蔽作者');
    expect(keptCell.querySelector('[data-xp-role="action-error"]')?.textContent).toContain(
      'storage error',
    );

    // 4) Failed TOGGLE_FOLLOWING_PROTECTION_OVERRIDE -> rolls back settings, re-enables 开启净化, shows inline error
    const followedCell = document.getElementById('followed-cell')!;
    const evalCountBefore = sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length;
    followedCell.querySelector<HTMLButtonElement>('[data-xp-action="unprotect-following"]')!.click();
    await new Promise((r) => setTimeout(r, 200));

    const restoredUnprotectBtn = followedCell.querySelector<HTMLButtonElement>(
      '[data-xp-action="unprotect-following"]',
    )!;
    expect(restoredUnprotectBtn).not.toBeNull();
    expect(restoredUnprotectBtn.disabled).toBe(false);
    expect(restoredUnprotectBtn.textContent).toBe('开启净化');
    expect(followedCell.querySelector('[data-xp-role="action-error"]')?.textContent).toContain(
      'storage error',
    );
    expect(sentMessages.filter((m) => m.type === 'EVALUATE_TWEETS').length).toBe(evalCountBefore);
  });
});
