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

  it('preserves concurrent unrelated settings updates when rolling back a failed following-override mutation', async () => {
    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
      <div id="flagged-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Spammer</span><span>@spammer</span></div>
          <a href="/spammer/status/400101"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">BREAKING! Unbelievable trick!</div>
        </article>
      </div>
      <div id="followed-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Noisy Follow</span><span>@noisyfollow</span></div>
          <a href="/noisyfollow/status/400102"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Buy my AI course now!</div>
        </article>
      </div>
      <div id="other-followed-cell" data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Other Follow</span><span>@otherfollow</span></div>
          <a href="/otherfollow/status/400103"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">Another followed post.</div>
        </article>
      </div>
    `;

    let resolveToggle!: (resp: { ok: false; error: string }) => void;
    const mockSend = vi.fn(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'GET_PUBLIC_SETTINGS') {
        return { ok: true, settings: toPublicSettings(DEFAULT_SETTINGS) };
      }
      if (msg.type === 'EVALUATE_TWEETS') {
        const results: Record<string, TweetEvaluationResult> = {};
        for (const t of msg.tweets) {
          results[t.tweetId] =
            t.tweetId === '400101'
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
      if (msg.type === 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE') {
        return new Promise<{ ok: false; error: string }>((resolve) => {
          resolveToggle = resolve;
        });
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

    const makeFollowedGql = (tweetId: string, handle: string, text: string): NormalizedTweet => ({
      tweetId,
      context: 'for_you',
      text,
      author: {
        userId: `uid_${handle.toLowerCase()}`,
        handle,
        handleLower: handle.toLowerCase(),
        displayName: handle,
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
    });

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: XP_BRIDGE_CHANNEL,
          nonce: capturedNonce,
          type: 'XP_GQL_TWEETS',
          operationName: 'HomeTimeline',
          context: 'for_you',
          tweets: [
            makeFollowedGql('400102', 'NoisyFollow', 'Buy my AI course now!'),
            makeFollowedGql('400103', 'OtherFollow', 'Another followed post.'),
          ],
        },
        source: window,
        origin: window.location.origin,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));

    const flaggedCell = document.getElementById('flagged-cell')!;
    const flaggedArticle = flaggedCell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
    const followedCell = document.getElementById('followed-cell')!;
    const otherFollowedCell = document.getElementById('other-followed-cell')!;

    expect(flaggedArticle.classList.contains('xp-article-collapsed')).toBe(true);
    expect(otherFollowedCell.querySelector('[data-xp-action="unprotect-following"]')).not.toBeNull();

    // Start in-flight following-override mutation on @noisyfollow
    followedCell.querySelector<HTMLButtonElement>('[data-xp-action="unprotect-following"]')!.click();

    // Deliver an unrelated concurrent SETTINGS_UPDATED_PUSH while the override is in flight:
    // switches displayMode to blur_tag, adds @otherfollow to unprotectedFollowingHandles,
    // and adds @concurrent_friend to whitelistHandles.
    const concurrentSettings = toPublicSettings({
      ...DEFAULT_SETTINGS,
      filter: {
        ...DEFAULT_SETTINGS.filter,
        displayMode: 'blur_tag',
        unprotectedFollowingHandles: ['otherfollow', 'noisyfollow'],
        whitelistHandles: ['concurrent_friend'],
      },
    });
    for (const listener of runtimeListeners) {
      listener(
        { type: 'SETTINGS_UPDATED_PUSH', settings: concurrentSettings },
        {} as chrome.runtime.MessageSender,
        () => {},
      );
    }

    expect(flaggedArticle.classList.contains('xp-article-blurred')).toBe(true);
    expect(otherFollowedCell.querySelector('[data-xp-action="unprotect-following"]')).toBeNull();

    // Now fail @noisyfollow's override -> rollback must ONLY restore @noisyfollow's membership
    resolveToggle({ ok: false, error: 'override persist failed' });
    await new Promise((r) => setTimeout(r, 40));

    // Target @noisyfollow is rolled back (开启净化 restored + inline error visible)
    const restoredUnprotectBtn = followedCell.querySelector<HTMLButtonElement>(
      '[data-xp-action="unprotect-following"]',
    );
    expect(restoredUnprotectBtn).not.toBeNull();
    expect(restoredUnprotectBtn?.disabled).toBe(false);
    expect(followedCell.querySelector('[data-xp-role="action-error"]')?.textContent).toContain(
      'override persist failed',
    );

    // Concurrent unrelated settings updates MUST still be preserved (NOT overwritten by stale snapshot)
    expect(flaggedArticle.classList.contains('xp-article-blurred')).toBe(true);
    expect(otherFollowedCell.querySelector('[data-xp-action="unprotect-following"]')).toBeNull();

    // Trigger an unrelated re-render of flagged-cell via expand/collapse to verify internal
    // controller.settings still has displayMode='blur_tag' and @otherfollow unprotected.
    const expandBtn = flaggedCell.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]');
    expect(expandBtn).not.toBeNull();
    expandBtn!.click();
    expect(flaggedArticle.classList.contains('xp-article-blurred')).toBe(false);
    flaggedCell.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]')!.click();
    expect(flaggedArticle.classList.contains('xp-article-blurred')).toBe(true);
    expect(flaggedArticle.classList.contains('xp-article-collapsed')).toBe(false);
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

  it('pauses filtering during active snoozeUntil and resumes automatically when snooze clears', async () => {
    const pub = toPublicSettings(DEFAULT_SETTINGS);
    const now = Date.now();
    expect(isContextScannable('for_you', { ...pub, snoozeUntil: now + 60_000 }, now)).toBe(false);
    expect(isContextScannable('for_you', { ...pub, snoozeUntil: now - 1_000 }, now)).toBe(true);

    window.history.replaceState({}, '', '/home');
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
      </div>
      <div data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>Hype Guy</span><span>@hypeguy</span></div>
          <a href="/hypeguy/status/999001"><time datetime="2026-12-14T11:00:00Z">1h</time></a>
          <div data-testid="tweetText">BREAKING! 99% of devs don't know this!</div>
        </article>
      </div>
    `;

    controller = new XPurifyContentController(document, window);
    controller.start();
    await new Promise((r) => setTimeout(r, 240));

    const cell = document.querySelector<HTMLElement>('div[data-testid="cellInnerDiv"]')!;
    const article = cell.querySelector<HTMLElement>('article[data-testid="tweet"]')!;
    expect(article.classList.contains('xp-article-collapsed')).toBe(true);

    // Push snoozed settings -> immediately uncollapses and clears XPurify UI
    const snoozedSettings = { ...pub, snoozeUntil: Date.now() + 15 * 60_000 };
    for (const listener of runtimeListeners) {
      listener(
        { type: 'SETTINGS_UPDATED_PUSH', settings: snoozedSettings },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }
    expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    expect(cell.querySelector('[data-xp-ui="true"]')).toBeNull();

    // Push resumed settings (snoozeUntil cleared) -> immediately re-applies filtering UI
    for (const listener of runtimeListeners) {
      listener(
        { type: 'SETTINGS_UPDATED_PUSH', settings: pub },
        {} as chrome.runtime.MessageSender,
        vi.fn(),
      );
    }
    expect(article.classList.contains('xp-article-collapsed')).toBe(true);
    expect(cell.querySelector('[data-xp-role="pill-bar"]')).not.toBeNull();
  });
});
