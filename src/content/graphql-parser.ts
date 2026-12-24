// ============================================================================
// XPurify Defensive X.com GraphQL Response Parser
// Supports Nov 2026 modular User schema + legacy (.legacy) fallback,
// TweetWithVisibilityResults unwrapping, TimelineTimelineModule replies,
// X Premium note_tweet full text, quoted tweets, and reply latency calculation.
// Pure TypeScript module (zero Chrome APIs) for MAIN world & Vitest reuse.
// ============================================================================

import { isAllowedTweetMediaUrl } from '@shared/media-url';
import type {
  MediaKind,
  NormalizedAuthor,
  NormalizedTweet,
  ParentTweetContext,
  TweetContext,
  TweetMedia,
  TweetMetrics,
} from '@shared/types';

export const WATCHED_GQL_OPERATIONS = new Set<string>([
  'HomeTimeline',
  'HomeLatestTimeline',
  'TweetDetail',
  'UserByScreenName',
  'SearchTimeline',
  'UserTweets',
  'UserTweetsAndReplies',
]);

const GQL_URL_PATTERN = /(?:\/i\/api)?\/graphql\/[^/?#]+\/([A-Za-z0-9_]+)/;
const TWITTER_SNOWFLAKE_EPOCH_MS = 1288834974657n;
const MIN_SNOWFLAKE_ID = 1_000_000_000_000_000n;
const MAX_LEGACY_USER_ID = 1_000_000_000_000n;
const SNOWFLAKE_ID_RE = /^\d{15,20}$/;
const NUMERIC_ID_RE = /^\d{1,12}$/;

/**
 * Decodes exact millisecond creation timestamp from a 64-bit Twitter/X Snowflake ID
 * (post-2016 tweet IDs and user rest_ids >= 10^15).
 */
export function decodeSnowflakeTimestampMs(idStr: string | undefined): number | undefined {
  if (!idStr || !SNOWFLAKE_ID_RE.test(idStr)) return undefined;
  try {
    const id = BigInt(idStr);
    if (id < MIN_SNOWFLAKE_ID) return undefined;
    const ms = Number((id >> 22n) + TWITTER_SNOWFLAKE_EPOCH_MS);
    return Number.isFinite(ms) ? ms : undefined;
  } catch {
    return undefined;
  }
}

type AnyRecord = Record<string, unknown>;

function asRec(val: unknown): AnyRecord | undefined {
  if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
    return val as AnyRecord;
  }
  return undefined;
}

function asArr(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function asStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function asNum(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asBool(val: unknown): boolean | undefined {
  return typeof val === 'boolean' ? val : undefined;
}

function parseTimestampMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

function inferImageMimeType(url: string): TweetMedia['mimeType'] {
  const lower = url.toLowerCase();
  if (lower.includes('format=png') || lower.endsWith('.png')) return 'image/png';
  if (lower.includes('format=webp') || lower.endsWith('.webp')) return 'image/webp';
  if (lower.includes('format=bmp') || lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

export function extractOperationName(url: string): string | null {
  if (!url) return null;
  const match = url.match(GQL_URL_PATTERN);
  const op = match?.[1];
  if (!op) return null;
  return WATCHED_GQL_OPERATIONS.has(op) ? op : null;
}

export function inferContextFromOperation(operationName: string): TweetContext {
  switch (operationName) {
    case 'HomeTimeline':
      return 'for_you';
    case 'HomeLatestTimeline':
      return 'following';
    case 'TweetDetail':
      return 'replies';
    case 'SearchTimeline':
      return 'search';
    case 'UserTweets':
    case 'UserTweetsAndReplies':
    case 'UserByScreenName':
      return 'profile';
    default:
      return 'unknown';
  }
}

/**
 * Normalizes a GraphQL User object across BOTH:
 * - Nov 2026 modular schema (`user.core`, `user.avatar`, `user.relationship_counts`,
 *   `user.tweet_counts`, `user.profile_bio`, `user.verification`, `user.relationship_perspectives`)
 * - Legacy v1.1-nested schema (`user.legacy.*`)
 */
export function normalizeUserResult(
  rawUser: unknown,
  nowMs = Date.now(),
): NormalizedAuthor | null {
  const user = asRec(rawUser);
  if (!user) return null;

  const typename = asStr(user.__typename);
  if (typename === 'UserUnavailable') return null;

  const core = asRec(user.core);
  const legacy = asRec(user.legacy);
  const avatar = asRec(user.avatar);
  const profileBio = asRec(user.profile_bio);
  const relCounts = asRec(user.relationship_counts);
  const tweetCounts = asRec(user.tweet_counts);
  const verification = asRec(user.verification);
  const perspectives = asRec(user.relationship_perspectives);

  const handle = asStr(core?.screen_name) ?? asStr(legacy?.screen_name) ?? '';
  const userId = asStr(user.rest_id) ?? asStr(user.id_str) ?? '';
  if (!handle && !userId) return null;

  const displayName = asStr(core?.name) ?? asStr(legacy?.name) ?? handle;
  let createdAt = asStr(core?.created_at) ?? asStr(legacy?.created_at);
  let createdAtMs = parseTimestampMs(createdAt);
  let accountAgeDays: number | undefined;

  if (createdAtMs !== undefined) {
    accountAgeDays = Math.max(0, Math.floor((nowMs - createdAtMs) / 86_400_000));
  } else if (userId) {
    const snowMs = decodeSnowflakeTimestampMs(userId);
    if (snowMs !== undefined && snowMs <= nowMs) {
      createdAtMs = snowMs;
      createdAt = new Date(snowMs).toISOString();
      accountAgeDays = Math.max(0, Math.floor((nowMs - snowMs) / 86_400_000));
    } else if (NUMERIC_ID_RE.test(userId)) {
      try {
        const uid = BigInt(userId);
        if (uid > 0n && uid < MAX_LEGACY_USER_ID) {
          // Pre-2016 legacy auto-increment numeric user ID (10+ years veteran)
          accountAgeDays = 3650;
        }
      } catch {
        // Ignore parse failures
      }
    }
  }

  const avatarUrl =
    asStr(avatar?.image_url) ?? asStr(legacy?.profile_image_url_https);

  const bio =
    asStr(profileBio?.description) ?? asStr(legacy?.description);

  const followersCount =
    asNum(relCounts?.followers) ?? asNum(legacy?.followers_count);

  const followingCount =
    asNum(relCounts?.following) ??
    asNum(relCounts?.friends) ??
    asNum(legacy?.friends_count);

  const tweetCount =
    asNum(tweetCounts?.tweets) ??
    asNum(tweetCounts?.statuses) ??
    asNum(legacy?.statuses_count);

  const isBlueVerified =
    asBool(user.is_blue_verified) ??
    asBool(verification?.is_blue_verified) ??
    false;

  const isLegacyVerified =
    asBool(verification?.verified) ?? asBool(legacy?.verified);

  const viewerFollowing =
    asBool(perspectives?.following) ??
    asBool(user.is_following) ??
    asBool(legacy?.following) ??
    false;

  const viewerFollowedBy =
    asBool(perspectives?.followed_by) ??
    asBool(user.is_followed_by) ??
    asBool(legacy?.followed_by) ??
    false;

  const viewerBlocking =
    asBool(perspectives?.blocking) ??
    asBool(user.is_blocking) ??
    asBool(legacy?.blocking) ??
    false;

  const viewerMuting =
    asBool(perspectives?.muting) ??
    asBool(user.is_muting) ??
    asBool(legacy?.muting) ??
    false;

  return {
    userId,
    handle,
    handleLower: handle.toLowerCase(),
    displayName,
    avatarUrl,
    bio,
    createdAt,
    accountAgeDays,
    followersCount,
    followingCount,
    tweetCount,
    isBlueVerified,
    isLegacyVerified,
    viewerFollowing,
    viewerFollowedBy,
    viewerBlocking,
    viewerMuting,
  };
}

/**
 * Unwraps GraphQL tweet wrappers such as `TweetWithVisibilityResults`.
 */
export function unwrapTweetResult(raw: unknown): AnyRecord | null {
  const rec = asRec(raw);
  if (!rec) return null;

  const typename = asStr(rec.__typename);
  if (typename === 'TweetTombstone' || typename === 'TweetUnavailable') {
    return null;
  }
  if (typename === 'TweetWithVisibilityResults' && rec.tweet !== undefined) {
    return unwrapTweetResult(rec.tweet);
  }
  if (
    rec.rest_id !== undefined ||
    rec.legacy !== undefined ||
    rec.details !== undefined
  ) {
    return rec;
  }
  if (rec.tweet !== undefined) {
    return unwrapTweetResult(rec.tweet);
  }
  return null;
}

function extractMedia(tweet: AnyRecord, legacy: AnyRecord | undefined): TweetMedia[] {
  const extEntities = asRec(legacy?.extended_entities);
  const entities = asRec(legacy?.entities);
  const rawList: unknown[] = [
    ...asArr(tweet.media_entities2),
    ...(asArr(extEntities?.media).length > 0
      ? asArr(extEntities?.media)
      : asArr(entities?.media)),
  ];

  const seen = new Set<string>();
  const media: TweetMedia[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = asRec(rawList[i]);
    if (!item) continue;
    const url = asStr(item.media_url_https) ?? asStr(item.media_url);
    if (!url || !isAllowedTweetMediaUrl(url) || seen.has(url)) continue;
    seen.add(url);

    const rawType = (asStr(item.type) ?? 'photo').toLowerCase();
    let kind: MediaKind = 'photo';
    if (rawType === 'video') {
      kind = 'video_poster';
    } else if (rawType === 'animated_gif' || rawType === 'animatedgif') {
      kind = 'animated_gif_poster';
    }

    const originalInfo = asRec(item.original_info);
    media.push({
      id: asStr(item.id_str) ?? asStr(item.media_key) ?? `media_${i}`,
      kind,
      url,
      mimeType: inferImageMimeType(url),
      altText: asStr(item.ext_alt_text),
      width: asNum(originalInfo?.width),
      height: asNum(originalInfo?.height),
    });
  }

  return media;
}

function extractUrlsAndHashtags(
  tweet: AnyRecord,
  legacy: AnyRecord | undefined,
): { expandedUrls: string[]; hashtags: string[] } {
  const urlSet = new Set<string>();
  const tagSet = new Set<string>();

  const collectUrlList = (list: unknown[]): void => {
    for (const rawUrl of list) {
      const u = asRec(rawUrl);
      const expanded = asStr(u?.expanded_url) ?? asStr(u?.unwound_url) ?? asStr(u?.url);
      if (expanded) urlSet.add(expanded);
    }
  };

  const collectTagList = (list: unknown[]): void => {
    for (const rawTag of list) {
      const t = asRec(rawTag);
      const text = asStr(t?.text) ?? asStr(t?.tag);
      if (text) tagSet.add(text);
    }
  };

  const collectEntitySet = (entitySet: AnyRecord | undefined): void => {
    if (!entitySet) return;
    collectUrlList(asArr(entitySet.urls));
    collectTagList(asArr(entitySet.hashtags));
  };

  // 2026 modular top-level url_entities & details.hashtag_entities
  collectUrlList(asArr(tweet.url_entities));
  const details = asRec(tweet.details);
  collectTagList(asArr(details?.hashtag_entities));

  // note_tweet & legacy entities
  const noteTweetRes = asRec(asRec(asRec(tweet.note_tweet)?.note_tweet_results)?.result);
  collectEntitySet(asRec(noteTweetRes?.entity_set));
  collectEntitySet(asRec(legacy?.entities));

  // Extract card URL if present (e.g. GitHub / blog link preview cards)
  const cardLegacy = asRec(asRec(tweet.card)?.legacy);
  for (const bv of asArr(cardLegacy?.binding_values)) {
    const entry = asRec(bv);
    const key = asStr(entry?.key);
    const val = asRec(entry?.value);
    if (key === 'card_url' || key === 'vanity_url') {
      const strVal = asStr(val?.string_value);
      if (strVal && (strVal.startsWith('http://') || strVal.startsWith('https://'))) {
        urlSet.add(strVal);
      }
    }
  }

  return {
    expandedUrls: Array.from(urlSet),
    hashtags: Array.from(tagSet),
  };
}

function extractFullText(tweet: AnyRecord, legacy: AnyRecord | undefined): string {
  const noteTweet = asRec(tweet.note_tweet);
  const noteResult = asRec(asRec(noteTweet?.note_tweet_results)?.result);
  const noteText = asStr(noteResult?.text);
  if (noteText) return noteText;

  const detailsText = asStr(asRec(tweet.details)?.full_text);
  if (detailsText) return detailsText;

  return asStr(legacy?.full_text) ?? asStr(legacy?.text) ?? '';
}

function extractCreatedAt(
  tweet: AnyRecord,
  legacy: AnyRecord | undefined,
  tweetId?: string,
): { createdAt?: string; createdAtMs?: number } {
  const details = asRec(tweet.details);
  const rawStr = asStr(legacy?.created_at) ?? asStr(details?.created_at);
  const detailsMs = asNum(details?.created_at_ms);
  const createdAtMs =
    detailsMs ?? parseTimestampMs(rawStr) ?? decodeSnowflakeTimestampMs(tweetId);
  const createdAt =
    rawStr ?? (createdAtMs !== undefined ? new Date(createdAtMs).toISOString() : undefined);
  return { createdAt, createdAtMs };
}

function extractMetrics(tweet: AnyRecord, legacy: AnyRecord | undefined): TweetMetrics | undefined {
  const views = asRec(tweet.views);
  const counts = asRec(tweet.counts);
  const metrics: TweetMetrics = {
    replyCount: asNum(counts?.reply_count) ?? asNum(legacy?.reply_count),
    retweetCount: asNum(counts?.retweet_count) ?? asNum(legacy?.retweet_count),
    likeCount: asNum(counts?.favorite_count) ?? asNum(legacy?.favorite_count),
    quoteCount: asNum(counts?.quote_count) ?? asNum(legacy?.quote_count),
    bookmarkCount: asNum(counts?.bookmark_count) ?? asNum(legacy?.bookmark_count),
    viewCount: asNum(views?.count) ?? asNum(counts?.view_count),
  };
  const hasAny = Object.values(metrics).some((v) => v !== undefined);
  return hasAny ? metrics : undefined;
}

function toParentContext(tweet: unknown): ParentTweetContext | undefined {
  const unwrapped = unwrapTweetResult(tweet);
  if (!unwrapped) return undefined;
  const legacy = asRec(unwrapped.legacy);
  const tweetId = asStr(unwrapped.rest_id) ?? asStr(legacy?.id_str);
  if (!tweetId) return undefined;

  const userRes = asRec(asRec(unwrapped.core)?.user_results)?.result;
  const author = normalizeUserResult(userRes);
  const text = extractFullText(unwrapped, legacy);
  const { createdAt, createdAtMs } = extractCreatedAt(unwrapped, legacy, tweetId);
  const { expandedUrls } = extractUrlsAndHashtags(unwrapped, legacy);
  const media = extractMedia(unwrapped, legacy);

  return {
    tweetId,
    authorHandle: author?.handle ?? '',
    authorDisplayName: author?.displayName,
    authorUserId: author?.userId || undefined,
    text,
    createdAt,
    createdAtMs,
    media: media.length > 0 ? media : undefined,
    expandedUrls: expandedUrls.length > 0 ? expandedUrls : undefined,
  };
}

export function normalizeTweetResult(
  rawTweetResult: unknown,
  context: TweetContext,
  feedbackMetadata?: string,
  nowMs = Date.now(),
): NormalizedTweet | null {
  const outer = unwrapTweetResult(rawTweetResult);
  if (!outer) return null;

  const outerLegacy = asRec(outer.legacy);
  const rtRaw =
    asRec(outer.retweeted_tweet_results)?.result ??
    asRec(outer.retweeted_status_results)?.result ??
    asRec(outerLegacy?.retweeted_status_results)?.result ??
    asRec(outerLegacy?.retweeted_status_result)?.result;
  const isRetweet = Boolean(rtRaw);
  const outerAuthor = isRetweet
    ? normalizeUserResult(asRec(asRec(outer.core)?.user_results)?.result, nowMs)
    : null;
  const target = isRetweet ? unwrapTweetResult(rtRaw) ?? outer : outer;
  const legacy = asRec(target.legacy);
  const details = asRec(target.details);

  const tweetId = asStr(target.rest_id) ?? asStr(legacy?.id_str);
  if (!tweetId) return null;

  // Strictly use the original tweet author (NEVER inherit retweeter's viewerFollowing)
  const userRes = asRec(asRec(target.core)?.user_results)?.result;
  const author = normalizeUserResult(userRes, nowMs);
  if (!author) return null;

  const text = extractFullText(target, legacy);
  const { createdAt, createdAtMs } = extractCreatedAt(target, legacy, tweetId);
  const media = extractMedia(target, legacy);
  const { expandedUrls, hashtags } = extractUrlsAndHashtags(target, legacy);

  const inReplyToStatusId =
    asStr(legacy?.in_reply_to_status_id_str) ?? asStr(details?.in_reply_to_status_id_str);
  const inReplyToScreenName =
    asStr(legacy?.in_reply_to_screen_name) ?? asStr(details?.in_reply_to_screen_name);
  const conversationId =
    asStr(legacy?.conversation_id_str) ?? asStr(details?.conversation_id_str);
  const isReply = Boolean(inReplyToStatusId);

  const quotedRaw =
    asRec(target.quoted_tweet_results)?.result ??
    asRec(target.quoted_status_result)?.result;
  const quotedTweet = quotedRaw ? toParentContext(quotedRaw) : undefined;
  const isQuote = Boolean(quotedTweet || asBool(legacy?.is_quote_status));

  return {
    tweetId,
    context,
    text,
    lang: asStr(legacy?.lang) ?? asStr(details?.lang),
    createdAt,
    createdAtMs,
    author,
    isReply,
    isRetweet,
    isQuote,
    retweetedByHandle: outerAuthor?.handle || undefined,
    conversationId,
    inReplyToStatusId,
    inReplyToScreenName,
    quotedTweet,
    media,
    expandedUrls,
    hashtags,
    metrics: extractMetrics(target, legacy),
    feedbackMetadata,
    source: 'graphql',
    capturedAt: nowMs,
  };
}

function findInstructionsArrays(payload: AnyRecord): unknown[][] {
  const data = asRec(payload.data);
  if (!data) return [];

  const results: unknown[][] = [];
  const pushIfArray = (val: unknown): void => {
    if (Array.isArray(val) && val.length > 0) {
      results.push(val);
    }
  };

  // HomeTimeline / HomeLatestTimeline
  pushIfArray(asRec(asRec(data.home)?.home_timeline_urt)?.instructions);
  // TweetDetail
  pushIfArray(asRec(data.threaded_conversation_with_injections_v2)?.instructions);
  // SearchTimeline
  pushIfArray(
    asRec(asRec(asRec(data.search_by_raw_query)?.search_timeline)?.timeline)?.instructions,
  );
  // UserTweets / UserTweetsAndReplies
  const userResult = asRec(asRec(data.user)?.result);
  pushIfArray(asRec(asRec(userResult?.timeline_v2)?.timeline)?.instructions);
  pushIfArray(asRec(asRec(userResult?.timeline)?.timeline)?.instructions);

  return results;
}

interface ExtractedTweetEntry {
  tweet: NormalizedTweet;
  entryId: string;
  isFocalEntry: boolean;
  moduleGroupId?: string;
}

function extractFromItemContent(
  itemContent: AnyRecord | undefined,
  context: TweetContext,
  entryId: string,
  feedbackMetadata: string | undefined,
  nowMs: number,
  out: ExtractedTweetEntry[],
  moduleGroupId?: string,
): void {
  if (!itemContent) return;

  const isPromoted =
    itemContent.promotedMetadata !== undefined ||
    itemContent.promoted_metadata !== undefined ||
    entryId.startsWith('promoted-tweet-');

  const tweetResults = asRec(itemContent.tweet_results);
  if (!tweetResults || tweetResults.result === undefined) return;

  const resolvedFeedback =
    asStr(itemContent.feedbackMetadata) ??
    asStr(itemContent.feedback_metadata) ??
    feedbackMetadata;

  const tweet = normalizeTweetResult(
    tweetResults.result,
    context,
    resolvedFeedback,
    nowMs,
  );
  if (!tweet) return;

  if (isPromoted) {
    tweet.isPromoted = true;
  }

  // In TweetDetail, the focal tweet has tweetDisplayType/display_type === 'Tweet' inside entryId 'tweet-<id>'
  const displayType =
    asStr(itemContent.tweetDisplayType) ?? asStr(itemContent.display_type);
  const isFocalEntry =
    !isPromoted &&
    context === 'replies' &&
    entryId.startsWith('tweet-') &&
    displayType !== 'SelfThread' &&
    !entryId.startsWith('conversationthread-');

  out.push({ tweet, entryId, isFocalEntry, moduleGroupId });
}

function extractEntryFeedback(entry: AnyRecord): string | undefined {
  const content = asRec(entry.content);
  const feedbackInfo = asRec(content?.feedbackInfo) ?? asRec(content?.feedback_info);
  return (
    asStr(feedbackInfo?.feedbackMetadata) ??
    asStr(feedbackInfo?.feedback_metadata) ??
    asStr(content?.feedbackMetadata) ??
    asStr(content?.feedback_metadata)
  );
}

function processTimelineEntry(
  rawEntry: unknown,
  context: TweetContext,
  nowMs: number,
  out: ExtractedTweetEntry[],
): void {
  const entry = asRec(rawEntry);
  if (!entry) return;

  const entryId = asStr(entry.entryId) ?? asStr(entry.entry_id) ?? '';
  const content = asRec(entry.content);
  if (!content) return;

  const entryFeedback = extractEntryFeedback(entry);
  const entryType = asStr(content.entryType) ?? asStr(content.__typename);
  const singleItemContent = asRec(content.itemContent) ?? asRec(content.content);

  if (
    entryType === 'TimelineTimelineItem' ||
    (singleItemContent !== undefined && !Array.isArray(content.items))
  ) {
    extractFromItemContent(
      singleItemContent,
      context,
      entryId,
      entryFeedback,
      nowMs,
      out,
    );
    return;
  }

  if (entryType === 'TimelineTimelineModule' || Array.isArray(content.items)) {
    const groupId = entryId || `mod_${out.length}`;
    for (const rawModuleItem of asArr(content.items)) {
      const mod = asRec(rawModuleItem);
      const itemId = asStr(mod?.entryId) ?? asStr(mod?.entry_id) ?? entryId;
      const itemWrapper = asRec(mod?.item);
      const itemContent = asRec(itemWrapper?.itemContent) ?? asRec(itemWrapper?.content);
      const modFeedbackInfo =
        asRec(itemWrapper?.feedbackInfo) ?? asRec(itemWrapper?.feedback_info);
      const modFeedback =
        asStr(modFeedbackInfo?.feedbackMetadata) ??
        asStr(modFeedbackInfo?.feedback_metadata) ??
        entryFeedback;
      extractFromItemContent(itemContent, context, itemId, modFeedback, nowMs, out, groupId);
    }
  }
}

function buildParentContextFromNormalized(tweet: NormalizedTweet): ParentTweetContext {
  return {
    tweetId: tweet.tweetId,
    authorHandle: tweet.author.handle,
    authorDisplayName: tweet.author.displayName,
    authorUserId: tweet.author.userId || undefined,
    text: tweet.text,
    createdAt: tweet.createdAt,
    createdAtMs: tweet.createdAtMs,
    media: tweet.media.length > 0 ? tweet.media : undefined,
    expandedUrls: tweet.expandedUrls.length > 0 ? tweet.expandedUrls : undefined,
  };
}

/**
 * Parses a GraphQL JSON response from `HomeTimeline`, `HomeLatestTimeline`,
 * `TweetDetail`, `SearchTimeline`, or `UserTweets` into normalized tweets,
 * linking parent tweets and computing `replyLatencySec` for replies.
 */
export function parseGraphQLResponse(
  operationName: string,
  payload: unknown,
  nowMs = Date.now(),
  requestedFocalId?: string,
): { context: TweetContext; tweets: NormalizedTweet[] } {
  const context = inferContextFromOperation(operationName);
  const root = asRec(payload);
  if (!root) return { context, tweets: [] };

  const instructionSets = findInstructionsArrays(root);
  if (instructionSets.length === 0) return { context, tweets: [] };

  const extracted: ExtractedTweetEntry[] = [];

  for (const instructions of instructionSets) {
    for (const rawInst of instructions) {
      const inst = asRec(rawInst);
      if (!inst) continue;
      const instType = asStr(inst.type) ?? asStr(inst.__typename);

      if (instType === 'TimelineAddEntries' || Array.isArray(inst.entries)) {
        for (const entry of asArr(inst.entries)) {
          processTimelineEntry(entry, context, nowMs, extracted);
        }
      } else if (
        instType === 'TimelineAddToModule' ||
        Array.isArray(inst.moduleItems) ||
        Array.isArray(inst.module_items)
      ) {
        const modItems = Array.isArray(inst.moduleItems)
          ? inst.moduleItems
          : asArr(inst.module_items);
        const modGroupId = asStr(inst.moduleEntryId) ?? asStr(inst.module_entry_id) ?? `addmod_${extracted.length}`;
        for (const rawMod of modItems) {
          const mod = asRec(rawMod);
          const itemId = asStr(mod?.entryId) ?? asStr(mod?.entry_id) ?? '';
          const itemWrapper = asRec(mod?.item);
          const itemContent = asRec(itemWrapper?.itemContent) ?? asRec(itemWrapper?.content);
          extractFromItemContent(itemContent, context, itemId, undefined, nowMs, extracted, modGroupId);
        }
      } else if (instType === 'TimelineReplaceEntry' && inst.entry !== undefined) {
        processTimelineEntry(inst.entry, context, nowMs, extracted);
      }
    }
  }

  // Deduplicate by tweetId while preserving order
  const byId = new Map<string, NormalizedTweet>();
  let focalTweet: NormalizedTweet | undefined;

  for (const item of extracted) {
    if (!byId.has(item.tweet.tweetId)) {
      byId.set(item.tweet.tweetId, item.tweet);
    }
    if (!item.tweet.isPromoted && !focalTweet) {
      if (requestedFocalId && item.tweet.tweetId === requestedFocalId) {
        focalTweet = item.tweet;
      } else if (item.isFocalEntry) {
        focalTweet = item.tweet;
      }
    }
  }

  // Safe focal tweet fallback for TweetDetail: ONLY match explicit root (conversationId === tweetId).
  // NEVER fall back to extracted[0] so paginated TweetDetail chunks cannot hijack a random reply!
  if (context === 'replies' && !focalTweet && extracted.length > 0) {
    const rootMatch = extracted.find(
      (e) =>
        !e.tweet.isPromoted &&
        Boolean(e.tweet.conversationId) &&
        e.tweet.conversationId === e.tweet.tweetId,
    );
    focalTweet = rootMatch?.tweet;
  }

  const tweets = Array.from(byId.values());

  // Link parent tweets, mark OP, compute valid non-negative replyLatencySec, and mark repliedByOp
  for (const tweet of tweets) {
    if (focalTweet) {
      if (
        tweet.tweetId === focalTweet.tweetId ||
        (focalTweet.author.handleLower &&
          tweet.author.handleLower === focalTweet.author.handleLower)
      ) {
        tweet.isThreadOp = true;
      }
    }

    const parent =
      (tweet.inReplyToStatusId ? byId.get(tweet.inReplyToStatusId) : undefined) ??
      (context === 'replies' && focalTweet && tweet.tweetId !== focalTweet.tweetId
        ? focalTweet
        : undefined);

    if (parent && parent.tweetId !== tweet.tweetId) {
      tweet.parentTweet = buildParentContextFromNormalized(parent);
      // Never clamp negative delta to 0s (prevents misclassifying normal replies as instant bots)
      if (
        tweet.createdAtMs !== undefined &&
        parent.createdAtMs !== undefined &&
        tweet.createdAtMs >= parent.createdAtMs
      ) {
        tweet.replyLatencySec = Math.round((tweet.createdAtMs - parent.createdAtMs) / 1000);
      }
    }
  }

  // Detect replies directly answered by the Thread OP (`repliedByOp = true`)
  if (context === 'replies' && focalTweet?.author.handleLower) {
    const opHandle = focalTweet.author.handleLower;
    const byModule = new Map<string, NormalizedTweet[]>();
    for (const item of extracted) {
      if (!item.moduleGroupId) continue;
      const list = byModule.get(item.moduleGroupId) ?? [];
      list.push(item.tweet);
      byModule.set(item.moduleGroupId, list);
    }

    for (const tweet of tweets) {
      if (tweet.tweetId === focalTweet.tweetId) continue;
      if (tweet.author.handleLower !== opHandle) continue;

      if (tweet.inReplyToStatusId && tweet.inReplyToStatusId !== focalTweet.tweetId) {
        const answered = byId.get(tweet.inReplyToStatusId);
        if (answered && answered.author.handleLower !== opHandle) {
          answered.repliedByOp = true;
        }
      }
    }

    // Also inspect sequential conversation modules (e.g. [SUB x2] customer question -> OP answer)
    for (const group of byModule.values()) {
      for (let i = 1; i < group.length; i++) {
        const cur = group[i];
        const prev = group[i - 1];
        if (!cur || !prev) continue;
        if (
          cur.author.handleLower === opHandle &&
          prev.author.handleLower !== opHandle &&
          prev.tweetId !== focalTweet.tweetId
        ) {
          prev.repliedByOp = true;
        }
      }
    }
  }

  return { context, tweets };
}

/**
 * Parses a `UserByScreenName` GraphQL response into a NormalizedAuthor.
 */
export function parseUserByScreenNameResponse(
  payload: unknown,
  nowMs = Date.now(),
): NormalizedAuthor | null {
  const root = asRec(payload);
  const data = asRec(root?.data);
  const userResult = asRec(data?.user)?.result;
  return normalizeUserResult(userResult, nowMs);
}
