// ============================================================================
// XPurify Shared Type Definitions
// Single source of truth for Content Scripts, Background SW, and UI Surfaces
// ============================================================================

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends readonly (infer U)[]
    ? Array<U>
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

// ----------------------------------------------------------------------------
// 1. X / Twitter Normalized Domain Types (Nov 2026 GraphQL + DOM Fallback)
// ----------------------------------------------------------------------------

export type TweetContext =
  | 'for_you'
  | 'following'
  | 'replies'
  | 'search'
  | 'profile'
  | 'unknown';

export type MediaKind = 'photo' | 'video_poster' | 'animated_gif_poster';

export interface TweetMedia {
  id: string;
  kind: MediaKind;
  /** Public HTTPS image URL (e.g. pbs.twimg.com/media/... or video poster thumbnail) */
  url: string;
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/bmp';
  altText?: string;
  width?: number;
  height?: number;
}

export interface NormalizedAuthor {
  /** GraphQL rest_id; empty string when extracted solely via DOM fallback */
  userId: string;
  /** Screen name without leading '@' */
  handle: string;
  /** Lowercase screen name; canonical key across IndexedDB & handle lists */
  handleLower: string;
  displayName: string;
  avatarUrl?: string;
  bio?: string;
  createdAt?: string;
  /** Pre-computed integer age in days for Gemini Decisions API */
  accountAgeDays?: number;
  followersCount?: number;
  followingCount?: number;
  tweetCount?: number;
  isBlueVerified: boolean;
  isLegacyVerified?: boolean;
  /** Viewer relationship flags (from Nov 2026 relationship_perspectives or legacy) */
  viewerFollowing: boolean;
  viewerFollowedBy: boolean;
  viewerBlocking: boolean;
  viewerMuting: boolean;
}

export interface ParentTweetContext {
  tweetId: string;
  authorHandle: string;
  authorDisplayName?: string;
  authorUserId?: string;
  text: string;
  createdAt?: string;
  createdAtMs?: number;
  media?: TweetMedia[];
  expandedUrls?: string[];
}

export interface TweetMetrics {
  replyCount?: number;
  retweetCount?: number;
  likeCount?: number;
  quoteCount?: number;
  bookmarkCount?: number;
  viewCount?: number;
}

export interface NormalizedTweet {
  tweetId: string;
  context: TweetContext;
  /** Full text including X Premium note_tweet text when available */
  text: string;
  lang?: string;
  createdAt?: string;
  createdAtMs?: number;
  author: NormalizedAuthor;
  isReply: boolean;
  isRetweet: boolean;
  isQuote: boolean;
  /** True when detected as an X Promoted Ad (GraphQL promotedMetadata or DOM [id$="-promoted"]) */
  isPromoted?: boolean;
  /** True when the thread OP directly replied to this reply (protects customer/OP Q&A threads) */
  repliedByOp?: boolean;
  /** Handle of the user who retweeted this post when unwrapped from a Retweet */
  retweetedByHandle?: string;
  /** True when tweet is the root post or written by the root OP in TweetDetail */
  isThreadOp?: boolean;
  conversationId?: string;
  inReplyToStatusId?: string;
  inReplyToScreenName?: string;
  /** Pre-computed reply latency in seconds after parent tweet */
  replyLatencySec?: number;
  parentTweet?: ParentTweetContext;
  quotedTweet?: ParentTweetContext;
  media: TweetMedia[];
  expandedUrls: string[];
  hashtags: string[];
  metrics?: TweetMetrics;
  feedbackMetadata?: string;
  source: 'graphql' | 'dom';
  capturedAt: number;
}

// ----------------------------------------------------------------------------
// 2. Filtering Dimensions, Custom Rules, Settings & Safety Configuration
// ----------------------------------------------------------------------------

export type NegativeDimensionId =
  | 'clickbait_hype'
  | 'implausible_tech'
  | 'rehashed_old_tech'
  | 'ai_reply_bot'
  | 'engagement_bait'
  | 'toxic_shill_slop';

export type PositiveDimensionId = 'genuine_builder';

export type BuiltInDimensionId = NegativeDimensionId | PositiveDimensionId;

export type DimensionAction = 'collapse' | 'stage_block';

export interface DimensionConfig {
  id: BuiltInDimensionId;
  enabled: boolean;
  /** Probability threshold in [0.05, 0.98] (gemini-decision-1 clamps noul to [0.01, 0.99]) */
  threshold: number;
  /** Action triggered when negative dimension fires (unused for genuine_builder) */
  action: DimensionAction;
}

export interface DimensionMetadata {
  id: BuiltInDimensionId;
  category: 'negative' | 'positive';
  labelZh: string;
  shortLabelZh: string;
  descriptionZh: string;
  defaultEnabled: boolean;
  defaultThreshold: number;
  defaultAction: DimensionAction;
  badgeColor: 'amber' | 'rose' | 'orange' | 'purple' | 'sky' | 'red' | 'emerald';
}

export interface CustomRule {
  /** Unique rule ID (sanitized for question key `custom_${id}`) */
  id: string;
  name: string;
  /** Natural-language instruction compiled directly into a Gemini Decisions `noul` question */
  instruction: string;
  trueDescription?: string;
  falseDescription?: string;
  threshold: number;
  enabled: boolean;
  action: DimensionAction;
  createdAt: number;
}

export type HiddenDisplayMode = 'slim_pill' | 'blur_tag' | 'full_hide';

export type FilterIntensityPreset = 'gentle' | 'balanced' | 'strict' | 'custom';

export interface IntensityPresetConfig {
  id: Exclude<FilterIntensityPreset, 'custom'>;
  labelZh: string;
  shortLabelZh: string;
  descriptionZh: string;
  thresholds: Record<NegativeDimensionId, number>;
  builderProtectionThreshold: number;
  calmPillStyle: boolean;
}

export type ApiTierMode = 'paid' | 'free';

export type ImageResolutionMode = 'off' | 'low' | 'medium';

export type DecisionModelId = 'gemini-decision-2' | 'gemini-decision-1';

export type FactCheckModelId = 'gemini-helium' | 'gemini-3.5-flash-lite';

export type NativeActionPreference = 'block' | 'mute' | 'local_mute';

export interface ScopeSettings {
  scanForYou: boolean;
  scanReplies: boolean;
  scanFollowing: boolean;
  scanSearch: boolean;
  protectFollowing: boolean;
  protectFollowers: boolean;
  protectThreadOp: boolean;
  /** Auto-collapse X Promoted Ads locally at $0 API cost (never sent to Gemini or staged for Block) */
  hidePromotedAds: boolean;
}

export interface EscalationSettings {
  enabled: boolean;
  /** Non-whitelisted author flagged >= N times (2..5, default 3) auto-escalates */
  repeatOffenderThreshold: number;
  autoLocalMute: boolean;
  autoStageForBlock: boolean;
}

export interface FilterSettings {
  displayMode: HiddenDisplayMode;
  intensityPreset: FilterIntensityPreset;
  /** Low-salience calm grayscale pill styling (hover reveals action buttons; default true) */
  calmPillStyle: boolean;
  dimensions: Record<BuiltInDimensionId, DimensionConfig>;
  customRules: CustomRule[];
  builderProtectionEnabled: boolean;
  builderProtectionThreshold: number;
  escalation: EscalationSettings;
  scope: ScopeSettings;
  /** Lowercase handles explicitly protected from hiding & staging */
  whitelistHandles: string[];
  /** Lowercase handles where automatic viewerFollowing protection is overridden */
  unprotectedFollowingHandles: string[];
  /** Lowercase handles locally muted ($0 API cost immediate collapse) */
  localMuteHandles: string[];
  /** Local muted keywords/phrases or /regex/ patterns ($0 API cost immediate collapse) */
  mutedKeywords: string[];
}

export interface SafetyConfig {
  defaultQueueAction: NativeActionPreference;
  /** Randomized jitter lower bound between native X actions (seconds, default 8) */
  minDelaySec: number;
  /** Randomized jitter upper bound between native X actions (seconds, default 20) */
  maxDelaySec: number;
  /** Maximum native X block/mute actions per rolling 24h (default 25) */
  dailyBlockLimit: number;
  /** Maximum native X block/mute actions per 15-minute window (default 5) */
  window15MinLimit: number;
  /** Hours to halt native actions after 429/403/challenge (default 4) */
  circuitBreakerCooldownHours: number;
  /** Allow opening a temporary background profile tab when target tweet is not visible in DOM */
  allowOffscreenHelperTab: boolean;
  /** Show pending staging queue count on toolbar icon badge (default false for calm focus; circuit breaker '!' still shows) */
  showBadgeCount: boolean;
}

export interface ApiSettings {
  /** BYOK AI Studio Authorization Key; stored ONLY in chrome.storage.local, NEVER sent to content scripts */
  geminiApiKey: string;
  apiTier: ApiTierMode;
  decisionModel: DecisionModelId;
  imageResolution: ImageResolutionMode;
  maxImagesPerTweet: number;
  factCheckModel: FactCheckModelId;
  factCheckUseUrlContext: boolean;
  requestTimeoutMs: number;
  cacheTtlHours: number;
}

export interface ExtensionSettings {
  schemaVersion: number;
  enabled: boolean;
  /** Optional Unix timestamp (ms) until which filtering is temporarily paused/snoozed */
  snoozeUntil?: number;
  api: ApiSettings;
  filter: FilterSettings;
  safety: SafetyConfig;
}

/**
 * Sanitized settings safe to push to Content Scripts on x.com.
 * Strictly strips `geminiApiKey` and exposes only `hasApiKey`.
 */
export interface PublicExtensionSettings {
  schemaVersion: number;
  enabled: boolean;
  /** Optional Unix timestamp (ms) until which filtering is temporarily paused/snoozed */
  snoozeUntil?: number;
  api: Omit<ApiSettings, 'geminiApiKey'> & { hasApiKey: boolean };
  filter: FilterSettings;
  safety: SafetyConfig;
}

// ----------------------------------------------------------------------------
// 3. Gemini Decisions API (`gemini-decision-2` / `gemini-decision-1`) & Evaluation Result Types
// ----------------------------------------------------------------------------

export interface DecisionAnswerNoul {
  type: 'noul';
  /** Calibrated P(true) in [0, 1] (gemini-decision-2 full range; gemini-decision-1 uses [0.01, 0.99]) */
  noul: number;
  confidence: number;
}

export interface DecisionAnswerChoice {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface DecisionAnswerScore {
  type: 'score';
  score: number;
  probabilities: Record<string, number>;
  legend: Record<string, string>;
  confidence: number;
}

export type DecisionAnswer =
  | DecisionAnswerNoul
  | DecisionAnswerChoice
  | DecisionAnswerScore;

export interface DecisionsUsage {
  totalInputTokens: number;
  textInputTokens: number;
  imageInputTokens: number;
  totalOutputTokens: number;
}

export type VerdictAction = 'keep' | 'collapse' | 'stage_block';

export type EvaluationSource =
  | 'gemini_decision'
  | 'local_mute'
  | 'promoted_ad'
  | 'whitelist'
  | 'protected_relation'
  | 'cache'
  | 'safety_blocked'
  | 'error_fallback';

export interface DimensionScore {
  /** BuiltInDimensionId or `custom_${ruleId}` */
  id: string;
  label: string;
  probability: number;
  confidence: number;
  threshold: number;
  triggered: boolean;
  isCustom?: boolean;
  isPositive?: boolean;
}

export interface TweetEvaluationResult {
  tweetId: string;
  authorHandle: string;
  authorHandleLower: string;
  authorDisplayName: string;
  authorUserId?: string;
  tweetSnippet: string;
  /** Full tweet text when available (used for full-text Stage-2 Fact-Check from Side Panel) */
  tweetText?: string;
  /** Expanded URLs from the tweet (used for optional url_context in Stage-2 Fact-Check) */
  expandedUrls?: string[];
  /** Original tweet timestamp string when available */
  tweetCreatedAt?: string;
  context: TweetContext;
  action: VerdictAction;
  source: EvaluationSource;
  /** Primary matched Chinese reason label (e.g. "AI 自动回复 Bot") */
  primaryReason?: string;
  primaryDimensionId?: string;
  primaryProbability?: number;
  /** True when genuine_builder prevented a false-positive collapse */
  protectedByBuilder?: boolean;
  builderProbability?: number;
  /** Optional hint from Stage-1 indicating fact-checking may be valuable */
  suggestFactCheck?: boolean;
  scores: DimensionScore[];
  /** True when this evaluation triggered repeat-offender auto-escalation */
  escalatedAuthor?: boolean;
  userExpanded?: boolean;
  evaluatedAt: number;
  usage?: DecisionsUsage;
  errorMessage?: string;
}

// ----------------------------------------------------------------------------
// 4. Stage-2 On-Demand Fact-Check Types (`POST /v1/interactions`)
// ----------------------------------------------------------------------------

export type FactCheckVerdict =
  | 'verified'
  | 'rehashed_old'
  | 'exaggerated_false'
  | 'unverifiable';

export interface FactCheckCitation {
  title: string;
  url: string;
  snippet?: string;
}

export interface FactCheckResult {
  tweetId: string;
  verdict: FactCheckVerdict;
  verdictLabelZh: string;
  summaryZh: string;
  timelineNoteZh?: string;
  citations: FactCheckCitation[];
  searchQueries?: string[];
  /** Optional Google Search grounding suggestion widget HTML per Search Grounding ToS */
  searchEntryPointHtml?: string;
  modelUsed: FactCheckModelId;
  checkedAt: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
  errorMessage?: string;
}

// ----------------------------------------------------------------------------
// 5. Reputation, Staging Queue, Paced Execution, Circuit Breaker, Audit, Stats
// ----------------------------------------------------------------------------

export interface AuthorReputation {
  handleLower: string;
  handle: string;
  userId?: string;
  displayName: string;
  avatarUrl?: string;
  flaggedCount: number;
  aiBotFlags: number;
  hypeFlags: number;
  trustedCount: number;
  autoLocalMuted: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Up to 5 recent Chinese flag reasons */
  sampleReasons: string[];
  lastTweetId?: string;
}

export type StagingQueueStatus =
  | 'pending'
  | 'in_progress'
  | 'blocked'
  | 'muted'
  | 'local_muted'
  | 'failed'
  | 'dismissed';

export interface StagingQueueItem {
  handleLower: string;
  userId?: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
  reason: string;
  dimensionId?: string;
  confidence: number;
  sourceTweetId: string;
  sourceTweetSnippet: string;
  flaggedCount: number;
  status: StagingQueueStatus;
  addedAt: number;
  updatedAt: number;
  executedAt?: number;
  lastError?: string;
}

export interface CircuitBreakerState {
  tripped: boolean;
  trippedAt?: number;
  resumeAt?: number;
  reason?: string;
  httpStatus?: number;
}

export interface BatchExecutionState {
  running: boolean;
  paused: boolean;
  actionType: NativeActionPreference;
  /** Ordered list of handleLower queued for this batch run */
  pendingHandles: string[];
  totalCount: number;
  completedCount: number;
  failedCount: number;
  currentHandle?: string;
  nextScheduledAt?: number;
  actionsLast15Min: number;
  actionsToday: number;
  lastError?: string;
  startedAt?: number;
}

export type AuditActionType =
  | 'native_block'
  | 'native_mute'
  | 'native_unblock'
  | 'local_mute'
  | 'local_unmute'
  | 'trust_whitelist'
  | 'untrust_whitelist'
  | 'stage_enqueue'
  | 'stage_dismiss'
  | 'circuit_breaker_trip'
  | 'circuit_breaker_reset';

export type ActionExecutionMethod =
  | 'dom_visible'
  | 'dom_helper_tab'
  | 'local_only'
  | 'system';

export interface ActionAuditEntry {
  id?: number;
  timestamp: number;
  action: AuditActionType;
  handle?: string;
  handleLower?: string;
  userId?: string;
  tweetId?: string;
  method?: ActionExecutionMethod;
  success: boolean;
  detail?: string;
}

export interface DailyUsageStats {
  /** Local date string YYYY-MM-DD */
  date: string;
  textInputTokens: number;
  imageInputTokens: number;
  stage1Calls: number;
  stage2Calls: number;
  cacheHits: number;
  localMuteHits: number;
  hiddenTweets: number;
  aiBotsCaught?: number;
  stagedAuthors: number;
  nativeBlocksExecuted: number;
  nativeMutesExecuted: number;
  estimatedCostUsd: number;
}

export interface DashboardSnapshot {
  settings: ExtensionSettings;
  todayStats: DailyUsageStats;
  recentStats: DailyUsageStats[];
  stagingQueue: StagingQueueItem[];
  recentEvaluations: TweetEvaluationResult[];
  recentHidden: TweetEvaluationResult[];
  repeatOffenders: AuthorReputation[];
  auditLog: ActionAuditEntry[];
  batchState: BatchExecutionState;
  circuitBreaker: CircuitBreakerState;
}

// ----------------------------------------------------------------------------
// 6. MAIN <-> ISOLATED Bridge & Chrome Runtime IPC Protocols
// ----------------------------------------------------------------------------

export const XP_BRIDGE_CHANNEL = 'XPURIFY_BRIDGE_V1' as const;

export type MainWorldBridgeMessage =
  | {
      channel: typeof XP_BRIDGE_CHANNEL;
      nonce: string;
      type: 'XP_BRIDGE_HELLO';
      /** True when sent by MAIN world acknowledging ISOLATED world's handshake */
      ack?: boolean;
    }
  | {
      channel: typeof XP_BRIDGE_CHANNEL;
      nonce: string;
      type: 'XP_GQL_TWEETS';
      operationName: string;
      context: TweetContext;
      tweets: NormalizedTweet[];
    }
  | {
      channel: typeof XP_BRIDGE_CHANNEL;
      nonce: string;
      type: 'XP_X_HTTP_ALERT';
      status: number;
      url: string;
      reason: string;
    };

export type StageAuthorInput = Omit<
  StagingQueueItem,
  'handleLower' | 'status' | 'addedAt' | 'updatedAt'
> & {
  status?: StagingQueueStatus;
};

/** Messages sent from Content Scripts or UI pages to the Background Service Worker */
export type RuntimeMessage =
  | {
      type: 'EVALUATE_TWEETS';
      tweets: NormalizedTweet[];
      priority?: 'viewport' | 'prefetch';
    }
  | {
      type: 'GET_CACHED_EVALUATIONS';
      tweetIds: string[];
    }
  | {
      type: 'REQUEST_FACT_CHECK';
      tweet: NormalizedTweet;
      forceRefresh?: boolean;
    }
  | {
      type: 'TRUST_AUTHOR';
      handle: string;
      displayName?: string;
      userId?: string;
      tweetId?: string;
    }
  | {
      type: 'UNTRUST_AUTHOR';
      handle: string;
    }
  | {
      type: 'LOCAL_MUTE_AUTHOR';
      handle: string;
      displayName?: string;
      userId?: string;
      tweetId?: string;
      reason?: string;
    }
  | {
      type: 'LOCAL_UNMUTE_AUTHOR';
      handle: string;
    }
  | {
      type: 'STAGE_AUTHOR';
      item: StageAuthorInput;
    }
  | {
      type: 'DISMISS_STAGED_AUTHOR';
      handle: string;
    }
  | {
      type: 'REMOVE_STAGED_AUTHOR';
      handle: string;
    }
  | {
      type: 'EXECUTE_SINGLE_NATIVE_ACTION';
      handle: string;
      actionType: NativeActionPreference;
      sourceTweetId?: string;
      tabId?: number;
    }
  | {
      type: 'START_BATCH_EXECUTION';
      handles?: string[];
      actionType: NativeActionPreference;
    }
  | {
      type: 'PAUSE_BATCH_EXECUTION';
    }
  | {
      type: 'RESUME_BATCH_EXECUTION';
    }
  | {
      type: 'CANCEL_BATCH_EXECUTION';
    }
  | {
      type: 'REPORT_X_HTTP_ALERT';
      status: number;
      url: string;
      reason: string;
    }
  | {
      type: 'RESET_CIRCUIT_BREAKER';
    }
  | {
      type: 'GET_DASHBOARD_SNAPSHOT';
      recentLimit?: number;
    }
  | {
      type: 'GET_SETTINGS';
    }
  | {
      type: 'GET_PUBLIC_SETTINGS';
    }
  | {
      type: 'UPDATE_SETTINGS';
      patch: DeepPartial<ExtensionSettings>;
    }
  | {
      type: 'TEST_API_KEY';
      apiKey?: string;
      decisionModel?: DecisionModelId;
    }
  | {
      type: 'CLEAR_CACHE';
      target: 'decisions' | 'fact_checks' | 'all';
    }
  | {
      type: 'OPEN_SIDE_PANEL';
      tabId?: number;
    }
  | {
      type: 'EXPORT_CONFIG';
      includeApiKey?: boolean;
    }
  | {
      type: 'IMPORT_CONFIG';
      json: string;
    }
  | {
      type: 'RECORD_TWEET_EXPAND';
      tweetId: string;
      expanded: boolean;
    }
  | {
      type: 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE';
      handle: string;
      unprotect: boolean;
      tweetId?: string;
    };

export interface RuntimeErrorResponse {
  ok: false;
  error: string;
  code?: string;
}

export type RuntimeResponse<T extends Record<string, unknown> = Record<string, unknown>> =
  | ({ ok: true } & T)
  | RuntimeErrorResponse;

export interface RuntimeMessageResponseMap {
  EVALUATE_TWEETS: {
    results: Record<string, TweetEvaluationResult>;
    queuedIds: string[];
  };
  GET_CACHED_EVALUATIONS: {
    results: Record<string, TweetEvaluationResult>;
  };
  REQUEST_FACT_CHECK: {
    result: FactCheckResult;
  };
  TRUST_AUTHOR: {
    settings: ExtensionSettings;
  };
  UNTRUST_AUTHOR: {
    settings: ExtensionSettings;
  };
  LOCAL_MUTE_AUTHOR: {
    settings: ExtensionSettings;
  };
  LOCAL_UNMUTE_AUTHOR: {
    settings: ExtensionSettings;
  };
  STAGE_AUTHOR: {
    item: StagingQueueItem;
  };
  DISMISS_STAGED_AUTHOR: {
    handleLower: string;
  };
  REMOVE_STAGED_AUTHOR: {
    handleLower: string;
  };
  EXECUTE_SINGLE_NATIVE_ACTION: {
    item?: StagingQueueItem;
    method: ActionExecutionMethod;
  };
  START_BATCH_EXECUTION: {
    state: BatchExecutionState;
  };
  PAUSE_BATCH_EXECUTION: {
    state: BatchExecutionState;
  };
  RESUME_BATCH_EXECUTION: {
    state: BatchExecutionState;
  };
  CANCEL_BATCH_EXECUTION: {
    state: BatchExecutionState;
  };
  REPORT_X_HTTP_ALERT: {
    circuitBreaker: CircuitBreakerState;
  };
  RESET_CIRCUIT_BREAKER: {
    circuitBreaker: CircuitBreakerState;
  };
  GET_DASHBOARD_SNAPSHOT: {
    snapshot: DashboardSnapshot;
  };
  GET_SETTINGS: {
    settings: ExtensionSettings;
  };
  GET_PUBLIC_SETTINGS: {
    settings: PublicExtensionSettings;
  };
  UPDATE_SETTINGS: {
    settings: ExtensionSettings;
  };
  TEST_API_KEY: {
    valid: boolean;
    latencyMs: number;
    message: string;
    tierHint?: string;
  };
  CLEAR_CACHE: {
    cleared: boolean;
  };
  OPEN_SIDE_PANEL: {
    opened: boolean;
  };
  EXPORT_CONFIG: {
    json: string;
  };
  IMPORT_CONFIG: {
    settings: ExtensionSettings;
  };
  RECORD_TWEET_EXPAND: {
    tweetId: string;
    expanded: boolean;
  };
  TOGGLE_FOLLOWING_PROTECTION_OVERRIDE: {
    settings: ExtensionSettings | PublicExtensionSettings;
    unprotected: boolean;
  };
}

/** Messages pushed from Background Service Worker to Content Scripts on x.com */
export type BackgroundToContentMessage =
  | {
      type: 'EVALUATION_RESULTS_PUSH';
      results: TweetEvaluationResult[];
    }
  | {
      type: 'EXECUTE_DOM_ACTION';
      action: 'block' | 'mute';
      handle: string;
      tweetId?: string;
      mode: 'visible_tweet' | 'profile_page';
    }
  | {
      type: 'SETTINGS_UPDATED_PUSH';
      settings: PublicExtensionSettings;
    }
  | {
      type: 'AUTHOR_STATE_CHANGED';
      handleLower: string;
      state: 'trusted' | 'local_muted' | 'blocked' | 'muted' | 'normal';
    }
  | {
      type: 'SCROLL_TO_TWEET';
      tweetId: string;
    }
  | {
      type: 'CACHE_CLEARED_PUSH';
      target: 'decisions' | 'fact_checks' | 'all';
    };

export interface DomActionResponse {
  ok: boolean;
  executed: boolean;
  method: 'dom_visible' | 'dom_helper_tab';
  alreadyApplied?: boolean;
  challengeDetected?: boolean;
  httpStatus?: number;
  error?: string;
}

/** Live broadcast events sent from Background SW to open Popup / Side Panel */
export type DashboardDirtyArea =
  | 'stats'
  | 'queue'
  | 'evaluations'
  | 'batch'
  | 'circuit_breaker'
  | 'audit'
  | 'reputation'
  | 'settings';

export type BackgroundBroadcastEvent =
  | {
      type: 'XP_BROADCAST_DASHBOARD_DIRTY';
      areas: DashboardDirtyArea[];
    }
  | {
      type: 'XP_BROADCAST_BATCH_STATE';
      state: BatchExecutionState;
    }
  | {
      type: 'XP_BROADCAST_CIRCUIT_BREAKER';
      state: CircuitBreakerState;
    };
