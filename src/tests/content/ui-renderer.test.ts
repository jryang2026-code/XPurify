import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TweetDomTracker,
  detectPromotedAdInDom,
  detectRepliedByOpInDom,
  detectTimelineContext,
  discoverTweetCells,
  extractSsrFocalTweetContext,
  extractTweetFromDom,
  extractTweetIdFromArticle,
  getFocalStatusInfo,
} from '@content/dom-extractor';
import {
  clearAllUi,
  clearCellUi,
  renderTweetCell,
  type FactCheckCardState,
  type TweetUiCallbacks,
} from '@content/ui-renderer';
import type { FactCheckResult, NormalizedTweet, TweetEvaluationResult } from '@shared/types';

function makeSampleTweet(overrides?: Partial<NormalizedTweet>): NormalizedTweet {
  return {
    tweetId: '1234567890',
    context: 'for_you',
    text: 'BREAKING: Run 10T parameter frontier model at 120FPS in a browser tab! Bookmark this!',
    author: {
      userId: '501',
      handle: 'FakeTechHype',
      handleLower: 'faketechhype',
      displayName: 'Fake Tech Hype',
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
    ...overrides,
  };
}

function makeFlaggedEvaluation(overrides?: Partial<TweetEvaluationResult>): TweetEvaluationResult {
  return {
    tweetId: '1234567890',
    authorHandle: 'FakeTechHype',
    authorHandleLower: 'faketechhype',
    authorDisplayName: 'Fake Tech Hype',
    tweetSnippet: 'BREAKING: Run 10T parameter frontier model...',
    context: 'for_you',
    action: 'collapse',
    source: 'gemini_decision',
    primaryReason: '反智/违背常识',
    primaryDimensionId: 'implausible_tech',
    primaryProbability: 0.91,
    scores: [],
    evaluatedAt: Date.now(),
    ...overrides,
  };
}

function createTweetCellDom(tweetId = '1234567890', handle = 'FakeTechHype'): {
  cell: HTMLElement;
  article: HTMLElement;
} {
  const cell = document.createElement('div');
  cell.setAttribute('data-testid', 'cellInnerDiv');
  cell.style.position = 'absolute';
  cell.style.transform = 'translateY(420px)';

  const article = document.createElement('article');
  article.setAttribute('data-testid', 'tweet');
  article.innerHTML = `
    <div data-testid="User-Name">
      <span>Fake Tech Hype</span>
      <svg data-testid="icon-verified"></svg>
      <span>@${handle}</span>
    </div>
    <a href="/${handle}/status/${tweetId}"><time datetime="2026-12-14T10:00:00.000Z">1h</time></a>
    <div data-testid="tweetText">BREAKING: Run 10T parameter model at 120fps!</div>
  `;

  cell.appendChild(article);
  document.body.appendChild(cell);
  return { cell, article };
}

function makeCallbacks(): TweetUiCallbacks {
  return {
    onToggleExpand: vi.fn(),
    onTrustAuthor: vi.fn(),
    onLocalMuteAuthor: vi.fn(),
    onStageAuthor: vi.fn(),
    onFactCheck: vi.fn(),
    onDismissFactCheck: vi.fn(),
    onToggleFollowingOverride: vi.fn(),
  };
}

describe('ui-renderer & virtualizer safety', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('content.css NEVER applies display:none to cellInnerDiv, div[role="article"], or li and uses zero-overlap hover bar & normal-flow Builder chip', () => {
    const cssPath = resolve(process.cwd(), 'src/content/content.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).not.toMatch(/cellInnerDiv[^{]*\{[^}]*display\s*:\s*none/i);
    expect(css).not.toMatch(/role\s*=\s*["']article["'][^{]*\{[^}]*display\s*:\s*none/i);
    // v0.2 zero-overlap layout invariants (clears header, Grok/···, Views counter, AND video controls)
    expect(css).toMatch(/\.xp-hover-bar\s*\{[^}]*top:\s*34px;[^}]*right:\s*12px;[^}]*bottom:\s*auto;/s);
    expect(css).toMatch(/\.xp-builder-badge\s*\{[^}]*position:\s*relative;[^}]*width:\s*fit-content;[^}]*margin:\s*-2px 12px 8px 64px;/s);
    // v0.4 Calm Focus low-salience pill CSS invariants (hover-revealed actions, muted grayscale)
    expect(css).toMatch(/\.xp-pill-bar\.xp-pill-calm\s*\{[^}]*opacity:\s*0\.62;/s);
    expect(css).toMatch(/\.xp-pill-bar\.xp-pill-calm \.xp-pill-actions\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s);
    expect(css).toMatch(/\.xp-pill-bar\.xp-pill-calm:hover \.xp-pill-actions/s);
  });

  it('uses ZERO .innerHTML across all src/content/*.ts files and renders safely under strict Trusted Types', () => {
    const contentFiles = [
      'src/content/ui-renderer.ts',
      'src/content/dom-extractor.ts',
      'src/content/dom-blocker.ts',
      'src/content/isolated.ts',
      'src/content/main-hook.ts',
      'src/content/graphql-parser.ts',
    ];
    for (const rel of contentFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src).not.toMatch(/\.innerHTML\s*=/);
    }

    const { cell, article } = createTweetCellDom('555444', 'HypeTester');
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet({ tweetId: '555444' });
    const evaluation = makeFlaggedEvaluation({ tweetId: '555444' });

    // Simulate Chrome's strict `require-trusted-types-for 'script'` throwing on any innerHTML write
    const origDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      get: origDesc.get,
      set() {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      },
    });

    try {
      // Collapsed slim_pill (uses Shield SVG + Search SVG) + Fact-Check Card
      renderTweetCell({
        cell,
        article,
        tweet,
        evaluation,
        displayMode: 'slim_pill',
        expanded: false,
        factCheckState: {
          status: 'loaded',
          result: {
            tweetId: '555444',
            verdict: 'exaggerated_false',
            verdictLabelZh: '夸大 / 失实',
            summaryZh: '缺乏基准数据佐证。',
            citations: [{ title: 'Benchmark', url: 'https://example.com/bench' }],
            searchEntryPointHtml: '<a href="https://www.google.com/search?q=bench">bench</a>',
            modelUsed: 'gemini-helium',
            checkedAt: Date.now(),
          },
        },
        callbacks,
      });
      expect(cell.querySelector('[data-xp-role="pill-bar"] svg')).not.toBeNull();
      expect(cell.querySelector('[data-xp-role="fact-check-card"]')).not.toBeNull();

      // Kept tweet hover bar (uses Search SVG + Builder badge)
      renderTweetCell({
        cell,
        article,
        tweet,
        evaluation: { ...evaluation, action: 'keep', protectedByBuilder: true, builderProbability: 0.9 },
        displayMode: 'slim_pill',
        expanded: false,
        callbacks,
      });
      expect(cell.querySelector('[data-xp-role="hover-bar"] svg')).not.toBeNull();
    } finally {
      Object.defineProperty(Element.prototype, 'innerHTML', origDesc);
    }
  });

  it('renders slim_pill mode collapsing inner article without ever setting display:none on cellInnerDiv', () => {
    const { cell, article } = createTweetCellDom();
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet();
    const evaluation = makeFlaggedEvaluation();

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: false,
      callbacks,
    });

    // Virtualizer invariants: cellInnerDiv stays visible and transform/position untouched
    expect(cell.style.display).not.toBe('none');
    expect(cell.style.transform).toBe('translateY(420px)');
    expect(article.classList.contains('xp-article-collapsed')).toBe(true);

    const pill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]');
    expect(pill).not.toBeNull();
    // Default v0.4 Calm Focus mode: muted grayscale text without bright badge or inline percentage,
    // while preserving full reason + probability in the hover tooltip.
    expect(pill?.classList.contains('xp-pill-calm')).toBe(true);
    expect(pill?.textContent).toContain('已折叠 · 反智吹牛');
    expect(pill?.textContent).not.toContain('91%');
    expect(pill?.title).toContain('反智/违背常识 91%');
    expect(pill?.textContent).toContain('@FakeTechHype');
    expect(pill?.querySelector('.xp-tone-rose')).toBeNull();

    // Click [展开] -> invokes callback with expanded=true
    const expandBtn = pill?.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]');
    expect(expandBtn?.textContent).toBe('展开');
    expandBtn?.click();
    expect(callbacks.onToggleExpand).toHaveBeenCalledWith('1234567890', true);

    // Re-render expanded=true -> article is revealed, calm class removed, full vivid reason + % shown
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: true,
      callbacks,
    });
    expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    const expandedPill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]');
    expect(expandedPill?.classList.contains('xp-pill-calm')).toBe(false);
    expect(expandedPill?.textContent).toContain('反智/违背常识 91%');
    expect(expandedPill?.querySelector('.xp-tone-rose')).not.toBeNull();
    const collapseBtn = cell.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]');
    expect(collapseBtn?.textContent).toBe('收起');

    // Re-render calmPillStyle=false (Vivid mode) -> shows full colored badge + % at rest
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: false,
      calmPillStyle: false,
      callbacks,
    });
    const vividPill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]');
    expect(vividPill?.classList.contains('xp-pill-calm')).toBe(false);
    expect(vividPill?.textContent).toContain('反智/违背常识 91%');
    expect(vividPill?.querySelector('.xp-tone-rose')).not.toBeNull();

    // Click [信任], [拉黑], [核查]
    cell.querySelector<HTMLButtonElement>('[data-xp-action="trust"]')?.click();
    cell.querySelector<HTMLButtonElement>('[data-xp-action="stage-block"]')?.click();
    cell.querySelector<HTMLButtonElement>('[data-xp-action="fact-check"]')?.click();
    expect(callbacks.onTrustAuthor).toHaveBeenCalledWith(tweet);
    expect(callbacks.onStageAuthor).toHaveBeenCalledWith(tweet, evaluation);
    expect(callbacks.onFactCheck).toHaveBeenCalledWith(tweet, false);
  });

  it('renders blur_tag and full_hide modes without display:none on cellInnerDiv', () => {
    const { cell, article } = createTweetCellDom();
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet();
    const evaluation = makeFlaggedEvaluation();

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'blur_tag',
      expanded: false,
      callbacks,
    });
    expect(cell.style.display).not.toBe('none');
    expect(article.classList.contains('xp-article-blurred')).toBe(true);
    expect(cell.querySelector('[data-xp-role="pill-bar"]')).not.toBeNull();

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'full_hide',
      expanded: false,
      callbacks,
    });
    expect(cell.style.display).not.toBe('none');
    expect(article.classList.contains('xp-article-full-hide')).toBe(true);
    expect(cell.querySelector('[data-xp-role="full-hide-line"]')).not.toBeNull();
    expect(cell.querySelector('[data-xp-role="pill-bar"]')).toBeNull();

    clearCellUi(cell);
    expect(article.classList.contains('xp-article-full-hide')).toBe(false);
    expect(cell.querySelector('[data-xp-ui="true"]')).toBeNull();
  });

  it('renders Builder badge on protected kept tweets and safe Fact-Check citations', () => {
    const { cell, article } = createTweetCellDom('999111', 'MakerDev');
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet({
      tweetId: '999111',
      author: {
        userId: '100',
        handle: 'MakerDev',
        handleLower: 'makerdev',
        displayName: 'Maker Dev',
        isBlueVerified: true,
        viewerFollowing: false,
        viewerFollowedBy: false,
        viewerBlocking: false,
        viewerMuting: false,
      },
    });
    const keptEval = makeFlaggedEvaluation({
      tweetId: '999111',
      action: 'keep',
      protectedByBuilder: true,
      builderProbability: 0.94,
    });

    const fcResult: FactCheckResult = {
      tweetId: '999111',
      verdict: 'rehashed_old',
      verdictLabelZh: '旧闻翻炒',
      summaryZh: '该项目实际于 2025 年 6 月已开源，并非今日新发布。',
      timelineNoteZh: 'GitHub 首次发布于 2025-06-18',
      citations: [
        { title: 'GitHub Release v1.0', url: 'https://github.com/example/repo/releases/tag/v1.0' },
        { title: 'XSS Payload', url: 'javascript:alert(1)' },
      ],
      searchQueries: ['example repo release date'],
      modelUsed: 'gemini-helium',
      checkedAt: Date.now(),
    };
    const fcState: FactCheckCardState = { status: 'loaded', result: fcResult };

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation: keptEval,
      displayMode: 'slim_pill',
      expanded: false,
      factCheckState: fcState,
      callbacks,
    });

    const builderBadge = cell.querySelector('[data-xp-role="builder-badge"]');
    expect(builderBadge?.textContent).toContain('Builder 94%');

    // v0.2 Zero Header Overlap: builderBadge is a separate bottom-right footer chip sibling of hover-bar
    const hoverBar = cell.querySelector('[data-xp-role="hover-bar"]')!;
    expect(hoverBar.contains(builderBadge)).toBe(false);
    expect(cell.contains(builderBadge)).toBe(true);

    const card = cell.querySelector('[data-xp-role="fact-check-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('旧闻翻炒');
    expect(card?.textContent).toContain('2025-06-18');

    const links = Array.from(card!.querySelectorAll<HTMLAnchorElement>('.xp-fc-citation-link'));
    // Unsafe javascript: citation must be stripped!
    expect(links).toHaveLength(1);
    expect(links[0]?.href).toBe('https://github.com/example/repo/releases/tag/v1.0');
    expect(links[0]?.target).toBe('_blank');
    expect(links[0]?.rel).toContain('noopener');

    // Grounding search chip rendered safely
    const chips = card!.querySelectorAll<HTMLAnchorElement>('.xp-fc-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.href).toContain('https://www.google.com/search?q=');

    // Verify 1-click "开启净化" replaces "信任" on auto-protected followed accounts
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation: keptEval,
      displayMode: 'slim_pill',
      expanded: false,
      isAutoProtectedFollowing: true,
      callbacks,
    });
    const unprotectBtn = cell.querySelector<HTMLButtonElement>('[data-xp-action="unprotect-following"]');
    expect(unprotectBtn?.textContent).toBe('开启净化');
    expect(cell.querySelector('[data-xp-action="trust"]')).toBeNull();
    unprotectBtn?.click();
    expect(callbacks.onToggleFollowingOverride).toHaveBeenCalledWith(tweet, true);

    // Verify Promoted Ad slim pill renders ultra-quiet Calm ad line + ONLY [展开] (NO Trust/Block/Fact-Check!)
    renderTweetCell({
      cell,
      article,
      tweet: makeSampleTweet({ tweetId: '999111', isPromoted: true }),
      evaluation: makeFlaggedEvaluation({
        tweetId: '999111',
        source: 'promoted_ad',
        primaryReason: '推广广告',
        primaryProbability: undefined,
      }),
      displayMode: 'slim_pill',
      expanded: false,
      callbacks,
    });
    const adPill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
    expect(adPill.classList.contains('xp-pill-calm')).toBe(true);
    expect(adPill.classList.contains('xp-pill-calm-ad')).toBe(true);
    expect(adPill.textContent).toContain('已折叠广告 · @FakeTechHype');
    expect(adPill.title).toContain('推广广告');
    expect(adPill.querySelector('[data-xp-action="toggle-expand"]')).not.toBeNull();
    expect(adPill.querySelector('[data-xp-action="trust"]')).toBeNull();
    expect(adPill.querySelector('[data-xp-action="stage-block"]')).toBeNull();
    expect(adPill.querySelector('[data-xp-action="fact-check"]')).toBeNull();

    // Vivid mode (calmPillStyle: false) for promoted ad shows explicit '推广广告' badge
    renderTweetCell({
      cell,
      article,
      tweet: makeSampleTweet({ tweetId: '999111', isPromoted: true }),
      evaluation: makeFlaggedEvaluation({
        tweetId: '999111',
        source: 'promoted_ad',
        primaryReason: '推广广告',
        primaryProbability: undefined,
      }),
      displayMode: 'slim_pill',
      expanded: false,
      calmPillStyle: false,
      callbacks,
    });
    const vividAdPill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
    expect(vividAdPill.classList.contains('xp-pill-calm')).toBe(false);
    expect(vividAdPill.classList.contains('xp-pill-calm-ad')).toBe(false);
    expect(vividAdPill.textContent).toContain('推广广告');
  });

  it('supports keyboard operability (Enter/Space/Escape), ARIA roles/attributes, and focus-visible styles on timeline UI', () => {
    const cssPath = resolve(process.cwd(), 'src/content/content.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\.xp-pill-bar:focus-visible\s*\{[^}]*outline:/s);
    expect(css).toMatch(/\.xp-btn:focus-visible\s*\{[^}]*outline:/s);
    expect(css).toMatch(/\.xp-pill-bar\.xp-pill-calm:focus-visible \.xp-pill-actions/s);

    const { cell, article } = createTweetCellDom('777888', 'A11yTester');
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet({
      tweetId: '777888',
      author: {
        userId: '777',
        handle: 'A11yTester',
        handleLower: 'a11ytester',
        displayName: 'A11y Tester',
        isBlueVerified: false,
        viewerFollowing: false,
        viewerFollowedBy: false,
        viewerBlocking: false,
        viewerMuting: false,
      },
    });
    const evaluation = makeFlaggedEvaluation({ tweetId: '777888', authorHandle: 'A11yTester' });

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: false,
      factCheckState: { status: 'loading' },
      callbacks,
    });

    // Collapsed article is hidden from assistive technology and has generated ID for aria-controls
    expect(article.getAttribute('aria-hidden')).toBe('true');
    expect(article.id).toBe('xp-article-777888');

    const pill = cell.querySelector<HTMLElement>('[data-xp-role="pill-bar"]')!;
    expect(pill.getAttribute('role')).toBe('region');
    expect(pill.getAttribute('aria-label')).toContain('@A11yTester');
    expect(pill.tabIndex).toBe(0);

    const expandBtn = pill.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]')!;
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    expect(expandBtn.getAttribute('aria-controls')).toBe('xp-article-777888');
    expect(expandBtn.getAttribute('aria-label')).toContain('展开 @A11yTester');

    const stageBtn = pill.querySelector<HTMLButtonElement>('[data-xp-action="stage-block"]')!;
    expect(stageBtn.getAttribute('aria-pressed')).toBe('false');

    // Keyboard Enter and Space on pill bar invoke onToggleExpand
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(callbacks.onToggleExpand).toHaveBeenCalledWith('777888', true);

    pill.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(callbacks.onToggleExpand).toHaveBeenCalledTimes(2);

    // Pressing Enter on a child button should NOT double-trigger the pill bar's keydown handler
    expandBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(callbacks.onToggleExpand).toHaveBeenCalledTimes(2);

    // Fact-check card has region role, aria-live, and Escape key dismissal
    const fcCard = cell.querySelector<HTMLElement>('[data-xp-role="fact-check-card"]')!;
    expect(fcCard.getAttribute('role')).toBe('region');
    expect(fcCard.getAttribute('aria-live')).toBe('polite');
    expect(fcCard.querySelector('.xp-fc-spinner')?.getAttribute('aria-hidden')).toBe('true');
    expect(fcCard.querySelector('[data-xp-action="fact-check-close"]')?.getAttribute('aria-label')).toBe(
      '关闭核查卡片',
    );
    fcCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(callbacks.onDismissFactCheck).toHaveBeenCalledWith('777888');

    // Expanded state removes aria-hidden and updates aria-expanded="true"
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: true,
      callbacks,
    });
    expect(article.getAttribute('aria-hidden')).toBeNull();
    expect(
      cell.querySelector('[data-xp-action="toggle-expand"]')?.getAttribute('aria-expanded'),
    ).toBe('true');

    // clearCellUi cleans up aria-hidden and generated article id
    clearCellUi(cell);
    expect(article.getAttribute('aria-hidden')).toBeNull();
    expect(article.id).toBe('');
  });

  it('toggles article.inert across hidden/expanded/kept/cleared states and sets ARIA attributes on expand and close buttons', () => {
    const { cell, article } = createTweetCellDom('777888', 'A11yAuthor');
    const callbacks = makeCallbacks();
    const tweet = makeSampleTweet({ tweetId: '777888' });
    const evaluation = makeFlaggedEvaluation({ tweetId: '777888' });

    // 1. Collapsed across all three hidden modes -> article.inert === true
    for (const displayMode of ['slim_pill', 'blur_tag', 'full_hide'] as const) {
      renderTweetCell({
        cell,
        article,
        tweet,
        evaluation,
        displayMode,
        expanded: false,
        callbacks,
      });
      expect(article.inert).toBe(true);

      if (displayMode !== 'full_hide') {
        const expandBtn = cell.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]');
        expect(expandBtn).not.toBeNull();
        expect(expandBtn?.getAttribute('aria-expanded')).toBe('false');
      }
    }

    // 2. Expanded -> article.inert resets to false and expandBtn sets aria-expanded="true"
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'slim_pill',
      expanded: true,
      callbacks,
    });
    expect(article.inert).toBe(false);
    const collapseBtn = cell.querySelector<HTMLButtonElement>('[data-xp-action="toggle-expand"]');
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('true');

    // 3. DOM recycling: collapse again, then re-render as kept tweet -> article.inert resets to false
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'blur_tag',
      expanded: false,
      callbacks,
    });
    expect(article.inert).toBe(true);

    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation: { ...evaluation, action: 'keep' },
      displayMode: 'blur_tag',
      expanded: false,
      factCheckState: {
        status: 'loading',
      },
      callbacks,
    });
    expect(article.inert).toBe(false);

    // 4. Fact-check card close button sets aria-label and hides decorative '×' glyph from AT
    const closeBtn = cell.querySelector<HTMLButtonElement>('[data-xp-action="fact-check-close"]');
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.getAttribute('aria-label')).toBe('关闭核查卡片');
    expect(closeBtn?.textContent).toBe('×');
    const closeGlyph = closeBtn?.querySelector('span[aria-hidden="true"]');
    expect(closeGlyph?.textContent).toBe('×');

    // 5. clearCellUi resets article.inert to false
    renderTweetCell({
      cell,
      article,
      tweet,
      evaluation,
      displayMode: 'full_hide',
      expanded: false,
      callbacks,
    });
    expect(article.inert).toBe(true);
    clearCellUi(cell);
    expect(article.inert).toBe(false);
  });
});

describe('dom-extractor route detection & fallback extraction', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('detects EN and ZH Home tabs, TweetDetail replies, and Search routes', () => {
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="false">为你推荐</a>
        <a role="tab" aria-selected="true">正在关注</a>
      </div>
    `;
    expect(detectTimelineContext(document, { pathname: '/home' })).toBe('following');

    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="true">For you</a>
        <a role="tab" aria-selected="false">Following</a>
      </div>
    `;
    expect(detectTimelineContext(document, { pathname: '/home' })).toBe('for_you');
    expect(detectTimelineContext(document, { pathname: '/MakerDev/status/123456' })).toBe('replies');
    expect(detectTimelineContext(document, { pathname: '/search' })).toBe('search');

    // Custom pinned topic tabs (idx >= 2, e.g. 足球 / 电影与电视 / 游戏) MUST return 'unknown'
    document.body.innerHTML = `
      <div role="tablist">
        <a role="tab" aria-selected="false">为你推荐</a>
        <a role="tab" aria-selected="false">正在关注</a>
        <a role="tab" aria-selected="true">足球</a>
        <a role="tab" aria-selected="false">电影与电视</a>
        <a role="tab" aria-selected="false">游戏</a>
      </div>
    `;
    expect(detectTimelineContext(document, { pathname: '/home' })).toBe('unknown');
  });

  it('extracts SSR TweetDetail focal context (<main> article + main h1 + Snowflake ms), detects [SUB x2] repliedByOp and promoted ads', () => {
    const focalMs = Date.parse('2026-12-14T08:00:00.000Z');
    const focalId = String((BigInt(focalMs) - 1288834974657n) << 22n);
    const replyMs = Date.parse('2026-12-14T08:02:30.000Z');
    const replyId = String((BigInt(replyMs) - 1288834974657n) << 22n);
    const opReplyMs = Date.parse('2026-12-14T08:03:00.000Z');
    const opReplyId = String((BigInt(opReplyMs) - 1288834974657n) << 22n);

    document.body.innerHTML = `
      <main>
        <article role="none">
          <div id="focal-author"><a href="/MakerDev">Maker Dev</a><span>@MakerDev</span></div>
          <h1>Just launched NoteApp, a lightweight native note app.</h1>
          <div id="focal-text">刚发布了 NoteApp，一款轻量原生笔记应用。</div>
        </article>
        <ul>
          <li>
            <div role="article" id="customer-cell">
              <a href="/happy_user/status/${replyId}"></a>
              <article role="none">
                <div id="c1-author"><a href="/happy_user">Happy User</a><span>@happy_user</span></div>
                <div id="c1-text">买了。谢谢你推荐！</div>
              </article>
            </div>
            <div role="article" id="op-cell">
              <a href="/MakerDev/status/${opReplyId}"></a>
              <article role="none">
                <div id="op1-author"><a href="/MakerDev">Maker Dev</a><span>@MakerDev</span></div>
                <div id="op1-text">感谢支持！</div>
              </article>
            </div>
          </li>
          <li>
            <div role="article" id="ad-cell">
              <a href="/ExampleSponsor/status/999000111"></a>
              <article role="none">
                <div id="ad1-author"><a href="/ExampleSponsor">Example Sponsor</a><span>@ExampleSponsor</span></div>
                <div id="ad1-text">Subscribe to our AI newsletter</div>
                <div id="ad1-promoted"><span>来自 x.com 的广告</span></div>
              </article>
            </div>
          </li>
        </ul>
      </main>
    `;

    // 1. SSR focal extraction prefers original untranslated `main h1` + Snowflake timestamp
    const focalCtx = extractSsrFocalTweetContext(document, {
      pathname: `/MakerDev/status/${focalId}`,
    });
    expect(focalCtx).not.toBeNull();
    expect(focalCtx?.tweetId).toBe(focalId);
    expect(focalCtx?.authorHandle).toBe('MakerDev');
    expect(focalCtx?.text).toBe('Just launched NoteApp, a lightweight native note app.');
    expect(focalCtx?.createdAtMs).toBe(focalMs);

    // 2. [SUB x2] customer reply directly answered by OP below gets repliedByOp = true + Snowflake ms
    const customerCell = document.getElementById('customer-cell')!;
    expect(detectRepliedByOpInDom(customerCell, 'MakerDev', 'happy_user')).toBe(true);
    const customerTweet = extractTweetFromDom(customerCell, 'replies', focalId, Date.now(), 'MakerDev');
    expect(customerTweet?.repliedByOp).toBe(true);
    expect(customerTweet?.createdAtMs).toBe(replyMs);

    // 3. Promoted ad DOM detection via [id$="-promoted"]
    const adCell = document.getElementById('ad-cell')!;
    expect(detectPromotedAdInDom(adCell)).toBe(true);
    const adTweet = extractTweetFromDom(adCell, 'replies', focalId);
    expect(adTweet?.isPromoted).toBe(true);

    // 4. 2026 XDS website/video-card Promoted Ad pattern: NO [id$="-promoted"],
    //    NO a[id$="-time"], ad disclosure renders inside [id$="-attachments"] as `来自 sponsor.example 的广告`
    const cardAdCell = document.createElement('div');
    cardAdCell.setAttribute('role', 'article');
    cardAdCell.innerHTML = `
      <a href="/ExampleSponsorAd/status/2026555000111222333"></a>
      <article role="none">
        <div id="sponsor-author"><a href="/ExampleSponsorAd">Example Sponsor</a><span>@ExampleSponsorAd</span></div>
        <div id="sponsor-text">Cloud hosting plans from $10/mo</div>
        <div id="sponsor-attachments">
          <a href="https://sponsor.example"><div>来自 sponsor.example 的广告</div></a>
        </div>
      </article>
    `;
    document.body.appendChild(cardAdCell);
    expect(detectPromotedAdInDom(cardAdCell)).toBe(true);
    const cardAdTweet = extractTweetFromDom(cardAdCell, 'replies', focalId);
    expect(cardAdTweet?.isPromoted).toBe(true);

    // 5. Normal tweet quoting an ad inside [id$="-attachments"] article MUST NOT be flagged as promoted
    const normalQuotingAd = document.createElement('div');
    normalQuotingAd.setAttribute('role', 'article');
    normalQuotingAd.innerHTML = `
      <a href="/RealDev/status/2026555000111222444"></a>
      <article role="none">
        <div id="dev-author"><a href="/RealDev">Real Dev</a><span>@RealDev</span></div>
        <div id="dev-text">Haha look at this funny billboard ad</div>
        <div id="dev-attachments">
          <article role="none">
            <a href="https://sponsor.example"><div>来自 sponsor.example 的广告</div></a>
          </article>
        </div>
      </article>
    `;
    document.body.appendChild(normalQuotingAd);
    expect(detectPromotedAdInDom(normalQuotingAd)).toBe(false);
  });

  it('extracts self-permalink ignoring quoted tweet status links and extracts DOM fallback data', () => {
    const article = document.createElement('article');
    article.setAttribute('data-testid', 'tweet');
    article.innerHTML = `
      <div data-testid="User-Name">
        <span>Real Builder</span>
        <svg data-testid="icon-verified"></svg>
        <span>@MakerDev</span>
      </div>
      <a href="/MakerDev/status/222222"><time datetime="2026-12-14T08:00:00.000Z">2h</time></a>
      <div data-testid="tweetText">Built a fast Rust CLI <a href="https://t.co/xyz">github.com/example/open-cleaner</a> #Rust</div>
      <div data-testid="quoteTweet" role="link">
        <a href="/other/status/111111">Quoted post</a>
      </div>
      <img src="https://pbs.twimg.com/media/screenshot1.jpg" alt="CLI bench" />
    `;

    const perm = extractTweetIdFromArticle(article);
    expect(perm).toEqual({ handle: 'MakerDev', tweetId: '222222' });

    const tweet = extractTweetFromDom(article, 'for_you');
    expect(tweet?.tweetId).toBe('222222');
    expect(tweet?.author.handleLower).toBe('makerdev');
    expect(tweet?.author.isBlueVerified).toBe(true);
    expect(tweet?.expandedUrls).toContain('https://github.com/example/open-cleaner');
    expect(tweet?.hashtags).toContain('Rust');
    expect(tweet?.media).toHaveLength(1);
    expect(tweet?.isQuote).toBe(true);
  });

  it('detects virtualizer cellInnerDiv DOM recycling when tweetId swaps inside the same cell', () => {
    const { cell, article } = createTweetCellDom('1001', 'FirstAuthor');
    const onCellRecycled = vi.fn();
    const onTweetMounted = vi.fn();

    const tracker = new TweetDomTracker(
      {
        onTweetMounted,
        onCellRecycled,
        onTweetVisible: vi.fn(),
        onContextChange: vi.fn(),
      },
      document,
      window,
    );

    tracker.scanNow();
    expect(cell.dataset.xpTweetId).toBe('1001');
    expect(onCellRecycled).not.toHaveBeenCalled();

    // Simulate X virtualizer reusing the exact same cellInnerDiv for a new tweet
    article.innerHTML = `
      <div data-testid="User-Name"><span>Second</span><span>@SecondAuthor</span></div>
      <a href="/SecondAuthor/status/2002"><time datetime="2026-12-14T11:00:00Z">5m</time></a>
      <div data-testid="tweetText">Recycled tweet node</div>
    `;
    tracker.scanNow();

    expect(cell.dataset.xpTweetId).toBe('2002');
    expect(onCellRecycled).toHaveBeenCalledWith(cell, article, '1001', '2002');
    tracker.stop();
  });

  it('tracks live 2026 XDS ul>li>div[role="article"]>article[role="none"] DOM, ignores nested quoted <article>, and renders slim_pill + hover bar safely', () => {
    document.body.innerHTML = `
      <ul>
        <li>
          <div role="article" aria-labelledby="t1-author t1-time t1-text" style="position: relative;">
            <a href="/MakerDev/status/2026999"></a>
            <article role="none">
              <img src="https://pbs.twimg.com/profile_images/maker_dev.jpg" />
              <div id="t1-author">
                <a href="/MakerDev">Maker Dev</a>
                <span>@MakerDev</span>
                <svg><use href="#icon-verified"></use></svg>
              </div>
              <a id="t1-time" href="/MakerDev/status/2026999">
                <time datetime="2026-12-14T09:30:00.000Z">2h</time>
              </a>
              <div id="t1-text">Shipped FastTerm v2 with native Metal renderer #Rust</div>
              <div id="t1-attachments">
                <img src="https://pbs.twimg.com/media/fastterm_own.png" alt="FastTerm UI" />
                <article role="none">
                  <div id="q1-author"><a href="/QuotedSpam">QuotedSpam</a><span>@QuotedSpam</span></div>
                  <a id="q1-time" href="/QuotedSpam/status/111111"><time datetime="2026-12-10T00:00:00Z">4d</time></a>
                  <div id="q1-text">Nested quoted tweet text MUST NOT overwrite outer tweet!</div>
                  <img src="https://pbs.twimg.com/media/quoted_only.jpg" />
                </article>
              </div>
            </article>
          </div>
        </li>
      </ul>
    `;

    const pairs = discoverTweetCells(document);
    // Must discover ONLY the top-level div[role="article"], never the nested quoted <article>
    expect(pairs).toHaveLength(1);
    const { cell, article } = pairs[0]!;
    expect(cell.getAttribute('role')).toBe('article');
    expect(article.getAttribute('role')).toBe('none');

    const perm = extractTweetIdFromArticle(cell);
    expect(perm).toEqual({ handle: 'MakerDev', tweetId: '2026999' });

    const extracted = extractTweetFromDom(cell, 'for_you');
    expect(extracted?.tweetId).toBe('2026999');
    expect(extracted?.author.handle).toBe('MakerDev');
    expect(extracted?.author.isBlueVerified).toBe(true);
    expect(extracted?.text).toContain('FastTerm v2');
    expect(extracted?.text).not.toContain('Nested quoted tweet');
    expect(extracted?.isQuote).toBe(true);
    // Own attachment image kept, nested quoted image excluded
    expect(extracted?.media.map((m) => m.url)).toEqual(['https://pbs.twimg.com/media/fastterm_own.png']);

    // Render slim_pill on 2026 XDS cell -> collapses <article role="none"> while keeping div[role="article"] & li visible
    const callbacks = makeCallbacks();
    const evalFlagged = makeFlaggedEvaluation({
      tweetId: '2026999',
      authorHandle: 'MakerDev',
      authorHandleLower: 'makerdev',
    });
    renderTweetCell({
      cell,
      article,
      tweet: extracted!,
      evaluation: evalFlagged,
      displayMode: 'slim_pill',
      expanded: false,
      callbacks,
    });
    expect(cell.style.display).not.toBe('none');
    expect(cell.parentElement?.style.display).not.toBe('none');
    expect(article.classList.contains('xp-article-collapsed')).toBe(true);
    expect(cell.querySelector('[data-xp-role="pill-bar"]')).not.toBeNull();

    // clearAllUi cleans 2026 XDS div[role="article"] completely
    clearAllUi(document);
    expect(article.classList.contains('xp-article-collapsed')).toBe(false);
    expect(cell.querySelector('[data-xp-ui="true"]')).toBeNull();

    // Verify focalAuthorHandle from pathname marks OP replies on SSR TweetDetail pages
    const focal = getFocalStatusInfo({ pathname: '/MakerDev/status/2026999' });
    expect(focal).toEqual({ authorHandle: 'MakerDev', tweetId: '2026999' });
    const opReply = extractTweetFromDom(cell, 'replies', '999999', Date.now(), focal!.authorHandle);
    expect(opReply?.isThreadOp).toBe(true);
  });

  it('rejects substring-spoofed img src and non-CDN video poster URLs in extractTweetFromDom', () => {
    document.body.innerHTML = `
      <div data-testid="cellInnerDiv">
        <article data-testid="tweet">
          <div data-testid="User-Name"><span>SecTest</span><span>@SecTest</span></div>
          <a href="/SecTest/status/909090"><time datetime="2026-12-14T11:00:00Z">1m</time></a>
          <div data-testid="tweetText">Media allowlist DOM test</div>
          <img src="https://example.com/?pbs.twimg.com/media/spoof.jpg" alt="spoof" />
          <img src="http://pbs.twimg.com/media/http_only.jpg" alt="http" />
          <img src="https://pbs.twimg.com/media/legit.png" alt="legit" />
          <video poster="https://x.com/i/api/secret"></video>
          <video poster="http://127.0.0.1:8080/healthz"></video>
          <video poster="https://video.twimg.com/ext_tw_video_thumb/42/poster.jpg"></video>
        </article>
      </div>
    `;

    const article = document.querySelector('article[data-testid="tweet"]')!;
    const extracted = extractTweetFromDom(article, 'for_you');
    expect(extracted?.media.map((m) => m.url)).toEqual([
      'https://pbs.twimg.com/media/legit.png',
      'https://video.twimg.com/ext_tw_video_thumb/42/poster.jpg',
    ]);
  });
});
