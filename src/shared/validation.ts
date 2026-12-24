import type {
  MediaKind,
  NormalizedAuthor,
  NormalizedTweet,
  ParentTweetContext,
  TweetContext,
  TweetMedia,
  TweetMetrics,
} from './types';

// ============================================================================
// Security Validation Helpers for Untrusted MAIN-World Bridge & Media URLs
// ============================================================================

export const ALLOWED_TWITTER_MEDIA_HOSTS = new Set<string>([
  'pbs.twimg.com',
  'video.twimg.com',
  'abs.twimg.com',
]);

export const ALLOWED_X_ALERT_HOSTS = new Set<string>([
  'x.com',
  'api.x.com',
  'twitter.com',
  'api.twitter.com',
]);

const VALID_TWEET_CONTEXTS = new Set<TweetContext>([
  'for_you',
  'following',
  'replies',
  'search',
  'profile',
  'unknown',
]);

const VALID_MEDIA_KINDS = new Set<MediaKind>([
  'photo',
  'video_poster',
  'animated_gif_poster',
]);

const VALID_MEDIA_MIME_TYPES = new Set<NonNullable<TweetMedia['mimeType']>>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
]);

const NUMERIC_ID_RE = /^\d{1,25}$/;
const HANDLE_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const MAX_URL_LENGTH = 2048;
const MAX_TWEET_TEXT_LENGTH = 30_000;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_BIO_LENGTH = 2000;
const MAX_ALT_TEXT_LENGTH = 1500;
const MAX_MEDIA_PER_TWEET = 10;
const MAX_URLS_PER_TWEET = 30;
const MAX_HASHTAGS_PER_TWEET = 50;
const MAX_BRIDGED_BATCH_SIZE = 250;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Validates that a URL is an HTTPS URL pointing strictly to an allowlisted
 * Twitter/X media CDN host (`pbs.twimg.com`, `video.twimg.com`, `abs.twimg.com`),
 * with no embedded credentials or non-standard port.
 */
export function isAllowedTwitterMediaUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.port !== '') return false;
    return ALLOWED_TWITTER_MEDIA_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Validates that an HTTP alert URL is an HTTPS URL on `x.com`, `api.x.com`,
 * `twitter.com`, or `api.twitter.com` with no embedded credentials or non-standard port.
 */
export function isAllowedXAlertUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.port !== '') return false;
    if (!ALLOWED_X_ALERT_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname.startsWith('/') && parsed.pathname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Strips control characters, collapses excessive whitespace, and caps length
 * for untrusted alert/circuit-breaker reason strings before storage or audit logging.
 */
export function sanitizeAlertReason(reason: unknown, maxLength = 200): string {
  if (typeof reason !== 'string') {
    return 'X API 风控告警';
  }
  const cleaned = reason
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return 'X API 风控告警';
  }
  return cleaned.slice(0, Math.max(1, maxLength));
}

function validateMediaArray(raw: unknown): TweetMedia[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_MEDIA_PER_TWEET) return null;
  const result: TweetMedia[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 128) return null;
    if (typeof item.kind !== 'string' || !VALID_MEDIA_KINDS.has(item.kind as MediaKind)) return null;
    if (!isAllowedTwitterMediaUrl(item.url)) return null;

    let mimeType: TweetMedia['mimeType'];
    if (item.mimeType !== undefined) {
      if (
        typeof item.mimeType !== 'string' ||
        !VALID_MEDIA_MIME_TYPES.has(item.mimeType as NonNullable<TweetMedia['mimeType']>)
      ) {
        return null;
      }
      mimeType = item.mimeType as NonNullable<TweetMedia['mimeType']>;
    }

    let altText: string | undefined;
    if (item.altText !== undefined) {
      if (typeof item.altText !== 'string' || item.altText.length > MAX_ALT_TEXT_LENGTH) return null;
      altText = item.altText;
    }

    let width: number | undefined;
    if (item.width !== undefined) {
      if (!isNonNegativeFiniteNumber(item.width)) return null;
      width = item.width;
    }

    let height: number | undefined;
    if (item.height !== undefined) {
      if (!isNonNegativeFiniteNumber(item.height)) return null;
      height = item.height;
    }

    result.push({
      id: item.id,
      kind: item.kind as MediaKind,
      url: item.url,
      ...(mimeType !== undefined ? { mimeType } : {}),
      ...(altText !== undefined ? { altText } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    });
  }
  return result;
}

function validateStringArray(
  raw: unknown,
  maxItems: number,
  maxItemLength: number,
): string[] | null {
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.length > maxItemLength) return null;
    out.push(item);
  }
  return out;
}

function validateAuthor(raw: unknown): NormalizedAuthor | null {
  if (!isPlainObject(raw)) return null;

  if (typeof raw.userId !== 'string') return null;
  if (raw.userId !== '' && !NUMERIC_ID_RE.test(raw.userId)) return null;

  if (typeof raw.handle !== 'string' || !HANDLE_RE.test(raw.handle)) return null;
  const expectedLower = raw.handle.toLowerCase();
  if (typeof raw.handleLower !== 'string' || raw.handleLower.toLowerCase() !== expectedLower) {
    return null;
  }

  if (typeof raw.displayName !== 'string' || raw.displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    return null;
  }

  if (
    typeof raw.isBlueVerified !== 'boolean' ||
    typeof raw.viewerFollowing !== 'boolean' ||
    typeof raw.viewerFollowedBy !== 'boolean' ||
    typeof raw.viewerBlocking !== 'boolean' ||
    typeof raw.viewerMuting !== 'boolean'
  ) {
    return null;
  }

  let avatarUrl: string | undefined;
  if (raw.avatarUrl !== undefined && raw.avatarUrl !== '') {
    if (!isAllowedTwitterMediaUrl(raw.avatarUrl)) return null;
    avatarUrl = raw.avatarUrl;
  }

  let bio: string | undefined;
  if (raw.bio !== undefined) {
    if (typeof raw.bio !== 'string' || raw.bio.length > MAX_BIO_LENGTH) return null;
    bio = raw.bio;
  }

  let createdAt: string | undefined;
  if (raw.createdAt !== undefined) {
    if (typeof raw.createdAt !== 'string' || raw.createdAt.length > 100) return null;
    createdAt = raw.createdAt;
  }

  let accountAgeDays: number | undefined;
  if (raw.accountAgeDays !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.accountAgeDays)) return null;
    accountAgeDays = raw.accountAgeDays;
  }

  let followersCount: number | undefined;
  if (raw.followersCount !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.followersCount)) return null;
    followersCount = raw.followersCount;
  }

  let followingCount: number | undefined;
  if (raw.followingCount !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.followingCount)) return null;
    followingCount = raw.followingCount;
  }

  let tweetCount: number | undefined;
  if (raw.tweetCount !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.tweetCount)) return null;
    tweetCount = raw.tweetCount;
  }

  let isLegacyVerified: boolean | undefined;
  if (raw.isLegacyVerified !== undefined) {
    if (typeof raw.isLegacyVerified !== 'boolean') return null;
    isLegacyVerified = raw.isLegacyVerified;
  }

  return {
    userId: raw.userId,
    handle: raw.handle,
    handleLower: expectedLower,
    displayName: raw.displayName,
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    ...(bio !== undefined ? { bio } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(accountAgeDays !== undefined ? { accountAgeDays } : {}),
    ...(followersCount !== undefined ? { followersCount } : {}),
    ...(followingCount !== undefined ? { followingCount } : {}),
    ...(tweetCount !== undefined ? { tweetCount } : {}),
    isBlueVerified: raw.isBlueVerified,
    ...(isLegacyVerified !== undefined ? { isLegacyVerified } : {}),
    viewerFollowing: raw.viewerFollowing,
    viewerFollowedBy: raw.viewerFollowedBy,
    viewerBlocking: raw.viewerBlocking,
    viewerMuting: raw.viewerMuting,
  };
}

function validateParentContext(raw: unknown): ParentTweetContext | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.tweetId !== 'string' || !NUMERIC_ID_RE.test(raw.tweetId)) return null;
  if (typeof raw.authorHandle !== 'string' || !HANDLE_RE.test(raw.authorHandle)) return null;
  if (typeof raw.text !== 'string' || raw.text.length > MAX_TWEET_TEXT_LENGTH) return null;

  let authorDisplayName: string | undefined;
  if (raw.authorDisplayName !== undefined) {
    if (
      typeof raw.authorDisplayName !== 'string' ||
      raw.authorDisplayName.length > MAX_DISPLAY_NAME_LENGTH
    ) {
      return null;
    }
    authorDisplayName = raw.authorDisplayName;
  }

  let authorUserId: string | undefined;
  if (raw.authorUserId !== undefined && raw.authorUserId !== '') {
    if (typeof raw.authorUserId !== 'string' || !NUMERIC_ID_RE.test(raw.authorUserId)) return null;
    authorUserId = raw.authorUserId;
  }

  let createdAt: string | undefined;
  if (raw.createdAt !== undefined) {
    if (typeof raw.createdAt !== 'string' || raw.createdAt.length > 100) return null;
    createdAt = raw.createdAt;
  }

  let createdAtMs: number | undefined;
  if (raw.createdAtMs !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.createdAtMs)) return null;
    createdAtMs = raw.createdAtMs;
  }

  let media: TweetMedia[] | undefined;
  if (raw.media !== undefined) {
    const validated = validateMediaArray(raw.media);
    if (!validated) return null;
    media = validated;
  }

  let expandedUrls: string[] | undefined;
  if (raw.expandedUrls !== undefined) {
    const validated = validateStringArray(raw.expandedUrls, MAX_URLS_PER_TWEET, MAX_URL_LENGTH);
    if (!validated) return null;
    expandedUrls = validated;
  }

  return {
    tweetId: raw.tweetId,
    authorHandle: raw.authorHandle,
    ...(authorDisplayName !== undefined ? { authorDisplayName } : {}),
    ...(authorUserId !== undefined ? { authorUserId } : {}),
    text: raw.text,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    ...(media !== undefined ? { media } : {}),
    ...(expandedUrls !== undefined ? { expandedUrls } : {}),
  };
}

function validateMetrics(raw: unknown): TweetMetrics | null {
  if (!isPlainObject(raw)) return null;
  const out: TweetMetrics = {};
  const keys: Array<keyof TweetMetrics> = [
    'replyCount',
    'retweetCount',
    'likeCount',
    'quoteCount',
    'bookmarkCount',
    'viewCount',
  ];
  for (const key of keys) {
    if (raw[key] !== undefined) {
      if (!isNonNegativeFiniteNumber(raw[key])) return null;
      out[key] = raw[key];
    }
  }
  return out;
}

/**
 * Strictly validates an untrusted tweet object received over the MAIN->ISOLATED
 * bridge (`XP_GQL_TWEETS`). Returns a sanitized `NormalizedTweet` or `null` if
 * any required field, author field, or `media[].url` is malformed or outside
 * the HTTPS Twitter media host allowlist.
 */
export function validateBridgedTweet(raw: unknown): NormalizedTweet | null {
  if (!isPlainObject(raw)) return null;

  if (typeof raw.tweetId !== 'string' || !NUMERIC_ID_RE.test(raw.tweetId)) return null;
  if (typeof raw.context !== 'string' || !VALID_TWEET_CONTEXTS.has(raw.context as TweetContext)) {
    return null;
  }
  if (typeof raw.text !== 'string' || raw.text.length > MAX_TWEET_TEXT_LENGTH) return null;

  const author = validateAuthor(raw.author);
  if (!author) return null;

  if (
    typeof raw.isReply !== 'boolean' ||
    typeof raw.isRetweet !== 'boolean' ||
    typeof raw.isQuote !== 'boolean'
  ) {
    return null;
  }

  const media = validateMediaArray(raw.media);
  if (!media) return null;

  const expandedUrls = validateStringArray(raw.expandedUrls, MAX_URLS_PER_TWEET, MAX_URL_LENGTH);
  if (!expandedUrls) return null;

  const hashtags = validateStringArray(raw.hashtags, MAX_HASHTAGS_PER_TWEET, 128);
  if (!hashtags) return null;

  if (raw.source !== 'graphql') return null;
  if (typeof raw.capturedAt !== 'number' || !Number.isFinite(raw.capturedAt) || raw.capturedAt <= 0) {
    return null;
  }

  let lang: string | undefined;
  if (raw.lang !== undefined) {
    if (typeof raw.lang !== 'string' || raw.lang.length > 32) return null;
    lang = raw.lang;
  }

  let createdAt: string | undefined;
  if (raw.createdAt !== undefined) {
    if (typeof raw.createdAt !== 'string' || raw.createdAt.length > 100) return null;
    createdAt = raw.createdAt;
  }

  let createdAtMs: number | undefined;
  if (raw.createdAtMs !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.createdAtMs)) return null;
    createdAtMs = raw.createdAtMs;
  }

  let isPromoted: boolean | undefined;
  if (raw.isPromoted !== undefined) {
    if (typeof raw.isPromoted !== 'boolean') return null;
    isPromoted = raw.isPromoted;
  }

  let repliedByOp: boolean | undefined;
  if (raw.repliedByOp !== undefined) {
    if (typeof raw.repliedByOp !== 'boolean') return null;
    repliedByOp = raw.repliedByOp;
  }

  let retweetedByHandle: string | undefined;
  if (raw.retweetedByHandle !== undefined) {
    if (typeof raw.retweetedByHandle !== 'string' || !HANDLE_RE.test(raw.retweetedByHandle)) {
      return null;
    }
    retweetedByHandle = raw.retweetedByHandle;
  }

  let isThreadOp: boolean | undefined;
  if (raw.isThreadOp !== undefined) {
    if (typeof raw.isThreadOp !== 'boolean') return null;
    isThreadOp = raw.isThreadOp;
  }

  let conversationId: string | undefined;
  if (raw.conversationId !== undefined) {
    if (typeof raw.conversationId !== 'string' || !NUMERIC_ID_RE.test(raw.conversationId)) {
      return null;
    }
    conversationId = raw.conversationId;
  }

  let inReplyToStatusId: string | undefined;
  if (raw.inReplyToStatusId !== undefined) {
    if (typeof raw.inReplyToStatusId !== 'string' || !NUMERIC_ID_RE.test(raw.inReplyToStatusId)) {
      return null;
    }
    inReplyToStatusId = raw.inReplyToStatusId;
  }

  let inReplyToScreenName: string | undefined;
  if (raw.inReplyToScreenName !== undefined) {
    if (
      typeof raw.inReplyToScreenName !== 'string' ||
      !HANDLE_RE.test(raw.inReplyToScreenName)
    ) {
      return null;
    }
    inReplyToScreenName = raw.inReplyToScreenName;
  }

  let replyLatencySec: number | undefined;
  if (raw.replyLatencySec !== undefined) {
    if (typeof raw.replyLatencySec !== 'number' || !Number.isFinite(raw.replyLatencySec)) {
      return null;
    }
    replyLatencySec = raw.replyLatencySec;
  }

  let parentTweet: ParentTweetContext | undefined;
  if (raw.parentTweet !== undefined) {
    const validated = validateParentContext(raw.parentTweet);
    if (!validated) return null;
    parentTweet = validated;
  }

  let quotedTweet: ParentTweetContext | undefined;
  if (raw.quotedTweet !== undefined) {
    const validated = validateParentContext(raw.quotedTweet);
    if (!validated) return null;
    quotedTweet = validated;
  }

  let metrics: TweetMetrics | undefined;
  if (raw.metrics !== undefined) {
    const validated = validateMetrics(raw.metrics);
    if (!validated) return null;
    metrics = validated;
  }

  let feedbackMetadata: string | undefined;
  if (raw.feedbackMetadata !== undefined) {
    if (typeof raw.feedbackMetadata !== 'string' || raw.feedbackMetadata.length > 2048) {
      return null;
    }
    feedbackMetadata = raw.feedbackMetadata;
  }

  return {
    tweetId: raw.tweetId,
    context: raw.context as TweetContext,
    text: raw.text,
    ...(lang !== undefined ? { lang } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    author,
    isReply: raw.isReply,
    isRetweet: raw.isRetweet,
    isQuote: raw.isQuote,
    ...(isPromoted !== undefined ? { isPromoted } : {}),
    ...(repliedByOp !== undefined ? { repliedByOp } : {}),
    ...(retweetedByHandle !== undefined ? { retweetedByHandle } : {}),
    ...(isThreadOp !== undefined ? { isThreadOp } : {}),
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(inReplyToStatusId !== undefined ? { inReplyToStatusId } : {}),
    ...(inReplyToScreenName !== undefined ? { inReplyToScreenName } : {}),
    ...(replyLatencySec !== undefined ? { replyLatencySec } : {}),
    ...(parentTweet !== undefined ? { parentTweet } : {}),
    ...(quotedTweet !== undefined ? { quotedTweet } : {}),
    media,
    expandedUrls,
    hashtags,
    ...(metrics !== undefined ? { metrics } : {}),
    ...(feedbackMetadata !== undefined ? { feedbackMetadata } : {}),
    source: 'graphql',
    capturedAt: raw.capturedAt,
  };
}

export function validateBridgedTweetBatch(rawTweets: unknown): NormalizedTweet[] {
  if (!Array.isArray(rawTweets)) return [];
  const limit = Math.min(rawTweets.length, MAX_BRIDGED_BATCH_SIZE);
  const validated: NormalizedTweet[] = [];
  for (let i = 0; i < limit; i++) {
    const tweet = validateBridgedTweet(rawTweets[i]);
    if (tweet) {
      validated.push(tweet);
    }
  }
  return validated;
}
