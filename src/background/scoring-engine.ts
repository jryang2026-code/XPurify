import {
  DIMENSION_METADATA,
  GEMINI_API_CONFIG,
  NEGATIVE_DIMENSION_IDS,
} from '@shared/constants';
import {
  appendAuditEntry,
  getAuthorReputation,
  getTweetDecisionsBatch,
  incrementDailyUsage,
  putTweetDecisionsBatch,
  recordAuthorFlag,
  upsertStagingQueueItem,
} from '@shared/db';
import {
  formatMutedKeywordReason,
  matchMutedKeyword,
} from '@shared/keyword-matcher';
import { normalizeHandle } from '@shared/storage';
import type {
  AuthorReputation,
  CustomRule,
  DecisionAnswer,
  DecisionAnswerNoul,
  DecisionsUsage,
  DimensionAction,
  DimensionScore,
  ExtensionSettings,
  NormalizedTweet,
  ParentTweetContext,
  TweetEvaluationResult,
  VerdictAction,
} from '@shared/types';
import {
  DecisionApiError,
  type DecisionCallResult,
  callDecisionsApi,
} from './decision-client';
import {
  type BuiltDecisionBatch,
  buildMicroBatchDecisionRequest,
  buildReplyBatchDecisionRequest,
  buildSingleTweetDecisionRequest,
} from './rubric-builder';

// ============================================================================
// Scoring Engine & Evaluation Pipeline
// - Pre-Gemini short-circuit (whitelist, relations, local mute, IDB cache)
// - Tier-aware batching (Paid 1/call, Free 4/batch, Replies 1 parent + 6 replies)
// - Recursive safety-block bisection on multi-tweet batches
// - Calibrated noul probability fusion with Genuine Builder protection
// - Author Repeat-Offender auto-escalation + token/USD accounting
// ============================================================================

const FREE_TIER_MICRO_BATCH_SIZE = 4;
const REPLY_BATCH_SIZE = 6;
const PAID_TIER_MAX_CONCURRENT_REQUESTS = 6;
const FREE_TIER_MAX_CONCURRENT_REQUESTS = 4;
const BUILDER_MIN_CONFIDENCE = 0.65;
const BUILDER_DAMPEN_BOOST = 0.15;
const BUILDER_DAMPEN_MAX_THRESHOLD = 0.95;
const BUILDER_DAMPEN_MIN_NEG_CONF = 0.85;
const BUILDER_AI_BOT_OVERRIDE_FLOOR = 0.92;
const ULTRA_HIGH_AI_BOT_STAGE_THRESHOLD = 0.92;
const FACT_CHECK_HINT_THRESHOLD = 0.45;

export interface EvaluatePipelineOptions {
  nowMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  decisionCaller?: (
    batch: BuiltDecisionBatch,
    settings: ExtensionSettings,
  ) => Promise<DecisionCallResult>;
}

export interface EvaluatePipelineSummary {
  results: Record<string, TweetEvaluationResult>;
  newlyStagedHandles: string[];
  escalatedHandles: string[];
}

function makeTweetSnippet(text: string, maxLen = 140): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function isNoulAnswer(ans: DecisionAnswer | undefined): ans is DecisionAnswerNoul {
  return Boolean(ans && ans.type === 'noul');
}

function hasAnyActiveFilterChecks(settings: ExtensionSettings): boolean {
  const hasNeg = NEGATIVE_DIMENSION_IDS.some((id) => settings.filter.dimensions[id]?.enabled);
  if (hasNeg) return true;
  return settings.filter.customRules.some((r) => r.enabled && r.instruction.trim().length > 0);
}

/**
 * Pure pre-Gemini short-circuit check.
 * Order matters: Whitelist / Protected relations & Local Mute ALWAYS override stale cache!
 */
export function evaluateShortCircuit(params: {
  tweet: NormalizedTweet;
  settings: ExtensionSettings;
  cached?: TweetEvaluationResult;
  reputation?: AuthorReputation;
  nowMs: number;
}): TweetEvaluationResult | null {
  const { tweet, settings, cached, reputation, nowMs } = params;
  const handleLower = normalizeHandle(tweet.author.handleLower || tweet.author.handle);
  const baseFields = {
    tweetId: tweet.tweetId,
    authorHandle: tweet.author.handle,
    authorHandleLower: handleLower,
    authorDisplayName: tweet.author.displayName,
    authorUserId: tweet.author.userId || undefined,
    tweetSnippet: makeTweetSnippet(tweet.text),
    tweetText: tweet.text.slice(0, 2000),
    expandedUrls: tweet.expandedUrls.slice(0, 6),
    tweetCreatedAt: tweet.createdAt,
    context: tweet.context,
    scores: [] as DimensionScore[],
    evaluatedAt: nowMs,
  };

  // 0. X Promoted Ads — $0 Gemini cost, NEVER flagged/staged for native Block
  if (tweet.isPromoted) {
    const hideAd = settings.filter.scope.hidePromotedAds;
    return {
      ...baseFields,
      action: hideAd ? 'collapse' : 'keep',
      source: 'promoted_ad',
      primaryReason: hideAd ? '推广广告' : undefined,
      userExpanded: cached?.userExpanded,
    };
  }

  // 1. Explicit manual whitelist
  if (handleLower && settings.filter.whitelistHandles.includes(handleLower)) {
    return {
      ...baseFields,
      action: 'keep',
      source: 'whitelist',
    };
  }

  // 2. Thread OP protection on TweetDetail replies
  if (
    tweet.context === 'replies' &&
    settings.filter.scope.protectThreadOp &&
    tweet.isThreadOp
  ) {
    return {
      ...baseFields,
      action: 'keep',
      source: 'protected_relation',
    };
  }

  // 2b. Replies directly answered by the Thread OP (prevents orphaned OP replies & customer-praise FPs)
  if (tweet.context === 'replies' && tweet.repliedByOp) {
    return {
      ...baseFields,
      action: 'keep',
      source: 'protected_relation',
    };
  }

  // 2c. Pure image/GIF reaction replies (empty text + media) — never misclassify memes as AI reply bots
  if (
    tweet.context === 'replies' &&
    tweet.text.trim().length === 0 &&
    tweet.media.length > 0
  ) {
    return {
      ...baseFields,
      action: 'keep',
      source: 'protected_relation',
    };
  }

  // 3. Viewer following / follower protection (strictly based on the original tweet author;
  //    retweets do NOT inherit the retweeter's following protection; respects per-handle overrides)
  const isUnprotectedOverride =
    handleLower.length > 0 &&
    settings.filter.unprotectedFollowingHandles.includes(handleLower);

  if (
    !isUnprotectedOverride &&
    ((settings.filter.scope.protectFollowing && tweet.author.viewerFollowing) ||
      (settings.filter.scope.protectFollowers && tweet.author.viewerFollowedBy))
  ) {
    return {
      ...baseFields,
      action: 'keep',
      source: 'protected_relation',
    };
  }

  // 4. Local Mute or Repeat-Offender Auto-Local-Mute ($0 API cost)
  const inLocalMuteList =
    handleLower.length > 0 && settings.filter.localMuteHandles.includes(handleLower);
  const autoMuted = Boolean(reputation?.autoLocalMuted);

  if (inLocalMuteList || autoMuted) {
    return {
      ...baseFields,
      action: 'collapse',
      source: 'local_mute',
      primaryReason: inLocalMuteList ? '本地静音作者' : '高频累犯自动屏蔽',
      primaryProbability: 0.99,
      userExpanded: cached?.userExpanded,
    };
  }

  // 4b. Local Muted Keywords & Regex ($0 API cost, runs even without Gemini API key)
  const matchedKeyword = matchMutedKeyword(tweet, settings.filter.mutedKeywords);
  if (matchedKeyword) {
    return {
      ...baseFields,
      action: 'collapse',
      source: 'local_mute',
      primaryReason: formatMutedKeywordReason(matchedKeyword),
      primaryProbability: 0.99,
      userExpanded: cached?.userExpanded,
    };
  }

  // 5. IndexedDB decision cache hit (skip transient error_fallback / dynamic local_mute / promoted_ad)
  const ttlMs = Math.max(1, settings.api.cacheTtlHours) * 3600 * 1000;
  if (
    cached &&
    cached.source !== 'error_fallback' &&
    cached.source !== 'local_mute' &&
    cached.source !== 'promoted_ad' &&
    nowMs - cached.evaluatedAt <= ttlMs
  ) {
    return {
      ...cached,
      source: 'cache',
    };
  }

  return null;
}

/**
 * Pure calibrated fusion of per-tweet Gemini Decisions `noul` answers.
 * Incorporates calibrated `genuine_builder` protection.
 */
export function fuseTweetAnswers(params: {
  tweet: NormalizedTweet;
  answersByDimension: Record<string, DecisionAnswer>;
  customRuleMap: Record<string, CustomRule>;
  settings: ExtensionSettings;
  usage?: DecisionsUsage;
  nowMs?: number;
}): TweetEvaluationResult {
  const { tweet, answersByDimension, customRuleMap, settings, usage } = params;
  const nowMs = params.nowMs ?? Date.now();
  const handleLower = normalizeHandle(tweet.author.handleLower || tweet.author.handle);

  const builderAns = answersByDimension.genuine_builder;
  const builderProb = isNoulAnswer(builderAns) ? builderAns.noul : undefined;
  const builderConf = isNoulAnswer(builderAns) ? builderAns.confidence : 0;
  const isStrongBuilder =
    settings.filter.builderProtectionEnabled &&
    typeof builderProb === 'number' &&
    builderProb >= settings.filter.builderProtectionThreshold &&
    builderConf >= BUILDER_MIN_CONFIDENCE;

  const scores: DimensionScore[] = [];
  let protectedByBuilder = false;
  let suggestFactCheck = false;

  interface TriggeredHit {
    id: string;
    label: string;
    probability: number;
    confidence: number;
    action: DimensionAction;
  }
  const triggeredHits: TriggeredHit[] = [];

  if (isNoulAnswer(builderAns)) {
    scores.push({
      id: 'genuine_builder',
      label: DIMENSION_METADATA.genuine_builder.labelZh,
      probability: builderAns.noul,
      confidence: builderAns.confidence,
      threshold: settings.filter.builderProtectionThreshold,
      triggered: isStrongBuilder,
      isPositive: true,
    });
  }

  // Evaluate built-in negative dimensions
  for (const dimId of NEGATIVE_DIMENSION_IDS) {
    const ans = answersByDimension[dimId];
    if (!isNoulAnswer(ans)) continue;

    const cfg = settings.filter.dimensions[dimId];
    const meta = DIMENSION_METADATA[dimId];
    const baseThreshold = cfg.threshold;

    if (
      (dimId === 'implausible_tech' || dimId === 'rehashed_old_tech') &&
      ans.noul >= FACT_CHECK_HINT_THRESHOLD
    ) {
      suggestFactCheck = true;
    }

    let effectiveThreshold = baseThreshold;
    let triggered = false;

    if (cfg.enabled) {
      const wouldFireAtBase = ans.noul >= baseThreshold;
      if (isStrongBuilder) {
        if (dimId === 'ai_reply_bot') {
          effectiveThreshold = Math.max(baseThreshold, BUILDER_AI_BOT_OVERRIDE_FLOOR);
          triggered = ans.noul >= effectiveThreshold;
        } else {
          effectiveThreshold = Math.min(
            BUILDER_DAMPEN_MAX_THRESHOLD,
            baseThreshold + BUILDER_DAMPEN_BOOST,
          );
          triggered = ans.noul >= effectiveThreshold && ans.confidence >= BUILDER_DAMPEN_MIN_NEG_CONF;
        }
        if (wouldFireAtBase && !triggered) {
          protectedByBuilder = true;
        }
      } else {
        triggered = wouldFireAtBase;
      }
    }

    scores.push({
      id: dimId,
      label: meta.labelZh,
      probability: ans.noul,
      confidence: ans.confidence,
      threshold: effectiveThreshold,
      triggered,
      isCustom: false,
      isPositive: false,
    });

    if (triggered) {
      triggeredHits.push({
        id: dimId,
        label: meta.labelZh,
        probability: ans.noul,
        confidence: ans.confidence,
        action: cfg.action,
      });
    }
  }

  // Evaluate user custom natural-language rules (user intent is never dampened by builder protection)
  for (const [dimId, rule] of Object.entries(customRuleMap)) {
    const ans = answersByDimension[dimId];
    if (!isNoulAnswer(ans)) continue;

    const triggered = rule.enabled && ans.noul >= rule.threshold;
    scores.push({
      id: dimId,
      label: rule.name,
      probability: ans.noul,
      confidence: ans.confidence,
      threshold: rule.threshold,
      triggered,
      isCustom: true,
      isPositive: false,
    });

    if (triggered) {
      triggeredHits.push({
        id: dimId,
        label: rule.name,
        probability: ans.noul,
        confidence: ans.confidence,
        action: rule.action,
      });
    }
  }

  // Determine final VerdictAction and primary matched reason
  let finalAction: VerdictAction = 'keep';
  let primaryReason: string | undefined;
  let primaryDimensionId: string | undefined;
  let primaryProbability: number | undefined;

  if (triggeredHits.length > 0) {
    // Staging queue discipline:
    // Stage for native Block ONLY on explicit `stage_block` action OR ultra-high-confidence
    // `ai_reply_bot` (>= 0.92 probability & confidence). Borderline hits gently collapse.
    const hasStageBlock = triggeredHits.some(
      (h) =>
        h.action === 'stage_block' ||
        (h.id === 'ai_reply_bot' &&
          h.probability >= ULTRA_HIGH_AI_BOT_STAGE_THRESHOLD &&
          h.confidence >= ULTRA_HIGH_AI_BOT_STAGE_THRESHOLD),
    );
    finalAction = hasStageBlock ? 'stage_block' : 'collapse';

    // Pick primary reason: highest probability (tie-break toward stage_block)
    triggeredHits.sort((a, b) => {
      if (Math.abs(b.probability - a.probability) > 0.02) {
        return b.probability - a.probability;
      }
      if (a.action !== b.action) {
        return a.action === 'stage_block' ? -1 : 1;
      }
      return b.probability - a.probability;
    });

    const top = triggeredHits[0];
    if (top) {
      primaryReason = top.label;
      primaryDimensionId = top.id;
      primaryProbability = top.probability;
    }
  }

  return {
    tweetId: tweet.tweetId,
    authorHandle: tweet.author.handle,
    authorHandleLower: handleLower,
    authorDisplayName: tweet.author.displayName,
    authorUserId: tweet.author.userId || undefined,
    tweetSnippet: makeTweetSnippet(tweet.text),
    tweetText: tweet.text.slice(0, 2000),
    expandedUrls: tweet.expandedUrls.slice(0, 6),
    tweetCreatedAt: tweet.createdAt,
    context: tweet.context,
    action: finalAction,
    source: 'gemini_decision',
    primaryReason,
    primaryDimensionId,
    primaryProbability,
    protectedByBuilder: protectedByBuilder || undefined,
    builderProbability: builderProb,
    suggestFactCheck: suggestFactCheck || undefined,
    scores,
    evaluatedAt: nowMs,
    usage,
  };
}

function makeFallbackResult(
  tweet: NormalizedTweet,
  source: 'safety_blocked' | 'error_fallback',
  errorMessage: string,
  nowMs: number,
): TweetEvaluationResult {
  const handleLower = normalizeHandle(tweet.author.handleLower || tweet.author.handle);
  return {
    tweetId: tweet.tweetId,
    authorHandle: tweet.author.handle,
    authorHandleLower: handleLower,
    authorDisplayName: tweet.author.displayName,
    authorUserId: tweet.author.userId || undefined,
    tweetSnippet: makeTweetSnippet(tweet.text),
    tweetText: tweet.text.slice(0, 2000),
    expandedUrls: tweet.expandedUrls.slice(0, 6),
    tweetCreatedAt: tweet.createdAt,
    context: tweet.context,
    action: 'keep',
    source,
    scores: [],
    evaluatedAt: nowMs,
    errorMessage,
  };
}

function splitUsageAcrossTweets(usage: DecisionsUsage, count: number): DecisionsUsage {
  if (count <= 1) return usage;
  return {
    totalInputTokens: Math.round(usage.totalInputTokens / count),
    textInputTokens: Math.round(usage.textInputTokens / count),
    imageInputTokens: Math.round(usage.imageInputTokens / count),
    totalOutputTokens: 0,
  };
}

interface BatchExecutionOutcome {
  results: TweetEvaluationResult[];
  stage1Calls: number;
  textInputTokens: number;
  imageInputTokens: number;
  totalInputTokens: number;
}

interface WorkUnit {
  kind: 'single' | 'micro_batch' | 'reply_batch';
  tweets: NormalizedTweet[];
  parentTweet?: ParentTweetContext;
}

function buildWorkUnitBatch(
  unit: WorkUnit,
  settings: ExtensionSettings,
  nowMs: number,
): BuiltDecisionBatch {
  if (unit.kind === 'reply_batch' && unit.parentTweet) {
    return buildReplyBatchDecisionRequest(unit.parentTweet, unit.tweets, settings, nowMs);
  }
  if (unit.kind === 'micro_batch' && unit.tweets.length > 1) {
    return buildMicroBatchDecisionRequest(unit.tweets, settings, nowMs);
  }
  const sole = unit.tweets[0];
  if (!sole) {
    throw new Error('Cannot build decision batch for empty tweet list');
  }
  return buildSingleTweetDecisionRequest(sole, settings, nowMs);
}

async function executeWorkUnitWithSafetyBisect(params: {
  unit: WorkUnit;
  settings: ExtensionSettings;
  nowMs: number;
  invokeDecision: (batch: BuiltDecisionBatch) => Promise<DecisionCallResult>;
}): Promise<BatchExecutionOutcome> {
  const { unit, settings, nowMs, invokeDecision } = params;
  const built = buildWorkUnitBatch(unit, settings, nowMs);

  // If no questions were generated (all checks disabled), keep without calling API
  if (Object.keys(built.request.questions).length === 0) {
    return {
      results: unit.tweets.map((t) =>
        fuseTweetAnswers({
          tweet: t,
          answersByDimension: {},
          customRuleMap: {},
          settings,
          nowMs,
        }),
      ),
      stage1Calls: 0,
      textInputTokens: 0,
      imageInputTokens: 0,
      totalInputTokens: 0,
    };
  }

  try {
    const callRes = await invokeDecision(built);

    // Group returned answers by tweetId
    const byTweet = new Map<
      string,
      { answers: Record<string, DecisionAnswer>; customRules: Record<string, CustomRule> }
    >();
    for (const tweet of unit.tweets) {
      byTweet.set(tweet.tweetId, { answers: {}, customRules: {} });
    }

    for (const [qKey, mapping] of Object.entries(built.keyMap)) {
      const entry = byTweet.get(mapping.tweetId);
      if (!entry) continue;
      const ans = callRes.answers[qKey];
      if (ans) {
        entry.answers[mapping.dimensionId] = ans;
      }
      if (mapping.isCustom && mapping.customRule) {
        entry.customRules[mapping.dimensionId] = mapping.customRule;
      }
    }

    const perTweetUsage = splitUsageAcrossTweets(callRes.usage, unit.tweets.length);
    const results = unit.tweets.map((tweet) => {
      const grouped = byTweet.get(tweet.tweetId) ?? { answers: {}, customRules: {} };
      return fuseTweetAnswers({
        tweet,
        answersByDimension: grouped.answers,
        customRuleMap: grouped.customRules,
        settings,
        usage: perTweetUsage,
        nowMs,
      });
    });

    return {
      results,
      stage1Calls: 1,
      textInputTokens: callRes.usage.textInputTokens,
      imageInputTokens: callRes.usage.imageInputTokens,
      totalInputTokens: callRes.usage.totalInputTokens,
    };
  } catch (err: unknown) {
    // Safety-block bisection: isolate offending NSFW tweet so sibling tweets still evaluate cleanly!
    if (err instanceof DecisionApiError && err.isSafetyBlock) {
      if (unit.tweets.length > 1) {
        const mid = Math.ceil(unit.tweets.length / 2);
        const leftUnit: WorkUnit = {
          kind: unit.kind === 'reply_batch' ? 'reply_batch' : mid === 1 ? 'single' : 'micro_batch',
          tweets: unit.tweets.slice(0, mid),
          parentTweet: unit.parentTweet,
        };
        const rightUnit: WorkUnit = {
          kind:
            unit.kind === 'reply_batch'
              ? 'reply_batch'
              : unit.tweets.length - mid === 1
                ? 'single'
                : 'micro_batch',
          tweets: unit.tweets.slice(mid),
          parentTweet: unit.parentTweet,
        };
        const [leftOut, rightOut] = await Promise.all([
          executeWorkUnitWithSafetyBisect({ unit: leftUnit, settings, nowMs, invokeDecision }),
          executeWorkUnitWithSafetyBisect({ unit: rightUnit, settings, nowMs, invokeDecision }),
        ]);
        return {
          results: [...leftOut.results, ...rightOut.results],
          stage1Calls: leftOut.stage1Calls + rightOut.stage1Calls,
          textInputTokens: leftOut.textInputTokens + rightOut.textInputTokens,
          imageInputTokens: leftOut.imageInputTokens + rightOut.imageInputTokens,
          totalInputTokens: leftOut.totalInputTokens + rightOut.totalInputTokens,
        };
      }

      const sole = unit.tweets[0];
      return {
        results: sole
          ? [makeFallbackResult(sole, 'safety_blocked', err.message, nowMs)]
          : [],
        stage1Calls: 1,
        textInputTokens: 0,
        imageInputTokens: 0,
        totalInputTokens: 0,
      };
    }

    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      results: unit.tweets.map((t) => makeFallbackResult(t, 'error_fallback', errMsg, nowMs)),
      stage1Calls: 0,
      textInputTokens: 0,
      imageInputTokens: 0,
      totalInputTokens: 0,
    };
  }
}

function partitionIntoWorkUnits(
  tweets: NormalizedTweet[],
  settings: ExtensionSettings,
): WorkUnit[] {
  const units: WorkUnit[] = [];
  const replyGroups = new Map<string, { parent: ParentTweetContext; replies: NormalizedTweet[] }>();
  const feedTweets: NormalizedTweet[] = [];

  for (const tweet of tweets) {
    if (tweet.context === 'replies' && tweet.parentTweet) {
      const parentId = tweet.parentTweet.tweetId || `parent_${tweet.conversationId ?? tweet.tweetId}`;
      let group = replyGroups.get(parentId);
      if (!group) {
        group = { parent: tweet.parentTweet, replies: [] };
        replyGroups.set(parentId, group);
      }
      group.replies.push(tweet);
    } else {
      feedTweets.push(tweet);
    }
  }

  // TweetDetail replies: sweet-spot batches of 1 shared parent + up to 6 replies
  for (const group of replyGroups.values()) {
    for (let i = 0; i < group.replies.length; i += REPLY_BATCH_SIZE) {
      units.push({
        kind: 'reply_batch',
        parentTweet: group.parent,
        tweets: group.replies.slice(i, i + REPLY_BATCH_SIZE),
      });
    }
  }

  // Feed tweets: Paid tier = 1/call; Free tier = micro-batches of 4 text tweets
  if (settings.api.apiTier === 'free') {
    for (let i = 0; i < feedTweets.length; i += FREE_TIER_MICRO_BATCH_SIZE) {
      const slice = feedTweets.slice(i, i + FREE_TIER_MICRO_BATCH_SIZE);
      units.push({
        kind: slice.length > 1 ? 'micro_batch' : 'single',
        tweets: slice,
      });
    }
  } else {
    for (const tweet of feedTweets) {
      units.push({
        kind: 'single',
        tweets: [tweet],
      });
    }
  }

  return units;
}

class SharedConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<{ limit: number; grant: () => void }> = [];

  async run<T>(limit: number, task: () => Promise<T>): Promise<T> {
    const effectiveLimit = Math.max(1, limit);
    await this.acquire(effectiveLimit);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(limit: number): Promise<void> {
    if (this.active < limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push({ limit, grant: resolve });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    this.drain();
  }

  private drain(): void {
    for (let i = 0; i < this.queue.length; ) {
      const entry = this.queue[i];
      if (entry && this.active < entry.limit) {
        this.queue.splice(i, 1);
        this.active++;
        entry.grant();
      } else {
        i++;
      }
    }
  }
}

const sharedDecisionLimiter = new SharedConcurrencyLimiter();

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function runLane(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  }

  const laneCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: laneCount }, () => runLane()));
  return results;
}

/**
 * Full Stage-1 evaluation pipeline for an array of incoming tweets.
 * Handles short-circuiting, batching, safety bisect, persistence, repeat-offender escalation,
 * and daily token/USD cost accounting.
 */
export async function evaluateTweetsPipeline(
  tweets: NormalizedTweet[],
  settings: ExtensionSettings,
  options?: EvaluatePipelineOptions,
): Promise<EvaluatePipelineSummary> {
  const nowMs = options?.nowMs ?? Date.now();
  if (tweets.length === 0) {
    return { results: {}, newlyStagedHandles: [], escalatedHandles: [] };
  }

  // Deduplicate incoming tweets by tweetId while preserving order
  const uniqueTweets: NormalizedTweet[] = [];
  const seenIds = new Set<string>();
  for (const t of tweets) {
    if (!t.tweetId || seenIds.has(t.tweetId)) continue;
    seenIds.add(t.tweetId);
    uniqueTweets.push(t);
  }

  const tweetById = new Map(uniqueTweets.map((t) => [t.tweetId, t]));
  const cachedMap = await getTweetDecisionsBatch(uniqueTweets.map((t) => t.tweetId));

  // Fetch author reputations in parallel for unique authors
  const uniqueHandles = Array.from(
    new Set(
      uniqueTweets
        .map((t) => normalizeHandle(t.author.handleLower || t.author.handle))
        .filter(Boolean),
    ),
  );
  const repEntries = await Promise.all(
    uniqueHandles.map(async (h) => [h, await getAuthorReputation(h)] as const),
  );
  const repMap = new Map<string, AuthorReputation>();
  for (const [h, rep] of repEntries) {
    if (rep) repMap.set(h, rep);
  }

  const finalResults: Record<string, TweetEvaluationResult> = {};
  const toEvaluate: NormalizedTweet[] = [];
  let cacheHits = 0;
  let localMuteHits = 0;
  let hiddenTweetsDelta = 0;
  const localMuteToCache: TweetEvaluationResult[] = [];

  for (const tweet of uniqueTweets) {
    const handleLower = normalizeHandle(tweet.author.handleLower || tweet.author.handle);
    const cached = cachedMap[tweet.tweetId];
    const rep = repMap.get(handleLower);

    const shortCircuited = evaluateShortCircuit({
      tweet,
      settings,
      cached,
      reputation: rep,
      nowMs,
    });

    if (shortCircuited) {
      finalResults[tweet.tweetId] = shortCircuited;
      if (shortCircuited.source === 'cache') {
        cacheHits++;
      } else if (shortCircuited.source === 'local_mute') {
        localMuteHits++;
        if (cached?.source !== 'local_mute') {
          hiddenTweetsDelta++;
          localMuteToCache.push(shortCircuited);
        }
      } else if (shortCircuited.source === 'promoted_ad') {
        // $0 local ad handling: record in hidden log if collapsed, NEVER flag/stage author!
        if (shortCircuited.action === 'collapse' && cached?.source !== 'promoted_ad') {
          hiddenTweetsDelta++;
          localMuteToCache.push(shortCircuited);
        }
      }
      continue;
    }

    toEvaluate.push(tweet);
  }

  let stage1Calls = 0;
  let textInputTokens = 0;
  let imageInputTokens = 0;
  let totalInputTokens = 0;
  let stagedAuthorsDelta = 0;
  const newlyStagedHandles: string[] = [];
  const escalatedHandles: string[] = [];
  const decisionsToPersist: TweetEvaluationResult[] = [...localMuteToCache];

  if (toEvaluate.length > 0) {
    if (!hasAnyActiveFilterChecks(settings)) {
      for (const tweet of toEvaluate) {
        const res = fuseTweetAnswers({
          tweet,
          answersByDimension: {},
          customRuleMap: {},
          settings,
          nowMs,
        });
        finalResults[tweet.tweetId] = res;
      }
    } else if (!settings.api.geminiApiKey.trim()) {
      for (const tweet of toEvaluate) {
        finalResults[tweet.tweetId] = makeFallbackResult(
          tweet,
          'error_fallback',
          '尚未配置 Gemini API Key，请前往扩展设置填写。',
          nowMs,
        );
      }
    } else {
      const workUnits = partitionIntoWorkUnits(toEvaluate, settings);
      const concurrencyLimit =
        settings.api.apiTier === 'paid'
          ? PAID_TIER_MAX_CONCURRENT_REQUESTS
          : FREE_TIER_MAX_CONCURRENT_REQUESTS;

      const invokeDecision = async (batch: BuiltDecisionBatch): Promise<DecisionCallResult> =>
        sharedDecisionLimiter.run(concurrencyLimit, async () => {
          if (options?.decisionCaller) {
            return options.decisionCaller(batch, settings);
          }
          return callDecisionsApi({
            apiKey: settings.api.geminiApiKey,
            request: batch.request,
            timeoutMs: settings.api.requestTimeoutMs,
            fetchImpl: options?.fetchImpl,
            sleepImpl: options?.sleepImpl,
          });
        });

      const outcomes = await runWithConcurrency(
        workUnits,
        concurrencyLimit,
        (unit) =>
          executeWorkUnitWithSafetyBisect({
            unit,
            settings,
            nowMs,
            invokeDecision,
          }),
      );

      for (const outcome of outcomes) {
        stage1Calls += outcome.stage1Calls;
        textInputTokens += outcome.textInputTokens;
        imageInputTokens += outcome.imageInputTokens;
        totalInputTokens += outcome.totalInputTokens;

        for (const res of outcome.results) {
          finalResults[res.tweetId] = res;

          if (res.action === 'collapse' || res.action === 'stage_block') {
            hiddenTweetsDelta++;
            const sourceTweet = tweetById.get(res.tweetId);
            const handleLower = res.authorHandleLower;

            if (
              sourceTweet &&
              handleLower &&
              !settings.filter.whitelistHandles.includes(handleLower)
            ) {
              const isAiBot = res.primaryDimensionId === 'ai_reply_bot';
              const isHype =
                res.primaryDimensionId === 'clickbait_hype' ||
                res.primaryDimensionId === 'implausible_tech' ||
                res.primaryDimensionId === 'rehashed_old_tech';

              const flagRes = await recordAuthorFlag({
                handle: res.authorHandle,
                displayName: res.authorDisplayName,
                userId: res.authorUserId,
                avatarUrl: sourceTweet.author.avatarUrl,
                reason: res.primaryReason ?? '低质/营销内容',
                isAiBot,
                isHype,
                tweetId: res.tweetId,
                repeatThreshold: settings.filter.escalation.repeatOffenderThreshold,
                autoLocalMute:
                  settings.filter.escalation.enabled && settings.filter.escalation.autoLocalMute,
                nowMs,
              });

              if (flagRes.justAutoLocalMuted) {
                res.escalatedAuthor = true;
                escalatedHandles.push(handleLower);
                await appendAuditEntry({
                  timestamp: nowMs,
                  action: 'local_mute',
                  handle: res.authorHandle,
                  handleLower,
                  userId: res.authorUserId,
                  tweetId: res.tweetId,
                  method: 'system',
                  success: true,
                  detail: `累犯达到 ${flagRes.reputation.flaggedCount} 次，已自动启用本地屏蔽（$0 API 消耗）`,
                });
              }

              const shouldStage =
                res.action === 'stage_block' ||
                (settings.filter.escalation.enabled &&
                  settings.filter.escalation.autoStageForBlock &&
                  flagRes.crossedThreshold);

              if (shouldStage) {
                const reason =
                  flagRes.crossedThreshold && res.action !== 'stage_block'
                    ? `高频累犯（${flagRes.reputation.flaggedCount} 次）：${res.primaryReason ?? '低质内容'}`
                    : (res.primaryReason ?? '疑似 AI 自动回复 Bot');

                await upsertStagingQueueItem(
                  {
                    handle: res.authorHandle,
                    userId: res.authorUserId,
                    displayName: res.authorDisplayName,
                    avatarUrl: sourceTweet.author.avatarUrl,
                    reason,
                    dimensionId: res.primaryDimensionId,
                    confidence: res.primaryProbability ?? 0.85,
                    sourceTweetId: res.tweetId,
                    sourceTweetSnippet: res.tweetSnippet,
                    flaggedCount: flagRes.reputation.flaggedCount,
                  },
                  nowMs,
                );
                stagedAuthorsDelta++;
                newlyStagedHandles.push(handleLower);

                await appendAuditEntry({
                  timestamp: nowMs,
                  action: 'stage_enqueue',
                  handle: res.authorHandle,
                  handleLower,
                  userId: res.authorUserId,
                  tweetId: res.tweetId,
                  method: 'system',
                  success: true,
                  detail: reason,
                });
              }
            }
          }

          // Cache successful Gemini decisions and safety blocks, but NOT transient network errors
          if (res.source !== 'error_fallback') {
            decisionsToPersist.push(res);
          }
        }
      }
    }
  }

  if (decisionsToPersist.length > 0) {
    await putTweetDecisionsBatch(decisionsToPersist);
  }

  const decisionInputUsdPer1M =
    GEMINI_API_CONFIG.DECISION_MODELS[settings.api.decisionModel]?.inputUsdPer1M ??
    GEMINI_API_CONFIG.DECISION_PAID_INPUT_USD_PER_1M;
  const estimatedCostUsd =
    settings.api.apiTier === 'paid' && totalInputTokens > 0
      ? (totalInputTokens / 1_000_000) * decisionInputUsdPer1M
      : 0;

  if (
    stage1Calls > 0 ||
    cacheHits > 0 ||
    localMuteHits > 0 ||
    hiddenTweetsDelta > 0 ||
    stagedAuthorsDelta > 0
  ) {
    await incrementDailyUsage({
      textInputTokens,
      imageInputTokens,
      stage1Calls,
      cacheHits,
      localMuteHits,
      hiddenTweets: hiddenTweetsDelta,
      stagedAuthors: stagedAuthorsDelta,
      estimatedCostUsd,
    });
  }

  return {
    results: finalResults,
    newlyStagedHandles,
    escalatedHandles,
  };
}
