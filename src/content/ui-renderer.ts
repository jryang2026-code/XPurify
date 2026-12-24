// ============================================================================
// XPurify Non-Destructive In-Feed UI Renderer
// INVARIANTS:
// 1. ZERO `.innerHTML` usage (100% Trusted Types CSP compliant on live X.com).
// 2. NEVER sets `display: none` on `div[data-testid="cellInnerDiv"]`,
//    `div[role="article"]`, or `li` to preserve X's virtualized scroller.
// ============================================================================

import { DIMENSION_METADATA, FACT_CHECK_VERDICT_LABELS_ZH } from '@shared/constants';
import type {
  BuiltInDimensionId,
  FactCheckResult,
  HiddenDisplayMode,
  NormalizedTweet,
  TweetEvaluationResult,
} from '@shared/types';

export type XThemeMode = 'light' | 'dim' | 'dark';

export interface FactCheckCardState {
  status: 'loading' | 'loaded' | 'error';
  result?: FactCheckResult;
  errorMessage?: string;
}

export interface TweetUiCallbacks {
  onToggleExpand: (tweetId: string, expanded: boolean) => void;
  onTrustAuthor: (tweet: NormalizedTweet) => void;
  onLocalMuteAuthor: (tweet: NormalizedTweet) => void;
  onStageAuthor: (tweet: NormalizedTweet, evaluation?: TweetEvaluationResult) => void;
  onFactCheck: (tweet: NormalizedTweet, forceRefresh?: boolean) => void;
  onDismissFactCheck: (tweetId: string) => void;
  onToggleFollowingOverride?: (tweet: NormalizedTweet, unprotect: boolean) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XP_UI_ATTR = 'data-xp-ui';
const XP_THEME_CLASSES = ['xp-theme-light', 'xp-theme-dim', 'xp-theme-dark'] as const;
const XP_ARTICLE_CLASSES = [
  'xp-article-collapsed',
  'xp-article-blurred',
  'xp-article-full-hide',
] as const;

type LeadingIconKind = 'search';

function createBaseSvg(doc: Document, size: number): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'xp-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function createShieldSvg(doc: Document): SVGSVGElement {
  const svg = createBaseSvg(doc, 14);
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z');
  svg.appendChild(path);
  return svg;
}

function createSearchSvg(doc: Document): SVGSVGElement {
  const svg = createBaseSvg(doc, 13);
  const circle = doc.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '11');
  circle.setAttribute('cy', '11');
  circle.setAttribute('r', '8');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'm21 21-4.35-4.35');
  svg.appendChild(circle);
  svg.appendChild(path);
  return svg;
}

/**
 * Detects X.com's active theme (`light`, `dim`, or `dark`) from `document.body` background.
 */
export function detectXTheme(doc: Document = document): XThemeMode {
  const body = doc.body;
  if (!body || typeof getComputedStyle !== 'function') return 'dark';

  const bg = getComputedStyle(body).backgroundColor || '';
  const match = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!match?.[1] || !match[2] || !match[3]) return 'dark';

  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

  if (luminance > 180) return 'light';
  // X "Dim" theme is rgb(21, 32, 43) -> blue-tinted mid-dark
  if (b > r + 10 && luminance >= 12) return 'dim';
  return 'dark';
}

export function applyXThemeClass(doc: Document = document): XThemeMode {
  const theme = detectXTheme(doc);
  const root = doc.documentElement;
  if (root) {
    root.classList.remove(...XP_THEME_CLASSES);
    root.classList.add(`xp-theme-${theme}`);
  }
  return theme;
}

function getBadgeTone(evaluation: TweetEvaluationResult): string {
  if (evaluation.source === 'local_mute' || evaluation.source === 'promoted_ad') return 'slate';
  const dimId = evaluation.primaryDimensionId;
  if (dimId && dimId in DIMENSION_METADATA) {
    return DIMENSION_METADATA[dimId as BuiltInDimensionId].badgeColor;
  }
  if (evaluation.action === 'stage_block') return 'purple';
  return 'amber';
}

function formatReasonLabel(evaluation: TweetEvaluationResult): string {
  if (evaluation.source === 'promoted_ad') {
    return evaluation.primaryReason || '推广广告';
  }
  if (evaluation.source === 'local_mute') {
    return evaluation.primaryReason || '本地屏蔽';
  }
  const base = evaluation.primaryReason || '低质/噪音内容';
  if (
    typeof evaluation.primaryProbability === 'number' &&
    Number.isFinite(evaluation.primaryProbability)
  ) {
    const pct = Math.round(evaluation.primaryProbability * 100);
    return `${base} ${pct}%`;
  }
  return base;
}

function getShortReasonLabel(evaluation: TweetEvaluationResult): string {
  if (evaluation.source === 'promoted_ad') {
    return '推广广告';
  }
  if (evaluation.source === 'local_mute') {
    return evaluation.primaryReason || '本地屏蔽';
  }
  const dimId = evaluation.primaryDimensionId;
  if (dimId && dimId in DIMENSION_METADATA) {
    return DIMENSION_METADATA[dimId as BuiltInDimensionId].shortLabelZh;
  }
  return evaluation.primaryReason || '低质/噪音内容';
}

function sanitizeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Safely extracts text links from optional Google Search grounding `searchEntryPointHtml`
 * without ever using `.innerHTML` or failing under strict Trusted Types CSP.
 */
function extractGroundingLinksFromHtml(
  rawHtml: string,
  seen: Set<string>,
  out: Array<{ label: string; href: string }>,
): void {
  // Try DOMParser first when allowed, fall back to pure regex under strict Trusted Types
  let parsedViaDom = false;
  if (typeof DOMParser === 'function') {
    try {
      const parsed = new DOMParser().parseFromString(rawHtml, 'text/html');
      const anchors = parsed.querySelectorAll<HTMLAnchorElement>('a[href]');
      for (const a of anchors) {
        const safeHref = sanitizeHttpUrl(a.getAttribute('href') ?? '');
        const label = (a.textContent ?? '').trim();
        if (!safeHref || !label || seen.has(safeHref)) continue;
        seen.add(safeHref);
        out.push({ label: label.slice(0, 80), href: safeHref });
      }
      parsedViaDom = true;
    } catch {
      // Trusted Types (`require-trusted-types-for 'script'`) blocks DOMParser string input
    }
  }

  if (!parsedViaDom) {
    const anchorRe = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([^<]+)<\/a>/gi;
    let m: RegExpExecArray | null = anchorRe.exec(rawHtml);
    while (m) {
      const safeHref = sanitizeHttpUrl(m[1] ?? '');
      const label = (m[2] ?? '').trim();
      if (safeHref && label && !seen.has(safeHref)) {
        seen.add(safeHref);
        out.push({ label: label.slice(0, 80), href: safeHref });
      }
      m = anchorRe.exec(rawHtml);
    }
  }
}

function buildSafeSearchGroundingChips(
  doc: Document,
  result: FactCheckResult,
): HTMLElement | null {
  const links: Array<{ label: string; href: string }> = [];
  const seen = new Set<string>();

  if (result.searchEntryPointHtml) {
    extractGroundingLinksFromHtml(result.searchEntryPointHtml, seen, links);
  }

  if (links.length === 0 && result.searchQueries && result.searchQueries.length > 0) {
    for (const q of result.searchQueries.slice(0, 4)) {
      const trimmed = q.trim();
      if (!trimmed) continue;
      const href = `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
      if (seen.has(href)) continue;
      seen.add(href);
      links.push({ label: trimmed, href });
    }
  }

  if (links.length === 0) return null;

  const container = doc.createElement('div');
  container.className = 'xp-fc-grounding';

  const prefix = doc.createElement('span');
  prefix.className = 'xp-fc-grounding-label';
  prefix.textContent = 'Google 搜索来源：';
  container.appendChild(prefix);

  for (const item of links.slice(0, 4)) {
    const a = doc.createElement('a');
    a.className = 'xp-fc-chip';
    a.href = item.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = item.label;
    a.addEventListener('click', (e) => e.stopPropagation());
    container.appendChild(a);
  }

  return container;
}

function createActionButton(
  doc: Document,
  label: string,
  className: string,
  title: string,
  onClick: (btn: HTMLButtonElement) => void,
  leadingIcon?: LeadingIconKind,
  ariaLabel?: string,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = `xp-btn ${className}`;
  btn.title = title;
  if (ariaLabel) {
    btn.setAttribute('aria-label', ariaLabel);
  }
  if (leadingIcon === 'search') {
    btn.appendChild(createSearchSvg(doc));
    const span = doc.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
  } else {
    btn.textContent = label;
  }
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick(btn);
  });
  return btn;
}

/**
 * Removes all XPurify injected nodes and classes from a single tweet cell
 * (works for both legacy `div[data-testid="cellInnerDiv"]` and 2026 XDS `div[role="article"]`).
 */
export function clearCellUi(cell: HTMLElement): void {
  const injected = cell.querySelectorAll(`[${XP_UI_ATTR}="true"]`);
  for (const node of injected) {
    node.remove();
  }
  const articles = cell.querySelectorAll<HTMLElement>(
    'article[data-testid="tweet"], article[data-xp-state], article.xp-article-collapsed, article.xp-article-blurred, article.xp-article-full-hide, article[inert]',
  );
  for (const article of articles) {
    article.classList.remove(...XP_ARTICLE_CLASSES);
    article.removeAttribute('aria-hidden');
    article.inert = false;
    if (article.dataset.xpGeneratedId === 'true') {
      article.removeAttribute('id');
      delete article.dataset.xpGeneratedId;
    }
    delete article.dataset.xpState;
  }
  delete cell.dataset.xpState;
  cell.classList.remove('xp-cell-has-hover', 'xp-scroll-highlight');
}

/**
 * Restores the entire document cleanly to native X appearance.
 */
export function clearAllUi(doc: Document = document): void {
  const cells = doc.querySelectorAll<HTMLElement>(
    'div[data-testid="cellInnerDiv"], div[role="article"]',
  );
  for (const cell of cells) {
    clearCellUi(cell);
  }
}

export interface RenderTweetCellOptions {
  cell: HTMLElement;
  article: HTMLElement;
  tweet: NormalizedTweet;
  evaluation?: TweetEvaluationResult;
  displayMode: HiddenDisplayMode;
  expanded: boolean;
  /** v0.4 Calm Focus low-salience grayscale pill mode (default true) */
  calmPillStyle?: boolean;
  isAutoProtectedFollowing?: boolean;
  stagedHandles?: ReadonlySet<string>;
  factCheckState?: FactCheckCardState;
  callbacks: TweetUiCallbacks;
}

/**
 * Renders the appropriate XPurify state onto a mounted tweet cell.
 * Guarantees `cellInnerDiv` / `div[role="article"]` / `li` NEVER receive `display: none`.
 */
export function renderTweetCell(opts: RenderTweetCellOptions): void {
  const {
    cell,
    article,
    tweet,
    evaluation,
    displayMode,
    expanded,
    calmPillStyle = true,
    isAutoProtectedFollowing = false,
    stagedHandles,
    factCheckState,
    callbacks,
  } = opts;
  const doc = cell.ownerDocument || document;

  // Clean previous injected UI elements before re-rendering (idempotent across DOM recycling)
  const existingNodes = cell.querySelectorAll(`[${XP_UI_ATTR}="true"]`);
  for (const node of existingNodes) {
    node.remove();
  }
  article.classList.remove(...XP_ARTICLE_CLASSES);
  article.removeAttribute('aria-hidden');
  article.inert = false;

  const isFlagged =
    evaluation !== undefined &&
    (evaluation.action === 'collapse' || evaluation.action === 'stage_block');
  const isStaged =
    evaluation?.action === 'stage_block' ||
    Boolean(stagedHandles?.has(tweet.author.handleLower));

  if (isFlagged && evaluation) {
    cell.classList.remove('xp-cell-has-hover');
    cell.dataset.xpState = expanded ? 'expanded' : displayMode;
    article.dataset.xpState = expanded ? 'expanded' : displayMode;

    if (!expanded) {
      article.inert = true;
      if (displayMode === 'slim_pill') {
        article.classList.add('xp-article-collapsed');
        article.setAttribute('aria-hidden', 'true');
      } else if (displayMode === 'blur_tag') {
        article.classList.add('xp-article-blurred');
      } else if (displayMode === 'full_hide') {
        article.classList.add('xp-article-full-hide');
        article.setAttribute('aria-hidden', 'true');
      }
    }

    if (displayMode === 'full_hide' && !expanded) {
      // Minimal 2px virtualizer-safe hairline; cell stays mounted & visible
      const hairline = doc.createElement('div');
      hairline.setAttribute(XP_UI_ATTR, 'true');
      hairline.className = 'xp-full-hide-line';
      hairline.dataset.xpRole = 'full-hide-line';
      const label = `XPurify 已收起 @${tweet.author.handle}（${formatReasonLabel(evaluation)}）`;
      hairline.title = label;
      hairline.setAttribute('role', 'note');
      hairline.setAttribute('aria-label', label);
      cell.insertBefore(hairline, cell.firstChild);
    } else {
      let articleId = article.id;
      if (!articleId) {
        articleId = `xp-article-${tweet.tweetId}`;
        article.id = articleId;
        article.dataset.xpGeneratedId = 'true';
      }
      const pill = buildCollapsedPillBar(
        doc,
        tweet,
        evaluation,
        displayMode,
        expanded,
        calmPillStyle,
        isStaged,
        articleId,
        callbacks,
      );
      cell.insertBefore(pill, cell.firstChild);
    }
  } else {
    // Kept or pending tweet: attach bottom-right hover bar + separate bottom-right footer Builder badge
    // (100% clear of top author/handle/timestamp header and Grok/··· buttons!)
    cell.dataset.xpState = evaluation ? 'keep' : 'pending';
    article.dataset.xpState = evaluation ? 'keep' : 'pending';
    cell.classList.add('xp-cell-has-hover');

    const hoverBar = buildHoverActionBar(doc, tweet, isAutoProtectedFollowing, callbacks);
    cell.appendChild(hoverBar);

    const builderBadge = buildBuilderFooterBadge(doc, evaluation);
    if (builderBadge) {
      cell.appendChild(builderBadge);
    }
  }

  // Render inline Fact-Check Card if requested/loaded
  if (factCheckState) {
    const fcCard = buildFactCheckCard(doc, tweet, factCheckState, callbacks);
    cell.appendChild(fcCard);
  }
}

function buildCollapsedPillBar(
  doc: Document,
  tweet: NormalizedTweet,
  evaluation: TweetEvaluationResult,
  displayMode: HiddenDisplayMode,
  expanded: boolean,
  calmPillStyle: boolean,
  isStaged: boolean,
  articleId: string,
  callbacks: TweetUiCallbacks,
): HTMLElement {
  const isPromotedAd = evaluation.source === 'promoted_ad';
  const isCalm = calmPillStyle !== false && !expanded;
  const fullReason = formatReasonLabel(evaluation);

  const bar = doc.createElement('div');
  bar.setAttribute(XP_UI_ATTR, 'true');
  bar.dataset.xpRole = 'pill-bar';
  const classes = [`xp-pill-bar`, `xp-mode-${displayMode}`];
  if (expanded) classes.push('xp-is-expanded');
  if (isCalm) {
    classes.push('xp-pill-calm');
    if (isPromotedAd) classes.push('xp-pill-calm-ad');
  }
  bar.className = classes.join(' ');

  // Preserve full diagnostic reason + probability in hover tooltip even in Calm mode
  const pillLabel = isPromotedAd
    ? `XPurify 已本地折叠推广广告（$0 成本）· @${tweet.author.handle}`
    : `XPurify 已折叠：${fullReason}${evaluation.escalatedAuthor ? '（累犯已升格）' : ''} · @${tweet.author.handle}`;
  bar.title = pillLabel;
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', pillLabel);
  bar.tabIndex = 0;
  bar.addEventListener('keydown', (e) => {
    if (e.target !== bar) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onToggleExpand(tweet.tweetId, !expanded);
    }
  });

  // Left section: Shield + Reason Label + @handle
  const left = doc.createElement('div');
  left.className = 'xp-pill-left';

  const shieldWrap = doc.createElement('span');
  shieldWrap.className = isCalm
    ? 'xp-shield-icon'
    : `xp-shield-icon xp-tone-${getBadgeTone(evaluation)}`;
  shieldWrap.appendChild(createShieldSvg(doc));
  left.appendChild(shieldWrap);

  if (isCalm && isPromotedAd) {
    const adLabel = doc.createElement('span');
    adLabel.className = 'xp-reason-badge';
    adLabel.textContent = `已折叠广告 · @${tweet.author.handle}`;
    left.appendChild(adLabel);
  } else if (isCalm) {
    const calmLabel = doc.createElement('span');
    calmLabel.className = 'xp-reason-badge';
    calmLabel.textContent = `已折叠 · ${getShortReasonLabel(evaluation)}`;
    left.appendChild(calmLabel);

    const handleEl = doc.createElement('span');
    handleEl.className = 'xp-pill-handle';
    handleEl.textContent = `@${tweet.author.handle}`;
    handleEl.title = `${tweet.author.displayName} (@${tweet.author.handle})`;
    left.appendChild(handleEl);
  } else {
    const badge = doc.createElement('span');
    badge.className = `xp-reason-badge xp-tone-${getBadgeTone(evaluation)}`;
    badge.textContent = fullReason;
    left.appendChild(badge);

    const handleEl = doc.createElement('span');
    handleEl.className = 'xp-pill-handle';
    handleEl.textContent = `@${tweet.author.handle}`;
    handleEl.title = `${tweet.author.displayName} (@${tweet.author.handle})`;
    left.appendChild(handleEl);

    if (evaluation.escalatedAuthor) {
      const escBadge = doc.createElement('span');
      escBadge.className = 'xp-mini-tag xp-tone-rose';
      escBadge.textContent = '累犯已升格';
      left.appendChild(escBadge);
    }
  }

  bar.appendChild(left);

  // Right section: Micro-buttons
  const actions = doc.createElement('div');
  actions.className = 'xp-pill-actions';
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', '折叠推文操作');

  const expandBtn = createActionButton(
    doc,
    expanded ? '收起' : '展开',
    'xp-btn-ghost',
    expanded ? '重新折叠此推文' : '临时展开查看原文',
    () => callbacks.onToggleExpand(tweet.tweetId, !expanded),
    undefined,
    expanded ? `收起 @${tweet.author.handle} 的推文` : `展开 @${tweet.author.handle} 的推文`,
  );
  expandBtn.dataset.xpAction = 'toggle-expand';
  expandBtn.setAttribute('aria-expanded', String(expanded));
  expandBtn.setAttribute('aria-controls', articleId);
  actions.appendChild(expandBtn);

  // Promoted ads ($0 local collapse): ONLY render [展开/收起] — never offer Trust/Block/Fact-Check
  if (evaluation.source !== 'promoted_ad') {
    const trustBtn = createActionButton(
      doc,
      '信任',
      'xp-btn-trust',
      `将 @${tweet.author.handle} 加入白名单，今后不再过滤`,
      (btn) => {
        btn.textContent = '已信任';
        btn.disabled = true;
        callbacks.onTrustAuthor(tweet);
      },
      undefined,
      `信任 @${tweet.author.handle} 并加入白名单`,
    );
    trustBtn.dataset.xpAction = 'trust';
    actions.appendChild(trustBtn);

    const stageBtn = createActionButton(
      doc,
      isStaged ? '已入队' : '拉黑',
      isStaged ? 'xp-btn-staged' : 'xp-btn-danger',
      isStaged
        ? '已在侧边栏待拉黑队列中'
        : `将 @${tweet.author.handle} 加入侧边栏待拉黑审核队列`,
      (btn) => {
        btn.textContent = '已入队';
        btn.classList.add('xp-btn-staged');
        btn.setAttribute('aria-pressed', 'true');
        callbacks.onStageAuthor(tweet, evaluation);
      },
      undefined,
      isStaged
        ? `@${tweet.author.handle} 已在待拉黑队列中`
        : `将 @${tweet.author.handle} 加入待拉黑队列`,
    );
    stageBtn.dataset.xpAction = 'stage-block';
    stageBtn.setAttribute('aria-pressed', String(isStaged));
    actions.appendChild(stageBtn);

    const factCheckBtn = createActionButton(
      doc,
      '核查',
      'xp-btn-accent',
      '使用 Gemini Search Grounding 联网核查此推文技术声明',
      () => callbacks.onFactCheck(tweet, false),
      'search',
      `联网核查 @${tweet.author.handle} 的推文`,
    );
    factCheckBtn.dataset.xpAction = 'fact-check';
    actions.appendChild(factCheckBtn);
  }

  bar.appendChild(actions);
  return bar;
}

function buildBuilderFooterBadge(
  doc: Document,
  evaluation: TweetEvaluationResult | undefined,
): HTMLElement | null {
  const isBuilder =
    Boolean(evaluation?.protectedByBuilder) ||
    (typeof evaluation?.builderProbability === 'number' && evaluation.builderProbability >= 0.72);
  if (!isBuilder) return null;

  const builderBadge = doc.createElement('span');
  builderBadge.setAttribute(XP_UI_ATTR, 'true');
  builderBadge.className = 'xp-builder-badge';
  builderBadge.dataset.xpRole = 'builder-badge';
  const pct =
    typeof evaluation?.builderProbability === 'number'
      ? ` ${Math.round(evaluation.builderProbability * 100)}%`
      : '';
  builderBadge.textContent = `✦ Builder${pct}`;
  builderBadge.title = 'XPurify 识别为高信号一线工程师/干货内容并予以保护';
  return builderBadge;
}

function buildHoverActionBar(
  doc: Document,
  tweet: NormalizedTweet,
  isAutoProtectedFollowing: boolean,
  callbacks: TweetUiCallbacks,
): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.setAttribute(XP_UI_ATTR, 'true');
  wrap.dataset.xpRole = 'hover-bar';
  wrap.className = 'xp-hover-bar';

  const controls = doc.createElement('div');
  controls.className = 'xp-hover-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', `针对 @${tweet.author.handle} 的 XPurify 快捷操作`);

  const fcBtn = createActionButton(
    doc,
    '联网核查',
    'xp-btn-accent',
    '联网核查此推文的技术声明与发布时间线',
    () => callbacks.onFactCheck(tweet, false),
    'search',
    `联网核查 @${tweet.author.handle} 的推文`,
  );
  fcBtn.dataset.xpAction = 'fact-check';
  controls.appendChild(fcBtn);

  const muteBtn = createActionButton(
    doc,
    '屏蔽作者',
    'xp-btn-danger',
    `本地屏蔽 @${tweet.author.handle}（0 风控，可随时恢复）`,
    (btn) => {
      btn.textContent = '已屏蔽';
      btn.disabled = true;
      callbacks.onLocalMuteAuthor(tweet);
    },
    undefined,
    `本地屏蔽 @${tweet.author.handle}`,
  );
  muteBtn.dataset.xpAction = 'local-mute';
  controls.appendChild(muteBtn);

  if (isAutoProtectedFollowing && callbacks.onToggleFollowingOverride) {
    const unprotectBtn = createActionButton(
      doc,
      '开启净化',
      'xp-btn-unprotect',
      `该账号因已关注默认免检；点击对 @${tweet.author.handle} 开启 AI 净化`,
      (btn) => {
        btn.textContent = '已开启净化';
        btn.disabled = true;
        callbacks.onToggleFollowingOverride?.(tweet, true);
      },
      undefined,
      `对已关注账号 @${tweet.author.handle} 开启 AI 净化`,
    );
    unprotectBtn.dataset.xpAction = 'unprotect-following';
    controls.appendChild(unprotectBtn);
  } else {
    const trustBtn = createActionButton(
      doc,
      '信任',
      'xp-btn-trust',
      `将 @${tweet.author.handle} 加入白名单`,
      (btn) => {
        btn.textContent = '已信任';
        btn.disabled = true;
        callbacks.onTrustAuthor(tweet);
      },
      undefined,
      `信任 @${tweet.author.handle} 并加入白名单`,
    );
    trustBtn.dataset.xpAction = 'trust';
    controls.appendChild(trustBtn);
  }

  wrap.appendChild(controls);
  return wrap;
}

function buildFactCheckCard(
  doc: Document,
  tweet: NormalizedTweet,
  state: FactCheckCardState,
  callbacks: TweetUiCallbacks,
): HTMLElement {
  const card = doc.createElement('div');
  card.setAttribute(XP_UI_ATTR, 'true');
  card.dataset.xpRole = 'fact-check-card';
  card.className = 'xp-fact-check-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', `@${tweet.author.handle} 推文联网核查结果`);
  card.setAttribute('aria-live', 'polite');
  card.addEventListener('click', (e) => e.stopPropagation());
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onDismissFactCheck(tweet.tweetId);
    }
  });

  // Header row
  const header = doc.createElement('div');
  header.className = 'xp-fc-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'xp-fc-title-group';

  if (state.status === 'loading') {
    const dot = doc.createElement('span');
    dot.className = 'xp-fc-spinner';
    dot.setAttribute('aria-hidden', 'true');
    titleGroup.appendChild(dot);

    const text = doc.createElement('span');
    text.className = 'xp-fc-loading-text';
    text.textContent = '正在联网核查（Gemini Search Grounding）...';
    titleGroup.appendChild(text);
  } else if (state.status === 'error') {
    const errBadge = doc.createElement('span');
    errBadge.className = 'xp-fc-verdict xp-verdict-exaggerated_false';
    errBadge.textContent = '核查失败';
    titleGroup.appendChild(errBadge);
  } else if (state.result) {
    const verdictBadge = doc.createElement('span');
    verdictBadge.className = `xp-fc-verdict xp-verdict-${state.result.verdict}`;
    verdictBadge.textContent =
      state.result.verdictLabelZh ||
      FACT_CHECK_VERDICT_LABELS_ZH[state.result.verdict] ||
      state.result.verdict;
    titleGroup.appendChild(verdictBadge);

    const modelTag = doc.createElement('span');
    modelTag.className = 'xp-fc-model-tag';
    modelTag.textContent = state.result.modelUsed;
    titleGroup.appendChild(modelTag);
  }

  header.appendChild(titleGroup);

  const headerActions = doc.createElement('div');
  headerActions.className = 'xp-fc-header-actions';

  if (state.status !== 'loading') {
    const retryBtn = createActionButton(
      doc,
      '重新核查',
      'xp-btn-ghost',
      '忽略缓存重新发起联网核查',
      () => callbacks.onFactCheck(tweet, true),
      undefined,
      '重新联网核查此推文',
    );
    retryBtn.dataset.xpAction = 'fact-check-refresh';
    headerActions.appendChild(retryBtn);
  }

  const closeBtn = createActionButton(
    doc,
    '',
    'xp-btn-close',
    '关闭核查卡片',
    () => callbacks.onDismissFactCheck(tweet.tweetId),
    undefined,
    '关闭核查卡片',
  );
  const closeGlyph = doc.createElement('span');
  closeGlyph.setAttribute('aria-hidden', 'true');
  closeGlyph.textContent = '×';
  closeBtn.appendChild(closeGlyph);
  closeBtn.setAttribute('aria-label', '关闭核查卡片');
  closeBtn.dataset.xpAction = 'fact-check-close';
  headerActions.appendChild(closeBtn);

  header.appendChild(headerActions);
  card.appendChild(header);

  // Body content
  if (state.status === 'error') {
    const errBody = doc.createElement('p');
    errBody.className = 'xp-fc-error';
    errBody.textContent = state.errorMessage || '联网核查请求失败，请检查 API Key 或付费层权限。';
    card.appendChild(errBody);
    return card;
  }

  if (state.status === 'loaded' && state.result) {
    const res = state.result;

    const summary = doc.createElement('p');
    summary.className = 'xp-fc-summary';
    summary.textContent = res.summaryZh;
    card.appendChild(summary);

    if (res.timelineNoteZh) {
      const timeline = doc.createElement('div');
      timeline.className = 'xp-fc-timeline';
      timeline.textContent = `时间线：${res.timelineNoteZh}`;
      card.appendChild(timeline);
    }

    if (res.citations && res.citations.length > 0) {
      const citList = doc.createElement('div');
      citList.className = 'xp-fc-citations';

      for (const cit of res.citations) {
        const safeHref = sanitizeHttpUrl(cit.url);
        if (!safeHref) continue;

        const link = doc.createElement('a');
        link.className = 'xp-fc-citation-link';
        link.href = safeHref;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = cit.snippet || safeHref;

        const titleSpan = doc.createElement('span');
        titleSpan.className = 'xp-fc-citation-title';
        titleSpan.textContent = cit.title || extractHostname(safeHref);
        link.appendChild(titleSpan);

        const hostSpan = doc.createElement('span');
        hostSpan.className = 'xp-fc-citation-host';
        hostSpan.textContent = extractHostname(safeHref);
        link.appendChild(hostSpan);

        link.addEventListener('click', (e) => e.stopPropagation());
        citList.appendChild(link);
      }

      if (citList.childElementCount > 0) {
        card.appendChild(citList);
      }
    }

    const groundingChips = buildSafeSearchGroundingChips(doc, res);
    if (groundingChips) {
      card.appendChild(groundingChips);
    }
  }

  return card;
}
