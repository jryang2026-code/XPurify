import { FACT_CHECK_VERDICT_LABELS_ZH } from '@shared/constants';
import type {
  FactCheckResult,
  NormalizedTweet,
  StageAuthorInput,
  TweetEvaluationResult,
} from '@shared/types';
import { EmptyState, ProbabilityPill, ReasonBadge } from '@ui/shared/components';
import {
  formatRelativeTime,
  formatUsd,
  isSafeHttpUrl,
  openExternalUrl,
  scrollToTweetOrOpen,
} from '@ui/shared/runtime';
import type { MutationOutcome } from '@ui/shared/useDashboard';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ExternalLink,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  ShieldPlus,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';

interface HiddenFeedLogTabProps {
  hiddenTweets: TweetEvaluationResult[];
  allEvaluations?: TweetEvaluationResult[];
  onFactCheck: (
    tweet: NormalizedTweet,
    forceRefresh?: boolean,
  ) => Promise<{ ok: true; result: FactCheckResult } | { ok: false; error: string }>;
  onTrust: (input: {
    handle: string;
    displayName?: string;
    userId?: string;
    tweetId?: string;
  }) => Promise<MutationOutcome>;
  onStage: (item: StageAuthorInput) => Promise<MutationOutcome>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

type LogViewMode = 'hidden' | 'all';

export type LogFilterId =
  | 'all'
  | 'ai_reply_bot'
  | 'implausible_tech'
  | 'rehashed_old_tech'
  | 'engagement_bait'
  | 'toxic_shill_slop'
  | 'clickbait_hype'
  | 'custom'
  | 'promoted_ad'
  | 'local_mute';

const FILTER_CHIPS: ReadonlyArray<{ id: LogFilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'ai_reply_bot', label: 'AI Bot' },
  { id: 'implausible_tech', label: '反智吹牛' },
  { id: 'rehashed_old_tech', label: '旧闻新炒' },
  { id: 'engagement_bait', label: '引流诱饵' },
  { id: 'toxic_shill_slop', label: '喊单水贴' },
  { id: 'clickbait_hype', label: '标题党' },
  { id: 'custom', label: '自定义规则' },
  { id: 'promoted_ad', label: '推广广告' },
  { id: 'local_mute', label: '本地屏蔽' },
];

const SOURCE_LABELS: Record<TweetEvaluationResult['source'], string> = {
  gemini_decision: 'AI 判定',
  local_mute: '本地屏蔽',
  promoted_ad: '推广广告 · $0',
  whitelist: '白名单',
  protected_relation: '关系保护',
  cache: '缓存命中',
  safety_blocked: '安全过滤',
  error_fallback: '降级放行',
};

const VERDICT_TONES: Record<FactCheckResult['verdict'], string> = {
  verified: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300',
  rehashed_old: 'border-orange-500/35 bg-orange-500/12 text-orange-300',
  exaggerated_false: 'border-rose-500/35 bg-rose-500/12 text-rose-300',
  unverifiable: 'border-slate-600/60 bg-slate-700/30 text-slate-300',
};

export function matchesFilter(tweet: TweetEvaluationResult, filter: LogFilterId): boolean {
  if (filter === 'all') return true;
  if (filter === 'promoted_ad') {
    return tweet.source === 'promoted_ad';
  }
  if (filter === 'local_mute') {
    return tweet.source === 'local_mute';
  }
  if (filter === 'custom') {
    return (
      Boolean(tweet.primaryDimensionId?.startsWith('custom_')) ||
      tweet.scores.some((s) => (s.isCustom || s.id.startsWith('custom_')) && s.triggered)
    );
  }
  return (
    tweet.primaryDimensionId === filter || tweet.scores.some((s) => s.id === filter && s.triggered)
  );
}

export function matchesSearchQuery(tweet: TweetEvaluationResult, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;

  const fields: string[] = [
    tweet.authorDisplayName,
    tweet.authorHandle,
    tweet.authorHandle ? `@${tweet.authorHandle}` : '',
    tweet.authorHandleLower,
    tweet.tweetSnippet,
    tweet.tweetText ?? '',
    tweet.primaryReason ?? '',
    tweet.primaryDimensionId ?? '',
    SOURCE_LABELS[tweet.source] ?? '',
    tweet.errorMessage ?? '',
  ];

  if (Array.isArray(tweet.scores)) {
    for (const s of tweet.scores) {
      if (s.triggered) {
        fields.push(s.label, s.id);
      }
    }
  }

  return fields.some((field) => field.toLowerCase().includes(query));
}

interface GroundingChip {
  label: string;
  url: string;
}

function extractSafeGroundingChips(fc: FactCheckResult): GroundingChip[] {
  const chips: GroundingChip[] = [];
  const seenUrls = new Set<string>();

  if (fc.searchEntryPointHtml && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(fc.searchEntryPointHtml, 'text/html');
      const anchors = doc.querySelectorAll('a[href]');
      for (const anchor of Array.from(anchors)) {
        const href = anchor.getAttribute('href')?.trim() ?? '';
        if (!href || !isSafeHttpUrl(href) || seenUrls.has(href)) continue;
        seenUrls.add(href);
        const label = anchor.textContent?.trim() || href;
        chips.push({ label, url: href });
      }
    } catch {
      // Ignore malformed HTML and fall back to searchQueries
    }
  }

  if (chips.length === 0 && Array.isArray(fc.searchQueries)) {
    for (const q of fc.searchQueries) {
      const clean = q.trim();
      if (!clean) continue;
      const url = `https://www.google.com/search?q=${encodeURIComponent(clean)}`;
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      chips.push({ label: clean, url });
    }
  }

  return chips.slice(0, 6);
}

function toNormalizedTweetPayload(ev: TweetEvaluationResult): NormalizedTweet {
  return {
    tweetId: ev.tweetId,
    context: ev.context,
    text: ev.tweetText || ev.tweetSnippet,
    createdAt: ev.tweetCreatedAt,
    author: {
      userId: ev.authorUserId ?? '',
      handle: ev.authorHandle,
      handleLower: ev.authorHandleLower,
      displayName: ev.authorDisplayName,
      isBlueVerified: false,
      viewerFollowing: false,
      viewerFollowedBy: false,
      viewerBlocking: false,
      viewerMuting: false,
    },
    isReply: ev.context === 'replies',
    isRetweet: false,
    isQuote: false,
    media: [],
    expandedUrls: ev.expandedUrls ?? [],
    hashtags: [],
    source: 'dom',
    capturedAt: ev.evaluatedAt,
  };
}

export function HiddenFeedLogTab({
  hiddenTweets,
  allEvaluations = [],
  onFactCheck,
  onTrust,
  onStage,
  onNotify,
}: HiddenFeedLogTabProps) {
  const [viewMode, setViewMode] = useState<LogViewMode>('hidden');
  const [activeFilter, setActiveFilter] = useState<LogFilterId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [factChecks, setFactChecks] = useState<Record<string, FactCheckResult>>({});
  const [expandedFc, setExpandedFc] = useState<Record<string, boolean>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const sourceList = viewMode === 'hidden' ? hiddenTweets : allEvaluations;
  const trimmedQuery = searchQuery.trim();
  const hasActiveFilters = activeFilter !== 'all' || trimmedQuery.length > 0;

  const filtered = useMemo(
    () =>
      sourceList.filter(
        (t) => matchesFilter(t, activeFilter) && matchesSearchQuery(t, searchQuery),
      ),
    [sourceList, activeFilter, searchQuery],
  );

  const handleClearFilters = () => {
    setSearchQuery('');
    setActiveFilter('all');
  };

  const handleFactCheck = async (ev: TweetEvaluationResult, forceRefresh = false) => {
    setCheckingId(ev.tweetId);
    const res = await onFactCheck(toNormalizedTweetPayload(ev), forceRefresh);
    setCheckingId(null);
    if (res.ok) {
      setFactChecks((prev) => ({ ...prev, [ev.tweetId]: res.result }));
      setExpandedFc((prev) => ({ ...prev, [ev.tweetId]: true }));
      if (res.result.errorMessage) {
        onNotify('error', res.result.summaryZh || res.result.errorMessage);
      } else {
        onNotify('success', `联网核查完成：${res.result.verdictLabelZh}`);
      }
    } else {
      onNotify('error', res.error || '联网核查失败');
    }
  };

  const handleLocate = async (ev: TweetEvaluationResult) => {
    const res = await scrollToTweetOrOpen(ev.tweetId, ev.authorHandle);
    if (res.scrolled) {
      onNotify('info', '已在当前 X 页面定位该推文');
    } else {
      onNotify('info', '已在新标签页打开推文链接');
    }
  };

  const handleTrust = async (ev: TweetEvaluationResult) => {
    setBusyId(ev.tweetId);
    const res = await onTrust({
      handle: ev.authorHandle,
      displayName: ev.authorDisplayName,
      userId: ev.authorUserId,
      tweetId: ev.tweetId,
    });
    setBusyId(null);
    if (res.ok) {
      onNotify('success', `已信任 @${ev.authorHandle} 并加入白名单`);
    } else {
      onNotify('error', res.error || '信任作者失败');
    }
  };

  const handleStage = async (ev: TweetEvaluationResult) => {
    setBusyId(ev.tweetId);
    const res = await onStage({
      handle: ev.authorHandle,
      displayName: ev.authorDisplayName,
      userId: ev.authorUserId,
      reason: ev.primaryReason || '净化日志手动加入',
      dimensionId: ev.primaryDimensionId,
      confidence: ev.primaryProbability ?? 0.8,
      sourceTweetId: ev.tweetId,
      sourceTweetSnippet: ev.tweetSnippet,
      flaggedCount: 1,
    });
    setBusyId(null);
    if (res.ok) {
      onNotify('success', `已将 @${ev.authorHandle} 加入待拉黑队列`);
    } else {
      onNotify('error', res.error || '加入队列失败');
    }
  };

  return (
    <div className="space-y-3" data-testid="tab-hidden-log">
      {/* 2-Pill Mode Toggle: Hidden Only vs All Scanned Records */}
      <fieldset
        className="m-0 grid min-w-0 grid-cols-2 gap-1 rounded-xl border border-slate-800/90 bg-[#11161D] p-1"
        aria-label="切换净化日志范围"
      >
        <button
          type="button"
          data-testid="log-mode-hidden"
          aria-pressed={viewMode === 'hidden'}
          onClick={() => setViewMode('hidden')}
          className={`xp-tabular cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60 ${
            viewMode === 'hidden'
              ? 'bg-[#1D9BF0]/20 text-sky-200 ring-1 ring-[#1D9BF0]/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          仅已净化 ({hiddenTweets.length})
        </button>
        <button
          type="button"
          data-testid="log-mode-all"
          aria-pressed={viewMode === 'all'}
          onClick={() => setViewMode('all')}
          className={`xp-tabular cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60 ${
            viewMode === 'all'
              ? 'bg-[#1D9BF0]/20 text-sky-200 ring-1 ring-[#1D9BF0]/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          全部扫描记录 ({allEvaluations.length})
        </button>
      </fieldset>

      {/* Keyword Search Input */}
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
        />
        <input
          type="search"
          value={searchQuery}
          data-testid="log-search-input"
          aria-label="搜索净化日志"
          placeholder="搜索作者、@handle、推文内容或拦截原因..."
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && searchQuery) {
              e.preventDefault();
              setSearchQuery('');
            }
          }}
          className="w-full rounded-xl border border-slate-800/90 bg-[#11161D] py-2 pr-8 pl-8 text-xs text-slate-100 placeholder-slate-500 transition focus:border-[#1D9BF0]/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/40 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {searchQuery ? (
          <button
            type="button"
            data-testid="log-search-clear"
            aria-label="清空搜索关键词"
            onClick={() => setSearchQuery('')}
            className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      {/* Filter Chips */}
      <fieldset
        className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
        aria-label="按净化维度筛选"
      >
        {FILTER_CHIPS.map((chip) => {
          const active = activeFilter === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              data-testid={`log-filter-${chip.id}`}
              aria-pressed={active}
              onClick={() => setActiveFilter(chip.id)}
              className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60 ${
                active
                  ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/18 text-sky-200'
                  : 'border-slate-800 bg-[#11161D] text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </fieldset>

      {/* Live Result Feedback & Quick Reset Bar */}
      <div
        className={
          hasActiveFilters
            ? 'flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#11161D]/70 px-2.5 py-1.5 text-[11px] text-slate-400'
            : 'sr-only'
        }
      >
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="log-filter-summary"
          className="xp-tabular"
        >
          {hasActiveFilters
            ? `已匹配 ${filtered.length} / ${sourceList.length} 条记录`
            : `共显示 ${filtered.length} 条记录`}
        </span>
        {hasActiveFilters ? (
          <button
            type="button"
            data-testid="log-clear-filters"
            aria-label="清空搜索与维度筛选"
            onClick={handleClearFilters}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-sky-300 transition hover:bg-[#1D9BF0]/15 hover:text-sky-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60"
          >
            <X aria-hidden="true" className="h-3 w-3" />
            <span>重置筛选</span>
          </button>
        ) : null}
      </div>

      {/* Feed List */}
      {filtered.length === 0 ? (
        sourceList.length > 0 && hasActiveFilters ? (
          <EmptyState
            icon={
              trimmedQuery ? (
                <Search aria-hidden="true" className="h-5 w-5 text-slate-400" />
              ) : (
                <Filter aria-hidden="true" className="h-5 w-5 text-slate-400" />
              )
            }
            title={
              trimmedQuery && activeFilter !== 'all'
                ? '未找到同时匹配关键词与该维度的记录'
                : trimmedQuery
                  ? '未找到匹配的日志记录'
                  : '该分类下暂无匹配记录'
            }
            description={`当前共 ${sourceList.length} 条记录，尝试调整关键词或切换筛选维度。`}
            action={
              <button
                type="button"
                data-testid="log-empty-clear-filters"
                onClick={handleClearFilters}
                className="cursor-pointer rounded-lg border border-[#1D9BF0]/40 bg-[#1D9BF0]/15 px-3 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-[#1D9BF0]/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60"
              >
                清空搜索与筛选
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={<Filter aria-hidden="true" className="h-5 w-5 text-slate-400" />}
            title={viewMode === 'hidden' ? '暂无已净化推文记录' : '暂无推文扫描记录'}
            description={
              viewMode === 'hidden' && allEvaluations.length > 0
                ? `近期已扫描 ${allEvaluations.length} 条推文并全部放行，可切换至“全部扫描记录”查看实时打分。`
                : '浏览 X 首页或推文回复区时，XPurify 实时评估与净化的推文会记录于此。'
            }
            action={
              viewMode === 'hidden' && allEvaluations.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    handleClearFilters();
                    setViewMode('all');
                  }}
                  className="cursor-pointer rounded-lg border border-[#1D9BF0]/40 bg-[#1D9BF0]/15 px-3 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-[#1D9BF0]/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60"
                >
                  查看全部 {allEvaluations.length} 条扫描记录
                </button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className="space-y-2.5">
          {filtered.map((ev) => {
            const fc = factChecks[ev.tweetId];
            const isFcExpanded = Boolean(expandedFc[ev.tweetId]);
            const isChecking = checkingId === ev.tweetId;
            const isBusy = busyId === ev.tweetId;

            const triggeredScores = ev.scores
              .filter((s) => !s.isPositive && s.triggered)
              .sort((a, b) => b.probability - a.probability);
            const topNonTriggeredScores =
              viewMode === 'all' && triggeredScores.length === 0
                ? ev.scores
                    .filter((s) => !s.isPositive)
                    .sort((a, b) => b.probability - a.probability)
                    .slice(0, 2)
                : [];
            const builderScore =
              typeof ev.builderProbability === 'number'
                ? ev.builderProbability
                : ev.scores.find((s) => s.id === 'genuine_builder')?.probability;

            const isPromotedAd = ev.source === 'promoted_ad';

            const statusBadge = isPromotedAd
              ? {
                  label: '推广广告 · $0',
                  cls: 'border-slate-700/80 bg-slate-800/80 text-slate-300',
                }
              : ev.action === 'keep'
                ? ev.protectedByBuilder
                  ? {
                      label: '✦ Builder 保护',
                      cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
                    }
                  : ev.source === 'error_fallback'
                    ? {
                        label: '判定异常',
                        cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
                      }
                    : {
                        label: '已放行',
                        cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                      }
                : ev.action === 'stage_block'
                  ? {
                      label: '已净化 · 入队列',
                      cls: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
                    }
                  : {
                      label: '已净化',
                      cls: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
                    };

            return (
              <article
                key={ev.tweetId}
                data-testid={`hidden-tweet-${ev.tweetId}`}
                data-action={ev.action}
                className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3 space-y-2"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {ev.authorDisplayName || ev.authorHandle}
                    </span>
                    <span className="truncate text-[11px] text-slate-400">@{ev.authorHandle}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-slate-500">
                    {viewMode === 'all' ? (
                      <span
                        className={`rounded border px-1.5 py-0.5 font-medium ${statusBadge.cls}`}
                      >
                        {statusBadge.label}
                      </span>
                    ) : null}
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-slate-400">
                      {SOURCE_LABELS[ev.source] ?? '已评估'}
                    </span>
                    <span>{formatRelativeTime(ev.evaluatedAt)}</span>
                  </div>
                </div>

                {/* Snippet */}
                <p className="text-xs leading-relaxed text-slate-300 break-words">
                  {ev.tweetSnippet}
                </p>

                {/* Scores */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {isPromotedAd ? (
                    <span
                      data-testid={`promoted-badge-${ev.tweetId}`}
                      className="inline-flex items-center rounded-md border border-slate-700/80 bg-slate-800/75 px-1.5 py-0.5 text-[11px] font-medium text-slate-300"
                    >
                      推广广告 · $0
                    </span>
                  ) : triggeredScores.length > 0 ? (
                    triggeredScores.map((s) => (
                      <ReasonBadge
                        key={s.id}
                        label={s.label}
                        dimensionId={s.id}
                        probability={s.probability}
                      />
                    ))
                  ) : ev.primaryReason && ev.action !== 'keep' ? (
                    <ReasonBadge
                      label={ev.primaryReason}
                      dimensionId={ev.primaryDimensionId}
                      probability={ev.primaryProbability}
                    />
                  ) : topNonTriggeredScores.length > 0 ? (
                    topNonTriggeredScores.map((s) => (
                      <ProbabilityPill
                        key={s.id}
                        label={s.label}
                        probability={s.probability}
                        tone="slate"
                      />
                    ))
                  ) : null}

                  {!isPromotedAd && typeof builderScore === 'number' ? (
                    <ProbabilityPill label="真工程师" probability={builderScore} tone="emerald" />
                  ) : null}

                  {!isPromotedAd && ev.escalatedAuthor ? (
                    <span className="rounded-md border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                      累犯升级
                    </span>
                  ) : null}
                </div>

                {/* Concise Error Diagnostic Note */}
                {ev.errorMessage ? (
                  <div
                    data-testid={`eval-error-${ev.tweetId}`}
                    className="flex items-start gap-1.5 rounded-lg border border-rose-500/35 bg-rose-950/35 px-2.5 py-1.5 text-[11px] text-rose-200"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-rose-400" />
                    <span className="break-words">判定异常：{ev.errorMessage}</span>
                  </div>
                ) : null}

                {/* Inline Expandable Fact-Check Result */}
                {fc
                  ? (() => {
                      const isFcError = Boolean(fc.errorMessage);
                      const groundingChips = isFcError ? [] : extractSafeGroundingChips(fc);
                      return (
                        <div
                          data-testid={`fact-check-result-${ev.tweetId}`}
                          data-status={isFcError ? 'error' : 'loaded'}
                          className={`rounded-lg border p-2.5 text-[11px] ${
                            isFcError
                              ? 'border-rose-500/40 bg-rose-950/35'
                              : 'border-sky-500/30 bg-[#0B0F14]/90'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedFc((prev) => ({ ...prev, [ev.tweetId]: !isFcExpanded }))
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-1.5">
                              {isFcError ? (
                                <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5 text-[#1D9BF0]" />
                              )}
                              <span
                                className={`font-semibold ${
                                  isFcError ? 'text-rose-100' : 'text-slate-100'
                                }`}
                              >
                                {isFcError ? '联网核查失败' : '联网核查结论'}
                              </span>
                              {!isFcError ? (
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${VERDICT_TONES[fc.verdict] ?? VERDICT_TONES.unverifiable}`}
                                >
                                  {fc.verdictLabelZh ||
                                    FACT_CHECK_VERDICT_LABELS_ZH[fc.verdict] ||
                                    '核查结论'}
                                </span>
                              ) : null}
                            </div>
                            {isFcExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                            )}
                          </button>

                          {isFcExpanded ? (
                            <div
                              className={`mt-2 space-y-2 border-t pt-2 ${
                                isFcError ? 'border-rose-500/25' : 'border-slate-800/80'
                              }`}
                            >
                              <p
                                className={`leading-relaxed ${
                                  isFcError ? 'text-rose-200' : 'text-slate-200'
                                }`}
                              >
                                {fc.summaryZh || fc.errorMessage}
                              </p>
                              {isFcError &&
                              fc.summaryZh &&
                              fc.errorMessage &&
                              fc.errorMessage !== fc.summaryZh ? (
                                <p className="text-[10px] text-rose-300/80">{fc.errorMessage}</p>
                              ) : null}
                              {!isFcError && fc.timelineNoteZh ? (
                                <p className="rounded bg-slate-900/90 px-2 py-1 text-[10px] text-amber-200/90">
                                  时间线核验：{fc.timelineNoteZh}
                                </p>
                              ) : null}

                              {!isFcError && fc.citations.length > 0 ? (
                                <div className="space-y-1">
                                  <div className="text-[10px] font-medium text-slate-400">
                                    核查来源 ({fc.citations.length})
                                  </div>
                                  <ul className="space-y-1">
                                    {fc.citations.map((cite) => (
                                      <li key={`${cite.url}-${cite.title ?? ''}`}>
                                        <button
                                          type="button"
                                          onClick={() => openExternalUrl(cite.url)}
                                          className="inline-flex max-w-full cursor-pointer items-center gap-1 text-left text-[11px] text-[#1D9BF0] hover:underline"
                                        >
                                          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                          <span className="truncate">{cite.title || cite.url}</span>
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}

                              {!isFcError && groundingChips.length > 0 ? (
                                <div
                                  className="space-y-1"
                                  data-testid={`grounding-chips-${ev.tweetId}`}
                                >
                                  <div className="text-[10px] font-medium text-slate-400">
                                    Google 搜索建议
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {groundingChips.map((chip) => (
                                      <button
                                        key={`${chip.url}-${chip.label}`}
                                        type="button"
                                        onClick={() => openExternalUrl(chip.url)}
                                        className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-slate-700/90 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-200 hover:border-[#1D9BF0]/50 hover:text-sky-200"
                                      >
                                        <Search className="h-2.5 w-2.5 shrink-0 text-[#1D9BF0]" />
                                        <span className="truncate">{chip.label}</span>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              <div className="xp-tabular flex items-center justify-between gap-2 pt-0.5 text-[10px] text-slate-500">
                                <div className="flex items-center gap-2">
                                  <span>模型：{fc.modelUsed}</span>
                                  {!isFcError && typeof fc.estimatedCostUsd === 'number' ? (
                                    <span>费用：{formatUsd(fc.estimatedCostUsd)}</span>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  disabled={isChecking}
                                  data-testid={`btn-retry-fact-check-${ev.tweetId}`}
                                  onClick={() => void handleFactCheck(ev, true)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`h-2.5 w-2.5 ${isChecking ? 'animate-spin' : ''}`}
                                  />
                                  <span>重新核查</span>
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })()
                  : null}

                {/* Action Bar */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleLocate(ev)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700/80"
                  >
                    <Crosshair className="h-3 w-3 text-sky-400" />
                    <span>定位推文</span>
                  </button>

                  {!isPromotedAd ? (
                    <>
                      <button
                        type="button"
                        disabled={isChecking}
                        onClick={() => void handleFactCheck(ev)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#1D9BF0]/35 bg-[#1D9BF0]/12 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-[#1D9BF0]/22 disabled:opacity-55"
                      >
                        {isChecking ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Search className="h-3 w-3" />
                        )}
                        <span>{isChecking ? '核查中...' : '联网核查'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTrust(ev)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/22 disabled:opacity-50"
                      >
                        <UserCheck className="h-3 w-3" />
                        <span>信任作者</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleStage(ev)}
                        className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/22 disabled:opacity-50"
                      >
                        <ShieldPlus className="h-3 w-3" />
                        <span>入拉黑队列</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
