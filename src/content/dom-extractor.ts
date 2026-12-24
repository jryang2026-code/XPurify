// ============================================================================
// XPurify DOM Extractor & Virtualized Feed Tracker
// Supports BOTH live 2026 X.com XDS/Tailwind DOM (`li > div[role="article"] >
// article[role="none"]`) AND legacy `div[data-testid="cellInnerDiv"] >
// article[data-testid="tweet"]` fallback.
// Detects X.com routes/tabs (EN/ZH/JA), handles DOM node recycling, and
// prioritizes viewport tweets via IntersectionObserver + rAF MutationObserver.
// ============================================================================

import { isAllowedTweetMediaUrl } from '@shared/media-url';
import type {
  MediaKind,
  NormalizedAuthor,
  NormalizedTweet,
  ParentTweetContext,
  TweetContext,
  TweetMedia,
} from '@shared/types';
import { decodeSnowflakeTimestampMs } from './graphql-parser';

const STATUS_PATH_RE = /\/status\/(\d+)/;
const FOCAL_PATH_RE = /^\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const PERMALINK_RE = /\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const SINGLE_HANDLE_PATH_RE = /^\/([A-Za-z0-9_]{1,30})(?:\/)?$/;
const RESERVED_PATH_HANDLES = new Set([
  'home',
  'explore',
  'notifications',
  'messages',
  'search',
  'settings',
  'compose',
  'i',
  'hashtag',
  'lists',
  'bookmarks',
  'communities',
  'jobs',
  'intent',
  'tos',
  'privacy',
]);

const NON_PROFILE_PREFIXES = [
  '/settings',
  '/messages',
  '/notifications',
  '/explore',
  '/i/',
  '/compose',
  '/lists',
  '/bookmarks',
  '/communities',
  '/jobs',
];

function inferMimeTypeFromUrl(url: string): TweetMedia['mimeType'] {
  const lower = url.toLowerCase();
  if (lower.includes('format=png') || lower.endsWith('.png')) return 'image/png';
  if (lower.includes('format=webp') || lower.endsWith('.webp')) return 'image/webp';
  if (lower.includes('format=bmp') || lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

export interface FocalStatusInfo {
  tweetId: string;
  authorHandle: string;
}

export function getFocalStatusInfo(
  loc: Pick<Location, 'pathname'> = window.location,
): FocalStatusInfo | null {
  const match = loc.pathname.match(FOCAL_PATH_RE);
  if (match?.[1] && match[2]) {
    return { authorHandle: match[1], tweetId: match[2] };
  }
  const idMatch = loc.pathname.match(STATUS_PATH_RE);
  if (idMatch?.[1]) {
    return { authorHandle: '', tweetId: idMatch[1] };
  }
  return null;
}

export function getFocalStatusId(loc: Pick<Location, 'pathname'> = window.location): string | null {
  const match = loc.pathname.match(STATUS_PATH_RE);
  return match?.[1] ?? null;
}

/**
 * Detects the active X.com timeline context, supporting English, Chinese, and Japanese tab labels.
 */
export function detectTimelineContext(
  doc: Document = document,
  loc: Pick<Location, 'pathname'> = window.location,
): TweetContext {
  const pathname = (loc.pathname || '/').toLowerCase();

  if (STATUS_PATH_RE.test(pathname)) {
    return 'replies';
  }
  if (pathname === '/search' || pathname.startsWith('/search/')) {
    return 'search';
  }
  if (pathname === '/' || pathname === '/home' || pathname.startsWith('/home/')) {
    const selectedTab =
      doc.querySelector<HTMLElement>('[role="tablist"] [role="tab"][aria-selected="true"]') ??
      doc.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

    if (selectedTab) {
      const label = (selectedTab.textContent ?? '').trim().toLowerCase();
      if (
        label.includes('following') ||
        label.includes('正在关注') ||
        label.includes('关注中') ||
        label.includes('フォロー中')
      ) {
        return 'following';
      }
      if (
        label.includes('for you') ||
        label.includes('为你推荐') ||
        label.includes('推荐') ||
        label.includes('おすすめ')
      ) {
        return 'for_you';
      }

      // Positional fallback ONLY for unlabeled home tabs at idx 0/1.
      // Any pinned topic tab at idx >= 2 (e.g. 足球, 电影与电视, 游戏) or unrecognized topic label
      // MUST return 'unknown' so XPurify does not scan custom topic tabs as 'for_you'.
      const tablist = selectedTab.closest('[role="tablist"]');
      if (tablist) {
        const tabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'));
        const idx = tabs.indexOf(selectedTab);
        if (idx >= 2) return 'unknown';
        if (!label && idx === 0) return 'for_you';
        if (!label && idx === 1) return 'following';
      }
      return 'unknown';
    }
    return 'for_you';
  }

  if (NON_PROFILE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix))) {
    return 'unknown';
  }

  return 'profile';
}

export interface PermalinkInfo {
  tweetId: string;
  handle: string;
}

function resolveTweetSearchRoot(el: Element): Element {
  if (
    el.tagName === 'ARTICLE' &&
    el.parentElement &&
    el.parentElement.getAttribute('role') === 'article'
  ) {
    return el.parentElement;
  }
  return el;
}

function isInsideQuotedOrAttachments(node: Element, root: Element): boolean {
  const attachments = node.closest('[id$="-attachments"]');
  if (attachments && attachments !== root && root.contains(attachments)) {
    return true;
  }
  const quoteCard = node.closest('[data-testid="quoteTweet"]');
  if (quoteCard && quoteCard !== root && root.contains(quoteCard)) {
    return true;
  }
  return false;
}

function isInsideNestedQuoteArticle(node: Element, root: Element): boolean {
  const quoteCard = node.closest('[data-testid="quoteTweet"]');
  if (quoteCard && quoteCard !== root && root.contains(quoteCard)) {
    return true;
  }
  const nestedArt = node.closest('[id$="-attachments"] article');
  if (nestedArt && nestedArt !== root && root.contains(nestedArt)) {
    return true;
  }
  return false;
}

function parsePermalinkHref(href: string | null): PermalinkInfo | null {
  if (!href) return null;
  if (href.includes('/photo/') || href.includes('/video/') || href.includes('/analytics')) {
    return null;
  }
  const match = href.match(PERMALINK_RE);
  if (match?.[1] && match[2]) {
    return { handle: match[1], tweetId: match[2] };
  }
  return null;
}

/**
 * Extracts the tweet's own ID and author handle from either a 2026 XDS `div[role="article"]`
 * cell, its child `<article role="none">`, or a legacy `article[data-testid="tweet"]`.
 * Strictly ignores nested quoted tweet links inside `[id$="-attachments"]` or `quoteTweet`.
 */
export function extractTweetIdFromArticle(el: Element): PermalinkInfo | null {
  const root = resolveTweetSearchRoot(el);
  const statusLinks = root.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]');

  // Pass 1 (legacy): anchor containing <time> outside attachments/quote cards
  for (const link of statusLinks) {
    if (!link.querySelector('time')) continue;
    if (isInsideQuotedOrAttachments(link, root)) continue;
    const parsed = parsePermalinkHref(link.getAttribute('href'));
    if (parsed) return parsed;
  }

  // Pass 2 (2026 XDS): a[id$="-time"][href*="/status/"] outside attachments/quoted article
  for (const link of statusLinks) {
    const id = link.getAttribute('id') ?? '';
    if (!id.endsWith('-time')) continue;
    if (isInsideQuotedOrAttachments(link, root)) continue;
    const parsed = parsePermalinkHref(link.getAttribute('href'));
    if (parsed) return parsed;
  }

  // Pass 3 (2026 XDS overlay permalink): direct child <a href*="/status/"> on div[role="article"]
  if (root.getAttribute('role') === 'article') {
    for (const child of Array.from(root.children)) {
      if (child.tagName !== 'A') continue;
      const parsed = parsePermalinkHref(child.getAttribute('href'));
      if (parsed) return parsed;
    }
  }

  // Pass 4 (legacy fallback): non-quoted, non-attachment status link
  for (const link of statusLinks) {
    if (isInsideQuotedOrAttachments(link, root)) continue;
    const quoteContainer = link.closest('[data-testid="quoteTweet"], [role="link"]');
    if (quoteContainer && quoteContainer !== link && root.contains(quoteContainer)) {
      continue;
    }
    const parsed = parsePermalinkHref(link.getAttribute('href'));
    if (parsed) return parsed;
  }

  return null;
}

function extractTextWithEmoji(el: Element | null): string {
  if (!el) return '';
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const elem = node as Element;
      if (elem.tagName === 'IMG') {
        const alt = elem.getAttribute('alt');
        if (alt) parts.push(alt);
        return;
      }
      if (elem.tagName === 'BR') {
        parts.push('\n');
        return;
      }
      for (const child of elem.childNodes) {
        walk(child);
      }
    }
  };
  walk(el);
  return parts.join('').trim();
}

function findPrimaryElement(root: Element, selectors: string[]): Element | null {
  for (const sel of selectors) {
    const candidates = root.querySelectorAll(sel);
    for (const el of candidates) {
      if (isInsideQuotedOrAttachments(el, root)) continue;
      return el;
    }
  }
  return null;
}

function extractHandleFromUserNameBlock(root: Element): {
  handle: string;
  displayName: string;
  isBlueVerified: boolean;
} {
  const userNameBlock = findPrimaryElement(root, ['[data-testid="User-Name"]', '[id$="-author"]']);
  let handle = '';
  let displayName = '';
  let isBlueVerified = false;

  if (userNameBlock) {
    isBlueVerified = Boolean(
      userNameBlock.querySelector(
        '[data-testid="icon-verified"], use[href*="verified"], [aria-label*="认证"], [aria-label*="Verified"]',
      ),
    );

    if (!isBlueVerified) {
      const uses = userNameBlock.querySelectorAll('use');
      for (const u of uses) {
        const href =
          u.getAttribute('href') ?? u.getAttribute('xlink:href') ?? '';
        if (href.toLowerCase().includes('verified')) {
          isBlueVerified = true;
          break;
        }
      }
    }

    const spans = userNameBlock.querySelectorAll('span');
    for (const span of spans) {
      const txt = (span.textContent ?? '').trim();
      if (!txt) continue;
      if (!handle && txt.startsWith('@') && txt.length > 1 && !txt.includes(' ')) {
        handle = txt.slice(1);
      } else if (!displayName && !txt.startsWith('@') && txt !== '·') {
        displayName = txt;
      }
    }

    // 2026 XDS fallback: extract handle from profile link <a href="/handle"> and displayName from link text
    if (!handle || !displayName) {
      const links = userNameBlock.querySelectorAll<HTMLAnchorElement>('a[href]');
      for (const link of links) {
        const href = link.getAttribute('href') ?? '';
        const match = href.match(SINGLE_HANDLE_PATH_RE);
        if (match?.[1] && !RESERVED_PATH_HANDLES.has(match[1].toLowerCase())) {
          if (!handle) handle = match[1];
          const txt = (link.textContent ?? '').trim();
          if (!displayName && txt && !txt.startsWith('@')) {
            displayName = txt;
          }
        }
      }
    }
  }

  return { handle, displayName, isBlueVerified };
}

function extractMediaFromDom(root: Element): TweetMedia[] {
  const media: TweetMedia[] = [];
  const seen = new Set<string>();

  const pushMedia = (url: string, kind: MediaKind, altText?: string): void => {
    if (!url || !isAllowedTweetMediaUrl(url) || seen.has(url)) return;
    seen.add(url);
    media.push({
      id: `dom_media_${media.length}`,
      kind,
      url,
      mimeType: inferMimeTypeFromUrl(url),
      altText: altText || undefined,
    });
  };

  // Photos & video thumbnails served via allowed X media CDN hosts (exclude avatars & nested quoted tweets)
  const imgs = root.querySelectorAll<HTMLImageElement>('img[src]');
  for (const img of imgs) {
    if (img.closest('[data-testid="Tweet-User-Avatar"]')) continue;
    if (isInsideNestedQuoteArticle(img, root)) continue;
    const src = img.getAttribute('src') ?? '';
    if (!isAllowedTweetMediaUrl(src)) continue;
    if (src.includes('/profile_images/') || src.includes('/emoji/')) continue;

    if (src.includes('/media/')) {
      pushMedia(src, 'photo', img.getAttribute('alt') ?? undefined);
    } else if (
      src.includes('/ext_tw_video_thumb/') ||
      src.includes('/amplify_video_thumb/')
    ) {
      pushMedia(src, 'video_poster', img.getAttribute('alt') ?? undefined);
    } else if (src.includes('/tweet_video_thumb/')) {
      pushMedia(src, 'animated_gif_poster', img.getAttribute('alt') ?? undefined);
    }
  }

  // <video poster="...">
  const videos = root.querySelectorAll<HTMLVideoElement>('video[poster]');
  for (const video of videos) {
    if (isInsideNestedQuoteArticle(video, root)) continue;
    const poster = video.getAttribute('poster') ?? '';
    if (isAllowedTweetMediaUrl(poster)) {
      pushMedia(poster, 'video_poster');
    }
  }

  return media;
}

function extractUrlsAndHashtagsFromDom(
  root: Element,
  textContainer: Element | null,
): {
  expandedUrls: string[];
  hashtags: string[];
} {
  const urls = new Set<string>();
  const tags = new Set<string>();

  if (textContainer) {
    const links = textContainer.querySelectorAll<HTMLAnchorElement>('a[href]');
    for (const a of links) {
      const href = a.getAttribute('href') ?? '';
      const text = (a.textContent ?? '').trim();
      if (text.startsWith('#') && text.length > 1) {
        tags.add(text.slice(1));
        continue;
      }
      if (href.startsWith('http://') || href.startsWith('https://')) {
        if (href.includes('t.co/') && text && !text.startsWith('@') && text.includes('.')) {
          const cleaned = text.replace(/…$/, '');
          urls.add(cleaned.startsWith('http') ? cleaned : `https://${cleaned}`);
        } else if (!href.includes('x.com/hashtag/') && !href.includes('twitter.com/hashtag/')) {
          urls.add(href);
        }
      }
    }

    // Also extract plain-text #hashtags in case DOM text wasn't wrapped in <a>
    const rawText = textContainer.textContent ?? '';
    const tagRe = /(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff]+)/g;
    let m: RegExpExecArray | null = tagRe.exec(rawText);
    while (m) {
      if (m[1]) tags.add(m[1]);
      m = tagRe.exec(rawText);
    }
  }

  // Link preview card URLs (legacy & 2026 attachments outside nested quoted article)
  const cardLinks = root.querySelectorAll<HTMLAnchorElement>(
    '[data-testid="card.wrapper"] a[href^="http"], [id$="-attachments"] a[href^="http"]',
  );
  for (const cardLink of cardLinks) {
    if (isInsideNestedQuoteArticle(cardLink, root)) continue;
    const cardHref = cardLink.getAttribute('href');
    if (cardHref && !cardHref.includes('x.com/') && !cardHref.includes('twitter.com/')) {
      urls.add(cardHref);
    }
  }

  return {
    expandedUrls: Array.from(urls),
    hashtags: Array.from(tags),
  };
}

const PROMOTED_EXACT_LABELS = new Set([
  'ad',
  'promoted',
  '广告',
  '推广',
  'プロモーション',
]);

const PROMOTED_PHRASE_RE =
  /^来自\s+\S+\s*的广告$|^(?:ad\s+by|promoted\s+by)\b|^from\s+\S+\s*·?\s*ad$/i;

/**
 * Detects whether a mounted tweet DOM cell is an X Promoted Ad across BOTH:
 * - Feed promoted tweets (`[id$="-promoted"]`, `[data-testid="placementTracking"]`)
 * - 2026 XDS website/video-card ads whose disclosure renders inside `[id$="-attachments"]`
 *   (e.g. `<a><div>来自 sponsor.example 的广告</div></a>`), while strictly excluding nested quoted tweets.
 */
export function detectPromotedAdInDom(root: Element): boolean {
  if (root.querySelector('[id$="-promoted"]')) return true;
  if (root.querySelector('[data-testid="placementTracking"]')) return true;

  const candidates = root.querySelectorAll('a, span, div');
  for (const el of candidates) {
    if (el.childElementCount > 0) continue;
    if (el.closest('[data-xp-ui="true"]')) continue;
    if (el.closest('[id$="-text"], [data-testid="tweetText"]')) continue;
    if (isInsideNestedQuoteArticle(el, root)) continue;

    const raw = (el.textContent ?? '').trim();
    if (!raw || raw.length > 48) continue;
    const lower = raw.toLowerCase();
    if (PROMOTED_EXACT_LABELS.has(lower) || PROMOTED_PHRASE_RE.test(raw)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects whether a reply cell inside a nested conversation `<li>` (`[SUB x2]`)
 * was directly answered below by the Thread OP (`focalAuthorHandle`).
 */
export function detectRepliedByOpInDom(
  articleOrCell: Element,
  focalAuthorHandle: string | null,
  currentAuthorHandleLower?: string,
): boolean {
  if (!focalAuthorHandle) return false;
  const opLower = focalAuthorHandle.toLowerCase();
  if (currentAuthorHandleLower && currentAuthorHandleLower === opLower) {
    return false;
  }

  const cell =
    articleOrCell.getAttribute('role') === 'article'
      ? articleOrCell
      : articleOrCell.closest('div[role="article"], div[data-testid="cellInnerDiv"]') ??
        articleOrCell;

  const li = cell.closest('li');
  if (!li) return false;

  const siblings = Array.from(li.querySelectorAll<HTMLElement>('div[role="article"]')).filter(
    (el) => !el.parentElement?.closest('div[role="article"], [id$="-attachments"]'),
  );
  if (siblings.length < 2) return false;

  const idx = siblings.indexOf(cell as HTMLElement);
  if (idx < 0 || idx >= siblings.length - 1) return false;

  for (let i = idx + 1; i < siblings.length; i++) {
    const later = siblings[i];
    if (!later) continue;
    const laterPerm = extractTweetIdFromArticle(later);
    const laterBlock = extractHandleFromUserNameBlock(later);
    const laterHandle = (laterBlock.handle || laterPerm?.handle || '').toLowerCase();
    if (laterHandle === opLower) {
      return true;
    }
  }
  return false;
}

const GENERIC_NAV_H1_RE = /^(?:post|posts|conversation|home|x|帖子|主页|对话|探索|通知)$/i;

/**
 * Extracts the SSR-rendered focal root tweet on 2026 XDS `TweetDetail` pages (`/<handle>/status/<id>`),
 * where the focal post renders inside `<main> article` OUTSIDE `div[role="article"]` and
 * stores the original untranslated text in `main h1`.
 */
export function extractSsrFocalTweetContext(
  doc: Document = document,
  loc: Pick<Location, 'pathname'> = window.location,
): ParentTweetContext | null {
  const focalInfo = getFocalStatusInfo(loc);
  if (!focalInfo) return null;

  const mainEl = doc.querySelector('main') ?? doc.body;
  if (!mainEl) return null;

  // Prefer `<main> article` NOT inside `div[role="article"]` (2026 XDS SSR focal post)
  let focalArticle: Element | null = null;
  const mainArticles = mainEl.querySelectorAll('article');
  for (const art of mainArticles) {
    if (art.closest('div[role="article"]')) continue;
    if (art.closest('[id$="-attachments"], [data-testid="quoteTweet"]')) continue;
    focalArticle = art;
    break;
  }

  // Fallback for legacy DOM where focal tweet is an `article[data-testid="tweet"]` matching tweetId
  if (!focalArticle) {
    const legacyArticles = mainEl.querySelectorAll('article[data-testid="tweet"]');
    for (const art of legacyArticles) {
      const perm = extractTweetIdFromArticle(art);
      if (perm?.tweetId === focalInfo.tweetId) {
        focalArticle = art;
        break;
      }
    }
  }

  // Extract focal original text: prefer `main h1` (original untranslated text in 2026 XDS),
  // falling back to `[id$="-text"]` / `[data-testid="tweetText"]` inside focalArticle.
  let text = '';
  const h1Candidates = Array.from(
    (focalArticle ?? mainEl).querySelectorAll('h1'),
  );
  if (focalArticle && h1Candidates.length === 0) {
    h1Candidates.push(...Array.from(mainEl.querySelectorAll('h1')));
  }
  for (const h1 of h1Candidates) {
    if (h1.closest('div[role="article"], [id$="-attachments"], [data-testid="quoteTweet"]')) {
      continue;
    }
    const candidateText = extractTextWithEmoji(h1);
    if (candidateText && !GENERIC_NAV_H1_RE.test(candidateText)) {
      text = candidateText;
      break;
    }
  }

  const textEl = focalArticle
    ? findPrimaryElement(focalArticle, ['[id$="-text"]', '[data-testid="tweetText"]'])
    : null;
  if (!text && textEl) {
    text = extractTextWithEmoji(textEl);
  }

  if (!focalArticle && !text) return null;

  const authorBlock = focalArticle
    ? extractHandleFromUserNameBlock(focalArticle)
    : { handle: '', displayName: '', isBlueVerified: false };
  const authorHandle = focalInfo.authorHandle || authorBlock.handle;
  const authorDisplayName = authorBlock.displayName || authorHandle || undefined;

  const timeEl = focalArticle
    ? (findPrimaryElement(focalArticle, ['time[datetime]']) as HTMLTimeElement | null)
    : null;
  const rawCreatedAt = timeEl?.getAttribute('datetime') ?? undefined;
  const parsedMs = rawCreatedAt ? Date.parse(rawCreatedAt) : NaN;
  const createdAtMs = Number.isFinite(parsedMs)
    ? parsedMs
    : decodeSnowflakeTimestampMs(focalInfo.tweetId);
  const createdAt =
    rawCreatedAt ?? (createdAtMs !== undefined ? new Date(createdAtMs).toISOString() : undefined);

  const media = focalArticle ? extractMediaFromDom(focalArticle) : [];
  const { expandedUrls } = focalArticle
    ? extractUrlsAndHashtagsFromDom(focalArticle, textEl)
    : { expandedUrls: [] };

  return {
    tweetId: focalInfo.tweetId,
    authorHandle,
    authorDisplayName,
    text,
    createdAt,
    createdAtMs,
    media: media.length > 0 ? media : undefined,
    expandedUrls: expandedUrls.length > 0 ? expandedUrls : undefined,
  };
}

/**
 * Fallback tweet extraction directly from a mounted 2026 XDS `div[role="article"]` /
 * `<article role="none">` or legacy `article[data-testid="tweet"]` element.
 */
export function extractTweetFromDom(
  articleOrCell: Element,
  context: TweetContext,
  focalStatusId: string | null = null,
  nowMs = Date.now(),
  focalAuthorHandle: string | null = null,
): NormalizedTweet | null {
  const root = resolveTweetSearchRoot(articleOrCell);
  const permalink = extractTweetIdFromArticle(root);
  if (!permalink) return null;

  const userBlock = extractHandleFromUserNameBlock(root);
  const handle = userBlock.handle || permalink.handle;
  const handleLower = handle.toLowerCase();
  const displayName = userBlock.displayName || handle;

  const avatarImg = findPrimaryElement(root, [
    '[data-testid="Tweet-User-Avatar"] img[src]',
    'img[src*="/profile_images/"]',
  ]) as HTMLImageElement | null;

  const textEl = findPrimaryElement(root, ['[data-testid="tweetText"]', '[id$="-text"]']);
  const text = extractTextWithEmoji(textEl);

  const timeEl = findPrimaryElement(root, ['time[datetime]']) as HTMLTimeElement | null;
  const rawCreatedAt = timeEl?.getAttribute('datetime') ?? undefined;
  const parsedMs = rawCreatedAt ? Date.parse(rawCreatedAt) : NaN;
  const createdAtMs = Number.isFinite(parsedMs)
    ? parsedMs
    : decodeSnowflakeTimestampMs(permalink.tweetId);
  const createdAt =
    rawCreatedAt ?? (createdAtMs !== undefined ? new Date(createdAtMs).toISOString() : undefined);

  const media = extractMediaFromDom(root);
  const { expandedUrls, hashtags } = extractUrlsAndHashtagsFromDom(root, textEl);
  const isPromoted = detectPromotedAdInDom(root);

  const socialEl = findPrimaryElement(root, ['[data-testid="socialContext"]', '[id$="-social"]']);
  const socialContextText = (socialEl?.textContent ?? '').toLowerCase();
  const isRetweet =
    socialContextText.includes('reposted') ||
    socialContextText.includes('retweeted') ||
    socialContextText.includes('已转帖') ||
    socialContextText.includes('转推');

  const isFocal = Boolean(focalStatusId && permalink.tweetId === focalStatusId);
  const isOpByPath =
    context === 'replies' &&
    Boolean(focalAuthorHandle) &&
    handleLower === focalAuthorHandle!.toLowerCase();

  const repliedByOp =
    context === 'replies' && !isFocal && !isOpByPath
      ? detectRepliedByOpInDom(root, focalAuthorHandle, handleLower)
      : false;

  const hasReplyHeader = Boolean(
    Array.from(root.querySelectorAll('div, span')).some((d) => {
      if (isInsideQuotedOrAttachments(d, root)) return false;
      const txt = (d.textContent ?? '').trim();
      return (
        txt.length > 0 &&
        txt.length < 80 &&
        (txt.startsWith('Replying to @') || txt.startsWith('回复 @'))
      );
    }),
  );
  const isReply = !isFocal && (hasReplyHeader || context === 'replies');

  const author: NormalizedAuthor = {
    userId: '',
    handle,
    handleLower,
    displayName,
    avatarUrl: avatarImg?.getAttribute('src') ?? undefined,
    isBlueVerified: userBlock.isBlueVerified,
    viewerFollowing: false,
    viewerFollowedBy: false,
    viewerBlocking: false,
    viewerMuting: false,
  };

  return {
    tweetId: permalink.tweetId,
    context,
    text,
    createdAt,
    createdAtMs,
    author,
    isReply,
    isRetweet,
    isQuote: Boolean(root.querySelector('[data-testid="quoteTweet"], [id$="-attachments"] article')),
    isPromoted: isPromoted || undefined,
    repliedByOp: repliedByOp || undefined,
    isThreadOp: isFocal || isOpByPath ? true : undefined,
    media,
    expandedUrls,
    hashtags,
    source: 'dom',
    capturedAt: nowMs,
  };
}

/**
 * Merges a GraphQL tweet record (preferred) with DOM fallback fields.
 */
export function mergeGraphQLAndDom(
  gqlTweet: NormalizedTweet | undefined,
  domTweet: NormalizedTweet | null,
  currentContext: TweetContext,
  focalContext?: ParentTweetContext,
  focalAuthorHandle?: string | null,
): NormalizedTweet | null {
  if (!gqlTweet && !domTweet) return null;

  const base: NormalizedTweet = gqlTweet
    ? {
        ...gqlTweet,
        context: currentContext !== 'unknown' ? currentContext : gqlTweet.context,
        text: gqlTweet.text || domTweet?.text || '',
        createdAt: gqlTweet.createdAt ?? domTweet?.createdAt,
        createdAtMs: gqlTweet.createdAtMs ?? domTweet?.createdAtMs,
        isPromoted: gqlTweet.isPromoted || domTweet?.isPromoted || undefined,
        repliedByOp: gqlTweet.repliedByOp || domTweet?.repliedByOp || undefined,
        media: gqlTweet.media.length > 0 ? gqlTweet.media : domTweet?.media ?? [],
        expandedUrls:
          gqlTweet.expandedUrls.length > 0
            ? gqlTweet.expandedUrls
            : domTweet?.expandedUrls ?? [],
      }
    : { ...(domTweet as NormalizedTweet), context: currentContext };

  const effectiveOpHandle = (focalContext?.authorHandle || focalAuthorHandle || '').toLowerCase();

  // Attach focal parent context on TweetDetail reply views if missing
  if (
    currentContext === 'replies' &&
    focalContext &&
    base.tweetId !== focalContext.tweetId
  ) {
    if (!base.parentTweet) {
      base.parentTweet = focalContext;
    }
    // Never clamp negative deltas to 0s!
    if (
      base.replyLatencySec === undefined &&
      base.createdAtMs !== undefined &&
      base.parentTweet.createdAtMs !== undefined &&
      base.createdAtMs >= base.parentTweet.createdAtMs
    ) {
      base.replyLatencySec = Math.round((base.createdAtMs - base.parentTweet.createdAtMs) / 1000);
    }
  } else if (focalContext && base.tweetId === focalContext.tweetId) {
    base.isThreadOp = true;
  }

  // Protect root thread OP replies even when focal post was SSR-rendered
  if (
    currentContext === 'replies' &&
    base.isThreadOp === undefined &&
    effectiveOpHandle &&
    base.author.handleLower === effectiveOpHandle
  ) {
    base.isThreadOp = true;
  }

  return base;
}

export interface TrackedTweetCell {
  cell: HTMLElement;
  article: HTMLElement;
  tweetId: string;
  isVisible: boolean;
}

export interface TweetDomTrackerCallbacks {
  onTweetMounted: (entry: TrackedTweetCell) => void;
  onCellRecycled: (
    cell: HTMLElement,
    article: HTMLElement,
    previousTweetId: string,
    nextTweetId: string,
  ) => void;
  onTweetVisible: (entry: TrackedTweetCell) => void;
  onContextChange: (nextContext: TweetContext, prevContext: TweetContext) => void;
}

function findDirectChildArticle(cell: HTMLElement): HTMLElement | null {
  for (const child of Array.from(cell.children)) {
    if (child.tagName === 'ARTICLE') {
      return child as HTMLElement;
    }
  }
  const articles = cell.querySelectorAll<HTMLElement>('article');
  for (const art of articles) {
    if (isInsideQuotedOrAttachments(art, cell)) continue;
    return art;
  }
  return null;
}

/**
 * Discovers all top-level tweet `{ cell, article }` pairs in the document across BOTH:
 * - Legacy X DOM (`div[data-testid="cellInnerDiv"]` + `article[data-testid="tweet"]`)
 * - Live 2026 XDS DOM (`div[role="article"]` + direct child `article[role="none"]`)
 * Strictly excludes nested quoted `<article>` elements inside `[id$="-attachments"]`.
 */
export function discoverTweetCells(
  doc: Document,
): Array<{ cell: HTMLElement; article: HTMLElement }> {
  const pairs: Array<{ cell: HTMLElement; article: HTMLElement }> = [];
  const seenCells = new Set<HTMLElement>();

  // 1. Legacy data-testid tweets
  const legacyArticles = doc.querySelectorAll<HTMLElement>('article[data-testid="tweet"]');
  for (const article of legacyArticles) {
    const cell = article.closest<HTMLElement>('div[data-testid="cellInnerDiv"]');
    if (!cell || seenCells.has(cell)) continue;
    seenCells.add(cell);
    pairs.push({ cell, article });
  }

  // 2. Live 2026 XDS tweets: top-level div[role="article"] -> direct child <article>
  const xdsCells = doc.querySelectorAll<HTMLElement>('div[role="article"]');
  for (const cell of xdsCells) {
    if (seenCells.has(cell)) continue;
    // Never treat a div[role="article"] nested inside another div[role="article"] or attachments as top-level
    const parentArticle = cell.parentElement?.closest('div[role="article"], [id$="-attachments"]');
    if (parentArticle) continue;

    const innerArticle = findDirectChildArticle(cell);
    if (!innerArticle) continue;
    seenCells.add(cell);
    pairs.push({ cell, article: innerArticle });
  }

  return pairs;
}

/**
 * Tracks tweet cells across X's virtualized timeline (both 2026 XDS and legacy DOM)
 * using rAF-debounced MutationObserver and IntersectionObserver.
 */
export class TweetDomTracker {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly callbacks: TweetDomTrackerCallbacks;

  private mutationObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private rafScheduled = false;
  private routePollTimer: number | null = null;
  private currentContext: TweetContext;
  private lastPathname: string;
  private mountedCells = new Map<HTMLElement, TrackedTweetCell>();
  private observedCells = new WeakSet<HTMLElement>();
  private running = false;

  constructor(callbacks: TweetDomTrackerCallbacks, doc: Document = document, win: Window = window) {
    this.doc = doc;
    this.win = win;
    this.callbacks = callbacks;
    this.currentContext = detectTimelineContext(doc, win.location);
    this.lastPathname = win.location.pathname;
  }

  public getContext(): TweetContext {
    return this.currentContext;
  }

  public getMountedCells(): TrackedTweetCell[] {
    const active: TrackedTweetCell[] = [];
    for (const [cell, entry] of this.mountedCells) {
      if (!cell.isConnected || !entry.article.isConnected) {
        this.mountedCells.delete(cell);
        continue;
      }
      active.push(entry);
    }
    return active;
  }

  public findMountedByTweetId(tweetId: string): TrackedTweetCell | undefined {
    for (const entry of this.getMountedCells()) {
      if (entry.tweetId === tweetId) return entry;
    }
    return undefined;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;

    const IntersectionObsCtor = (this.win as Window & typeof globalThis).IntersectionObserver;
    if (typeof IntersectionObsCtor === 'function') {
      this.intersectionObserver = new IntersectionObsCtor(
        (entries: IntersectionObserverEntry[]) => {
          for (const ioEntry of entries) {
            const cell = ioEntry.target as HTMLElement;
            const tracked = this.mountedCells.get(cell);
            if (!tracked) continue;
            tracked.isVisible = ioEntry.isIntersecting;
            if (ioEntry.isIntersecting) {
              this.callbacks.onTweetVisible(tracked);
            }
          }
        },
        { rootMargin: '400px 0px 400px 0px', threshold: 0.01 },
      );
    }

    const startObserving = (): void => {
      if (!this.running) return;
      const target = this.doc.body ?? this.doc.documentElement;
      if (!target) return;

      this.mutationObserver = new MutationObserver(() => {
        this.scheduleScan();
      });
      this.mutationObserver.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-selected'],
      });

      this.scanNow();
    };

    if (this.doc.body) {
      startObserving();
    } else {
      this.doc.addEventListener('DOMContentLoaded', startObserving, { once: true });
    }

    // SPA navigation detector (pushState/popstate/tab switches)
    this.routePollTimer = this.win.setInterval(() => {
      this.checkContextChange();
    }, 450);
  }

  public stop(): void {
    this.running = false;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    if (this.routePollTimer !== null) {
      this.win.clearInterval(this.routePollTimer);
      this.routePollTimer = null;
    }
    this.mountedCells.clear();
  }

  public scheduleScan(): void {
    if (!this.running || this.rafScheduled) return;
    this.rafScheduled = true;

    const run = (): void => {
      this.rafScheduled = false;
      if (!this.running) return;
      this.checkContextChange();
      this.scanNow();
    };

    if (typeof this.win.requestAnimationFrame === 'function') {
      this.win.requestAnimationFrame(run);
    } else {
      this.win.setTimeout(run, 16);
    }
  }

  public checkContextChange(): void {
    const nextPath = this.win.location.pathname;
    const nextCtx = detectTimelineContext(this.doc, this.win.location);
    if (nextCtx !== this.currentContext || nextPath !== this.lastPathname) {
      const prevCtx = this.currentContext;
      this.currentContext = nextCtx;
      this.lastPathname = nextPath;
      if (nextCtx !== prevCtx) {
        this.callbacks.onContextChange(nextCtx, prevCtx);
      }
    }
  }

  public scanNow(): void {
    // Cleanup disconnected entries
    for (const [cell, entry] of this.mountedCells) {
      if (!cell.isConnected || !entry.article.isConnected) {
        this.intersectionObserver?.unobserve(cell);
        this.mountedCells.delete(cell);
      }
    }

    const pairs = discoverTweetCells(this.doc);
    for (const { cell, article } of pairs) {
      const permalink = extractTweetIdFromArticle(cell);
      if (!permalink) continue;

      const { tweetId } = permalink;
      const prevTweetId = cell.dataset.xpTweetId;
      const existing = this.mountedCells.get(cell);

      if (prevTweetId && prevTweetId !== tweetId) {
        // X virtualizer recycled this cell for a different tweet!
        cell.dataset.xpTweetId = tweetId;
        article.dataset.xpTweetId = tweetId;
        const nextEntry: TrackedTweetCell = {
          cell,
          article,
          tweetId,
          isVisible: existing?.isVisible ?? true,
        };
        this.mountedCells.set(cell, nextEntry);
        this.callbacks.onCellRecycled(cell, article, prevTweetId, tweetId);
        this.callbacks.onTweetMounted(nextEntry);
        if (nextEntry.isVisible) {
          this.callbacks.onTweetVisible(nextEntry);
        }
        continue;
      }

      if (existing && existing.tweetId === tweetId && existing.article === article) {
        continue;
      }

      cell.dataset.xpTweetId = tweetId;
      article.dataset.xpTweetId = tweetId;

      const isVisible = !this.intersectionObserver;
      const entry: TrackedTweetCell = {
        cell,
        article,
        tweetId,
        isVisible,
      };
      this.mountedCells.set(cell, entry);

      if (this.intersectionObserver && !this.observedCells.has(cell)) {
        this.observedCells.add(cell);
        this.intersectionObserver.observe(cell);
      }

      this.callbacks.onTweetMounted(entry);
      if (isVisible) {
        this.callbacks.onTweetVisible(entry);
      }
    }
  }
}
