import type {
  BatchExecutionState,
  BuiltInDimensionId,
  CircuitBreakerState,
  DailyUsageStats,
  DecisionModelId,
  DimensionConfig,
  DimensionMetadata,
  ExtensionSettings,
  FactCheckModelId,
  FactCheckVerdict,
  FilterIntensityPreset,
  HiddenDisplayMode,
  ImageResolutionMode,
  IntensityPresetConfig,
  NegativeDimensionId,
} from './types';

export const SETTINGS_SCHEMA_VERSION = 5;

export const XP_STORAGE_KEYS = {
  SETTINGS: 'xpurify_settings',
  CIRCUIT_BREAKER: 'xpurify_circuit_breaker',
  BATCH_STATE: 'xpurify_batch_state',
  RECENT_ACTION_TIMESTAMPS: 'xpurify_recent_action_timestamps',
} as const;

export const XP_ALARMS = {
  BATCH_NEXT_STEP: 'xpurify_batch_next_step',
  CACHE_PRUNE: 'xpurify_cache_prune',
  SNOOZE_RESUME: 'xpurify_snooze_resume',
} as const;

export const SNOOZE_PRESET_OPTIONS = [
  { minutes: 15, labelZh: '暂停 15 分钟', testId: 'btn-snooze-15m' },
  { minutes: 60, labelZh: '暂停 1 小时', testId: 'btn-snooze-60m' },
] as const;

export const XP_DB_NAME = 'xpurify_db';
export const XP_DB_VERSION = 2;

export const XP_DB_STORES = {
  TWEET_DECISIONS: 'tweet_decisions',
  FACT_CHECKS: 'fact_checks',
  AUTHOR_REPUTATION: 'author_reputation',
  STAGING_QUEUE: 'staging_queue',
  ACTION_AUDIT_LOG: 'action_audit_log',
  DAILY_USAGE: 'daily_usage',
} as const;

export const NEGATIVE_DIMENSION_IDS: readonly NegativeDimensionId[] = [
  'clickbait_hype',
  'implausible_tech',
  'rehashed_old_tech',
  'ai_reply_bot',
  'engagement_bait',
  'toxic_shill_slop',
] as const;

export const ALL_BUILT_IN_DIMENSION_IDS: readonly BuiltInDimensionId[] = [
  ...NEGATIVE_DIMENSION_IDS,
  'genuine_builder',
] as const;

export const DIMENSION_METADATA: Record<BuiltInDimensionId, DimensionMetadata> = {
  clickbait_hype: {
    id: 'clickbait_hype',
    category: 'negative',
    labelZh: '博眼球 / 夸张标题党',
    shortLabelZh: '标题党',
    descriptionZh:
      '检测“BREAKING / RIP XX / 99%的人都不知道 / 彻底颠覆”等情绪化焦虑营销、空洞吹捧和夸张标题党。',
    defaultEnabled: true,
    defaultThreshold: 0.65,
    defaultAction: 'collapse',
    badgeColor: 'amber',
  },
  implausible_tech: {
    id: 'implausible_tech',
    category: 'negative',
    labelZh: '反智 / 违背技术常识吹牛',
    shortLabelZh: '反智吹牛',
    descriptionZh:
      '检测缺乏源码/基准测试/可复现证据，却宣称违背工程或物理常识（如“3行代码替代数据库”“单核跑满千倍加速”）的伪硬核吹嘘。',
    defaultEnabled: true,
    defaultThreshold: 0.68,
    defaultAction: 'collapse',
    badgeColor: 'rose',
  },
  rehashed_old_tech: {
    id: 'rehashed_old_tech',
    category: 'negative',
    labelZh: '旧技术装新发现',
    shortLabelZh: '旧闻翻炒',
    descriptionZh:
      '检测把早已发布的成熟开源项目、旧论文或老工具截图包装成“刚刚发布/重大突破”的二手搬运与翻炒帖。',
    defaultEnabled: true,
    defaultThreshold: 0.65,
    defaultAction: 'collapse',
    badgeColor: 'orange',
  },
  ai_reply_bot: {
    id: 'ai_reply_bot',
    category: 'negative',
    labelZh: 'AI 自动回复 Bot',
    shortLabelZh: 'AI 回复机',
    descriptionZh:
      '结合回复延迟、账号画像与文本模式（空洞附和、零信息复述原帖、“Not just X, it’s Y”模板、蹭流引流）识别自动回复机；豁免人类玩梗/表情图回复与楼主直接回复的对话，仅高置信度或累犯才进入待拉黑队列。',
    defaultEnabled: true,
    defaultThreshold: 0.85,
    defaultAction: 'collapse',
    badgeColor: 'purple',
  },
  engagement_bait: {
    id: 'engagement_bait',
    category: 'negative',
    labelZh: '互动 / 引流诱饵',
    shortLabelZh: '引流诱饵',
    descriptionZh:
      '检测“点赞关注评论 XX 免费领资料”“转发私信发链接”“必须收藏的 10 个工具”等纯刷互动/引流贴。',
    defaultEnabled: true,
    defaultThreshold: 0.65,
    defaultAction: 'collapse',
    badgeColor: 'sky',
  },
  toxic_shill_slop: {
    id: 'toxic_shill_slop',
    category: 'negative',
    labelZh: '情绪挑拨 / 水贴推广',
    shortLabelZh: '挑拨水贴',
    descriptionZh:
      '检测刻意引战对立、恶意人身攻击、隐蔽软广喊单或币圈/灰产推广内容（自动豁免“哈哈 / 确实 / +1”等正常社交回复）。',
    defaultEnabled: true,
    defaultThreshold: 0.68,
    defaultAction: 'collapse',
    badgeColor: 'red',
  },
  genuine_builder: {
    id: 'genuine_builder',
    category: 'positive',
    labelZh: '真工程师 / Builder 保护',
    shortLabelZh: 'Builder 保护',
    descriptionZh:
      '以一线开源作者与硬核工程师的实战分享为校准基准，识别真实开源发布、一手调试复盘、代码/基准权衡讨论，防止误杀高信号内容。',
    defaultEnabled: true,
    defaultThreshold: 0.65,
    defaultAction: 'collapse',
    badgeColor: 'emerald',
  },
};

export const DISPLAY_MODE_LABELS_ZH: Record<HiddenDisplayMode, { label: string; desc: string }> = {
  slim_pill: {
    label: '紧凑折叠条（推荐）',
    desc: '约 32px 单行占位条，默认低刺激静默灰阶、悬停显现操作按钮，零滚动跳动。',
  },
  blur_tag: {
    label: '模糊遮罩标签',
    desc: '保留推文区域但柔和模糊正文并叠加风险标签，点击可临时查看。',
  },
  full_hide: {
    label: '极简收起',
    desc: '压缩推文内部高度为极细分隔线（不破坏虚拟滚动），仅在侧边栏日志中查看与恢复。',
  },
};

export const INTENSITY_PRESET_CONFIGS: Record<
  Exclude<FilterIntensityPreset, 'custom'>,
  IntensityPresetConfig
> = {
  gentle: {
    id: 'gentle',
    labelZh: '轻度 · 绝不误杀',
    shortLabelZh: '轻度',
    descriptionZh: '高阈值过滤，只折掉非常明显的标题党、吹牛与回复机，对正常讨论极度宽容。',
    thresholds: {
      clickbait_hype: 0.78,
      implausible_tech: 0.78,
      rehashed_old_tech: 0.78,
      engagement_bait: 0.75,
      toxic_shill_slop: 0.80,
      ai_reply_bot: 0.90,
    },
    builderProtectionThreshold: 0.58,
    calmPillStyle: true,
  },
  balanced: {
    id: 'balanced',
    labelZh: '平衡 · 推荐',
    shortLabelZh: '平衡',
    descriptionZh: '经实测校准的默认档位，兼顾首页降噪召回率与评论区低误杀体验。',
    thresholds: {
      clickbait_hype: 0.65,
      implausible_tech: 0.68,
      rehashed_old_tech: 0.65,
      engagement_bait: 0.65,
      toxic_shill_slop: 0.68,
      ai_reply_bot: 0.85,
    },
    builderProtectionThreshold: 0.65,
    calmPillStyle: true,
  },
  strict: {
    id: 'strict',
    labelZh: '洁癖 · 强力心流',
    shortLabelZh: '洁癖',
    descriptionZh: '更果断地折掉夸张情绪、二手搬运、引流贴与低质量互动，打造极致安静的信息流。',
    thresholds: {
      clickbait_hype: 0.56,
      implausible_tech: 0.60,
      rehashed_old_tech: 0.56,
      engagement_bait: 0.56,
      toxic_shill_slop: 0.60,
      ai_reply_bot: 0.78,
    },
    builderProtectionThreshold: 0.72,
    calmPillStyle: true,
  },
};

export const FACT_CHECK_VERDICT_LABELS_ZH: Record<FactCheckVerdict, string> = {
  verified: '基本属实',
  rehashed_old: '旧闻翻炒',
  exaggerated_false: '夸大 / 失实',
  unverifiable: '暂无法证实',
};

export const GEMINI_API_CONFIG = {
  DECISIONS_ENDPOINT: 'https://generativelanguage.googleapis.com/v1beta/decisions',
  INTERACTIONS_ENDPOINT: 'https://generativelanguage.googleapis.com/v1/interactions',
  DECISION_MODEL: 'gemini-decision-2' as DecisionModelId,
  DECISION_MODELS: {
    'gemini-decision-2': {
      id: 'gemini-decision-2',
      labelZh: 'Gemini Decision 2（推荐・更快更准）',
      inputUsdPer1M: 0.1,
      latencyHint: '120–170ms',
      probabilityRange: '[0, 1] 全区间校准概率',
    },
    'gemini-decision-1': {
      id: 'gemini-decision-1',
      labelZh: 'Gemini Decision 1（经典兼容）',
      inputUsdPer1M: 0.1,
      latencyHint: '150–250ms',
      probabilityRange: '[0.01, 0.99] 校准概率',
    },
  } satisfies Record<
    DecisionModelId,
    {
      id: DecisionModelId;
      labelZh: string;
      inputUsdPer1M: number;
      latencyHint: string;
      probabilityRange: string;
    }
  >,
  /** Paid Tier pricing: $0.10 per 1M input tokens, $0 output */
  DECISION_PAID_INPUT_USD_PER_1M: 0.10,
  /** Search Grounding pricing after 5k free/month: $14 per 1,000 executed search queries */
  SEARCH_GROUNDING_USD_PER_1K_QUERIES: 14.0,
  IMAGE_TOKENS_BY_RESOLUTION: {
    off: 0,
    low: 280,
    medium: 560,
  } satisfies Record<ImageResolutionMode, number>,
  FACT_CHECK_MODELS: {
    'gemini-helium': {
      id: 'gemini-helium',
      labelZh: 'Gemini Helium（默认・高精度省流）',
      inputUsdPer1M: 1.5,
      outputUsdPer1M: 7.5,
      thinkingLevel: 'low',
    },
    'gemini-3.5-flash-lite': {
      id: 'gemini-3.5-flash-lite',
      labelZh: 'Gemini 3.5 Flash-Lite（极速・低成本）',
      inputUsdPer1M: 0.3,
      outputUsdPer1M: 2.5,
      thinkingLevel: 'minimal',
    },
  } satisfies Record<
    FactCheckModelId,
    {
      id: FactCheckModelId;
      labelZh: string;
      inputUsdPer1M: number;
      outputUsdPer1M: number;
      thinkingLevel: string;
    }
  >,
} as const;

export const SAFETY_LIMIT_BOUNDS = {
  MIN_DELAY_SEC_FLOOR: 5,
  MIN_DELAY_SEC_CEIL: 60,
  MAX_DELAY_SEC_CEIL: 120,
  DAILY_BLOCK_LIMIT_MIN: 1,
  DAILY_BLOCK_LIMIT_MAX: 100,
  WINDOW_15M_LIMIT_MIN: 1,
  WINDOW_15M_LIMIT_MAX: 20,
  COOLDOWN_HOURS_MIN: 1,
  COOLDOWN_HOURS_MAX: 24,
  REPEAT_OFFENDER_MIN: 2,
  REPEAT_OFFENDER_MAX: 5,
  THRESHOLD_MIN: 0.05,
  THRESHOLD_MAX: 0.98,
  MAX_IMAGES_MIN: 0,
  MAX_IMAGES_MAX: 4,
} as const;

export function createDefaultDimensions(): Record<BuiltInDimensionId, DimensionConfig> {
  return {
    clickbait_hype: {
      id: 'clickbait_hype',
      enabled: DIMENSION_METADATA.clickbait_hype.defaultEnabled,
      threshold: DIMENSION_METADATA.clickbait_hype.defaultThreshold,
      action: DIMENSION_METADATA.clickbait_hype.defaultAction,
    },
    implausible_tech: {
      id: 'implausible_tech',
      enabled: DIMENSION_METADATA.implausible_tech.defaultEnabled,
      threshold: DIMENSION_METADATA.implausible_tech.defaultThreshold,
      action: DIMENSION_METADATA.implausible_tech.defaultAction,
    },
    rehashed_old_tech: {
      id: 'rehashed_old_tech',
      enabled: DIMENSION_METADATA.rehashed_old_tech.defaultEnabled,
      threshold: DIMENSION_METADATA.rehashed_old_tech.defaultThreshold,
      action: DIMENSION_METADATA.rehashed_old_tech.defaultAction,
    },
    ai_reply_bot: {
      id: 'ai_reply_bot',
      enabled: DIMENSION_METADATA.ai_reply_bot.defaultEnabled,
      threshold: DIMENSION_METADATA.ai_reply_bot.defaultThreshold,
      action: DIMENSION_METADATA.ai_reply_bot.defaultAction,
    },
    engagement_bait: {
      id: 'engagement_bait',
      enabled: DIMENSION_METADATA.engagement_bait.defaultEnabled,
      threshold: DIMENSION_METADATA.engagement_bait.defaultThreshold,
      action: DIMENSION_METADATA.engagement_bait.defaultAction,
    },
    toxic_shill_slop: {
      id: 'toxic_shill_slop',
      enabled: DIMENSION_METADATA.toxic_shill_slop.defaultEnabled,
      threshold: DIMENSION_METADATA.toxic_shill_slop.defaultThreshold,
      action: DIMENSION_METADATA.toxic_shill_slop.defaultAction,
    },
    genuine_builder: {
      id: 'genuine_builder',
      enabled: DIMENSION_METADATA.genuine_builder.defaultEnabled,
      threshold: DIMENSION_METADATA.genuine_builder.defaultThreshold,
      action: DIMENSION_METADATA.genuine_builder.defaultAction,
    },
  };
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  enabled: true,
  api: {
    geminiApiKey: '',
    apiTier: 'paid',
    decisionModel: 'gemini-decision-2',
    imageResolution: 'low',
    maxImagesPerTweet: 2,
    factCheckModel: 'gemini-helium',
    factCheckUseUrlContext: true,
    requestTimeoutMs: 15000,
    cacheTtlHours: 72,
  },
  filter: {
    displayMode: 'slim_pill',
    intensityPreset: 'balanced',
    calmPillStyle: true,
    dimensions: createDefaultDimensions(),
    customRules: [],
    builderProtectionEnabled: true,
    builderProtectionThreshold: 0.65,
    escalation: {
      enabled: true,
      repeatOffenderThreshold: 3,
      autoLocalMute: true,
      autoStageForBlock: true,
    },
    scope: {
      scanForYou: true,
      scanReplies: true,
      scanFollowing: false,
      scanSearch: false,
      protectFollowing: true,
      protectFollowers: true,
      protectThreadOp: true,
      hidePromotedAds: true,
    },
    whitelistHandles: [],
    unprotectedFollowingHandles: [],
    localMuteHandles: [],
    mutedKeywords: [],
  },
  safety: {
    defaultQueueAction: 'block',
    minDelaySec: 8,
    maxDelaySec: 20,
    dailyBlockLimit: 25,
    window15MinLimit: 5,
    circuitBreakerCooldownHours: 4,
    allowOffscreenHelperTab: true,
    showBadgeCount: false,
  },
};

export const DEFAULT_CIRCUIT_BREAKER_STATE: CircuitBreakerState = {
  tripped: false,
};

export const DEFAULT_BATCH_EXECUTION_STATE: BatchExecutionState = {
  running: false,
  paused: false,
  actionType: 'block',
  pendingHandles: [],
  totalCount: 0,
  completedCount: 0,
  failedCount: 0,
  actionsLast15Min: 0,
  actionsToday: 0,
};

export function createEmptyDailyUsage(date: string): DailyUsageStats {
  return {
    date,
    textInputTokens: 0,
    imageInputTokens: 0,
    stage1Calls: 0,
    stage2Calls: 0,
    cacheHits: 0,
    localMuteHits: 0,
    hiddenTweets: 0,
    aiBotsCaught: 0,
    stagedAuthors: 0,
    nativeBlocksExecuted: 0,
    nativeMutesExecuted: 0,
    estimatedCostUsd: 0,
  };
}
