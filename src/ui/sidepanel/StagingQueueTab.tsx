import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckSquare,
  Clock,
  ExternalLink,
  EyeOff,
  Pause,
  Play,
  ShieldCheck,
  Square,
  StopCircle,
  UserCheck,
  VolumeX,
  X,
} from 'lucide-react';
import { isCircuitBreakerActive } from '@shared/storage';
import type {
  BatchExecutionState,
  CircuitBreakerState,
  NativeActionPreference,
  SafetyConfig,
  StagingQueueItem,
} from '@shared/types';
import {
  AuthorAvatar,
  EmptyState,
  ProbabilityPill,
  ReasonBadge,
} from '@ui/shared/components';
import {
  buildProfileUrl,
  formatCountdown,
  formatRelativeTime,
  openExternalUrl,
} from '@ui/shared/runtime';
import type { MutationOutcome } from '@ui/shared/useDashboard';

interface StagingQueueTabProps {
  items: StagingQueueItem[];
  batchState: BatchExecutionState;
  circuitBreaker: CircuitBreakerState;
  safety: SafetyConfig;
  onExecuteSingle: (
    handle: string,
    actionType: NativeActionPreference,
    sourceTweetId?: string,
  ) => Promise<MutationOutcome>;
  onStartBatch: (
    actionType: NativeActionPreference,
    handles?: string[],
  ) => Promise<MutationOutcome>;
  onPauseBatch: () => Promise<MutationOutcome>;
  onResumeBatch: () => Promise<MutationOutcome>;
  onCancelBatch: () => Promise<MutationOutcome>;
  onTrust: (input: {
    handle: string;
    displayName?: string;
    userId?: string;
    tweetId?: string;
  }) => Promise<MutationOutcome>;
  onDismiss: (handle: string) => Promise<MutationOutcome>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

const STATUS_BADGE: Record<
  StagingQueueItem['status'],
  { label: string; cls: string }
> = {
  pending: { label: '待审核', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  in_progress: { label: '执行中', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  blocked: { label: '已拉黑', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  muted: { label: '已静音', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  local_muted: { label: '本地屏蔽', cls: 'bg-slate-500/20 text-slate-300 border-slate-500/30' },
  failed: { label: '执行失败', cls: 'bg-red-500/15 text-red-300 border-red-500/35' },
  dismissed: { label: '已忽略', cls: 'bg-slate-700/40 text-slate-400 border-slate-700/60' },
};

const ACTION_TYPE_LABELS: Record<NativeActionPreference, string> = {
  block: 'X 原生拉黑',
  mute: 'X 原生静音',
  local_mute: '本地屏蔽 (0风控)',
};

export function StagingQueueTab({
  items,
  batchState,
  circuitBreaker,
  safety,
  onExecuteSingle,
  onStartBatch,
  onPauseBatch,
  onResumeBatch,
  onCancelBatch,
  onTrust,
  onDismiss,
  onNotify,
}: StagingQueueTabProps) {
  const [selectedHandles, setSelectedHandles] = useState<Set<string>>(() => new Set());
  const [showAllStatuses, setShowAllStatuses] = useState(false);
  const [busyHandle, setBusyHandle] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [pendingConfirmAction, setPendingConfirmAction] = useState<'block' | 'mute' | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const batchActive = batchState.running || batchState.paused;
  const breakerActive = isCircuitBreakerActive(circuitBreaker, nowMs);

  useEffect(() => {
    if (!batchActive || !batchState.nextScheduledAt) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [batchActive, batchState.nextScheduledAt]);

  const actionableItems = useMemo(
    () => items.filter((it) => it.status === 'pending' || it.status === 'failed'),
    [items],
  );

  const visibleItems = useMemo(
    () => (showAllStatuses ? items : actionableItems),
    [items, actionableItems, showAllStatuses],
  );

  // Clean out selections for items no longer actionable
  const validSelected = useMemo(() => {
    const actionableSet = new Set(actionableItems.map((it) => it.handleLower));
    const next: string[] = [];
    for (const h of selectedHandles) {
      if (actionableSet.has(h)) next.push(h);
    }
    return next;
  }, [selectedHandles, actionableItems]);

  const allSelected =
    actionableItems.length > 0 && validSelected.length === actionableItems.length;

  const toggleSelect = (handleLower: string) => {
    setSelectedHandles((prev) => {
      const next = new Set(prev);
      if (next.has(handleLower)) next.delete(handleLower);
      else next.add(handleLower);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedHandles(new Set());
    } else {
      setSelectedHandles(new Set(actionableItems.map((it) => it.handleLower)));
    }
  };

  const targetHandles = validSelected;
  const selectedCount = validSelected.length;
  const activeConfirmAction =
    pendingConfirmAction && selectedCount > 0 && !batchActive && !breakerActive
      ? pendingConfirmAction
      : null;

  useEffect(() => {
    if (pendingConfirmAction && (selectedCount === 0 || batchActive || breakerActive)) {
      setPendingConfirmAction(null);
    }
  }, [pendingConfirmAction, selectedCount, batchActive, breakerActive]);

  const handleStartBatch = async (actionType: NativeActionPreference) => {
    if (targetHandles.length === 0) return;
    setPendingConfirmAction(null);
    setBatchBusy(true);
    const res = await onStartBatch(actionType, targetHandles);
    setBatchBusy(false);
    if (res.ok) {
      setSelectedHandles(new Set());
      onNotify(
        'info',
        `已启动${ACTION_TYPE_LABELS[actionType] ?? actionType}，共 ${targetHandles.length} 个账号`,
      );
    } else {
      onNotify('error', res.error || '启动批量执行失败');
    }
  };

  const handleSingle = async (
    item: StagingQueueItem,
    actionType: NativeActionPreference,
  ) => {
    setBusyHandle(item.handleLower);
    const res = await onExecuteSingle(item.handle, actionType, item.sourceTweetId);
    setBusyHandle(null);
    if (res.ok) {
      onNotify(
        'success',
        `已对 @${item.handle} 执行${ACTION_TYPE_LABELS[actionType] ?? actionType}`,
      );
    } else {
      onNotify('error', res.error || `执行失败：@${item.handle}`);
    }
  };

  const handleTrustItem = async (item: StagingQueueItem) => {
    setBusyHandle(item.handleLower);
    const res = await onTrust({
      handle: item.handle,
      displayName: item.displayName,
      userId: item.userId,
      tweetId: item.sourceTweetId,
    });
    setBusyHandle(null);
    if (res.ok) {
      onNotify('success', `已将 @${item.handle} 加入白名单并移出待审队列`);
    } else {
      onNotify('error', res.error || '加入白名单失败');
    }
  };

  const handleDismissItem = async (item: StagingQueueItem) => {
    setBusyHandle(item.handleLower);
    const res = await onDismiss(item.handle);
    setBusyHandle(null);
    if (res.ok) {
      onNotify('info', `已忽略 @${item.handle}`);
    } else {
      onNotify('error', res.error || '忽略失败');
    }
  };

  const dailyPct = Math.min(100, Math.round((batchState.actionsToday / safety.dailyBlockLimit) * 100));
  const win15Pct = Math.min(
    100,
    Math.round((batchState.actionsLast15Min / safety.window15MinLimit) * 100),
  );
  const remainingDailyQuota = Math.max(0, safety.dailyBlockLimit - batchState.actionsToday);
  const remaining15MinQuota = Math.max(0, safety.window15MinLimit - batchState.actionsLast15Min);
  const progressPct =
    batchState.totalCount > 0
      ? Math.min(
          100,
          Math.round(
            ((batchState.completedCount + batchState.failedCount) / batchState.totalCount) * 100,
          ),
        )
      : 0;

  return (
    <div className="space-y-3" data-testid="tab-staging-queue">
      {/* Quota & Safety Bar */}
      <div
        className="rounded-xl border border-slate-800/90 bg-[#11161D] px-3 py-2.5 text-[11px]"
        data-testid="quota-safety-bar"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className="xp-tabular flex items-center gap-2 text-slate-300">
            <span>
              今日拉黑{' '}
              <strong
                className={
                  dailyPct >= 90
                    ? 'text-rose-400'
                    : dailyPct >= 70
                      ? 'text-amber-300'
                      : 'text-slate-100'
                }
              >
                {batchState.actionsToday}/{safety.dailyBlockLimit}
              </strong>
            </span>
            <span className="text-slate-600">·</span>
            <span>
              15分钟{' '}
              <strong
                className={
                  win15Pct >= 80 ? 'text-amber-300' : 'text-slate-100'
                }
              >
                {batchState.actionsLast15Min}/{safety.window15MinLimit}
              </strong>
            </span>
          </div>
          <div className="xp-tabular flex items-center gap-1 text-slate-400">
            <Clock className="h-3 w-3 text-[#1D9BF0]" />
            <span>
              随机间隔 {safety.minDelaySec}–{safety.maxDelaySec}s
            </span>
          </div>
        </div>
      </div>

      {/* Active Batch Execution Progress Card */}
      {batchActive ? (
        <div
          data-testid="batch-progress-card"
          className="rounded-xl border border-[#1D9BF0]/40 bg-[#11161D] p-3 shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
              <span
                className={`h-2 w-2 rounded-full ${
                  batchState.paused ? 'bg-amber-400' : 'animate-pulse bg-[#1D9BF0]'
                }`}
              />
              <span>{batchState.paused ? '批量队列已暂停' : '批量队列执行中'}</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                {ACTION_TYPE_LABELS[batchState.actionType] ?? batchState.actionType}
              </span>
            </div>
            <span className="xp-tabular text-xs font-semibold text-sky-300">
              {batchState.completedCount}/{batchState.totalCount}
            </span>
          </div>

          {/* Progress Bar */}
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                batchState.paused ? 'bg-amber-400' : 'bg-[#1D9BF0]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <div className="truncate">
              {batchState.currentHandle ? (
                <span>
                  当前处理：<strong className="text-slate-200">@{batchState.currentHandle}</strong>
                </span>
              ) : (
                <span>等待下一次调度</span>
              )}
              {batchState.failedCount > 0 ? (
                <span className="ml-2 text-rose-400">失败 {batchState.failedCount}</span>
              ) : null}
            </div>
            {!batchState.paused && batchState.nextScheduledAt ? (
              <span className="xp-tabular text-sky-300">
                下次执行：{formatCountdown(batchState.nextScheduledAt, nowMs)}
              </span>
            ) : null}
          </div>

          {batchState.lastError ? (
            <p className="mt-1.5 text-[11px] text-rose-300">{batchState.lastError}</p>
          ) : null}

          <div className="mt-2.5 flex items-center gap-2">
            {batchState.paused ? (
              <button
                type="button"
                onClick={async () => {
                  const res = await onResumeBatch();
                  if (!res.ok) onNotify('error', res.error || '继续执行失败');
                }}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-[#1D9BF0]/20 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 ring-1 ring-[#1D9BF0]/40 hover:bg-[#1D9BF0]/30"
              >
                <Play className="h-3 w-3" />
                <span>继续</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const res = await onPauseBatch();
                  if (!res.ok) onNotify('error', res.error || '暂停失败');
                }}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 ring-1 ring-amber-500/35 hover:bg-amber-500/25"
              >
                <Pause className="h-3 w-3" />
                <span>暂停</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                const res = await onCancelBatch();
                if (res.ok) onNotify('info', '已停止批量执行队列');
                else onNotify('error', res.error || '停止失败');
              }}
              className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-200 ring-1 ring-rose-500/35 hover:bg-rose-500/25"
            >
              <StopCircle className="h-3 w-3" />
              <span>停止</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Batch Action Toolbar */}
      <div className="rounded-xl border border-slate-800/90 bg-[#11161D] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <button
            type="button"
            disabled={actionableItems.length === 0}
            onClick={toggleSelectAll}
            className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {allSelected ? (
              <CheckSquare className="h-3.5 w-3.5 text-[#1D9BF0]" />
            ) : (
              <Square className="h-3.5 w-3.5 text-slate-500" />
            )}
            <span>
              {validSelected.length > 0
                ? `已选 ${validSelected.length} / ${actionableItems.length}`
                : `全选待处理 (${actionableItems.length})`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowAllStatuses((prev) => !prev)}
            className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            {showAllStatuses ? '仅看未处理' : `查看全部 (${items.length})`}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            data-testid="btn-batch-block"
            title="批量执行 X 原生拉黑（遵守安全间隔与限额保护）"
            disabled={
              batchBusy || batchActive || breakerActive || selectedCount === 0
            }
            onClick={() => setPendingConfirmAction('block')}
            className={`inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-1.5 py-1.5 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40 ${
              activeConfirmAction === 'block'
                ? 'border-rose-400/70 bg-rose-500/30'
                : 'border-rose-500/35 bg-rose-500/15'
            }`}
          >
            <Ban className="h-3 w-3 shrink-0" />
            <span className="xp-tabular">
              {selectedCount > 0 ? `批量拉黑 (${selectedCount})` : '批量拉黑'}
            </span>
          </button>

          <button
            type="button"
            data-testid="btn-batch-mute"
            title="批量执行 X 原生静音 Mute（遵守安全间隔保护）"
            disabled={
              batchBusy || batchActive || breakerActive || selectedCount === 0
            }
            onClick={() => setPendingConfirmAction('mute')}
            className={`inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-1.5 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40 ${
              activeConfirmAction === 'mute'
                ? 'border-amber-400/70 bg-amber-500/30'
                : 'border-amber-500/35 bg-amber-500/15'
            }`}
          >
            <VolumeX className="h-3 w-3 shrink-0" />
            <span className="xp-tabular">
              {selectedCount > 0 ? `批量静音 (${selectedCount})` : '批量静音'}
            </span>
          </button>

          <button
            type="button"
            data-testid="btn-batch-local-mute"
            title="批量仅本地屏蔽：0 X接口风控、0 API费用"
            disabled={batchBusy || batchActive || selectedCount === 0}
            onClick={() => void handleStartBatch('local_mute')}
            className="inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-sky-500/35 bg-sky-500/15 px-1.5 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <EyeOff className="h-3 w-3 shrink-0" />
            <span className="xp-tabular">
              {selectedCount > 0 ? `本地屏蔽 (${selectedCount})` : '本地屏蔽(0风控)'}
            </span>
          </button>
        </div>

        {/* Inline Two-Step Confirmation Panel for Native Block / Mute */}
        {activeConfirmAction ? (
          <div
            data-testid="batch-confirm-bar"
            role="region"
            aria-label="批量原生操作确认"
            className={`rounded-lg border p-2.5 text-[11px] space-y-2 ${
              activeConfirmAction === 'block'
                ? 'border-rose-500/40 bg-rose-950/35 text-rose-100'
                : 'border-amber-500/40 bg-amber-950/35 text-amber-100'
            }`}
          >
            <div className="flex items-start gap-1.5">
              <AlertTriangle
                className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                  activeConfirmAction === 'block' ? 'text-rose-400' : 'text-amber-400'
                }`}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium leading-snug">
                  确认对 <strong className="xp-tabular">{selectedCount}</strong> 个账号执行{' '}
                  <strong>{ACTION_TYPE_LABELS[activeConfirmAction]}</strong>？
                </p>
                <p className="xp-tabular text-[10px] text-slate-300">
                  剩余配额：今日{' '}
                  <strong
                    className={
                      remainingDailyQuota < selectedCount ? 'text-amber-300' : 'text-slate-100'
                    }
                  >
                    {remainingDailyQuota}/{safety.dailyBlockLimit}
                  </strong>
                  {' · '}15分钟{' '}
                  <strong
                    className={
                      remaining15MinQuota < selectedCount ? 'text-amber-300' : 'text-slate-100'
                    }
                  >
                    {remaining15MinQuota}/{safety.window15MinLimit}
                  </strong>
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="btn-confirm-batch"
                disabled={batchBusy}
                onClick={() => void handleStartBatch(activeConfirmAction)}
                className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  activeConfirmAction === 'block'
                    ? 'bg-rose-500/30 text-rose-100 ring-1 ring-rose-400/50 hover:bg-rose-500/40'
                    : 'bg-amber-500/30 text-amber-100 ring-1 ring-amber-400/50 hover:bg-amber-500/40'
                }`}
              >
                <span className="xp-tabular">
                  {activeConfirmAction === 'block'
                    ? `确认拉黑 (${selectedCount})`
                    : `确认静音 (${selectedCount})`}
                </span>
              </button>
              <button
                type="button"
                data-testid="btn-cancel-batch-confirm"
                onClick={() => setPendingConfirmAction(null)}
                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-slate-700/80 hover:text-slate-100"
              >
                取消
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Queue Item List */}
      {visibleItems.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck className="h-5 w-5 text-emerald-400" />}
          title="待拉黑队列为空"
          description="当检测到高频 AI 回复 Bot、累计违规累犯或你在信息流中点击“拉黑队列”时，账号会汇总在此由你确认后匀速执行。"
        />
      ) : (
        <div className="space-y-2">
          {visibleItems.map((item) => {
            const isActionable = item.status === 'pending' || item.status === 'failed';
            const isSelected = selectedHandles.has(item.handleLower);
            const isBusy = busyHandle === item.handleLower;
            const statusInfo = STATUS_BADGE[item.status] ?? STATUS_BADGE.pending;

            return (
              <article
                key={item.handleLower}
                data-testid={`queue-item-${item.handleLower}`}
                className={`rounded-xl border p-3 transition ${
                  isSelected
                    ? 'border-[#1D9BF0]/50 bg-[#141D28]'
                    : 'border-slate-800/90 bg-[#11161D]'
                }`}
              >
                <div className="flex items-start gap-2">
                  {isActionable ? (
                    <button
                      type="button"
                      aria-label={`选择 @${item.handle}`}
                      onClick={() => toggleSelect(item.handleLower)}
                      className="mt-1 shrink-0 cursor-pointer text-slate-400 hover:text-slate-100"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-[#1D9BF0]" />
                      ) : (
                        <Square className="h-4 w-4 text-slate-600" />
                      )}
                    </button>
                  ) : null}

                  <AuthorAvatar
                    handle={item.handle}
                    displayName={item.displayName}
                    avatarUrl={item.avatarUrl}
                    size={32}
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-100">
                          {item.displayName || item.handle}
                        </span>
                        <button
                          type="button"
                          onClick={() => openExternalUrl(buildProfileUrl(item.handle))}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[11px] text-slate-400 hover:text-[#1D9BF0]"
                        >
                          <span>@{item.handle}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatRelativeTime(item.updatedAt)}
                      </span>
                    </div>

                    {/* Badges */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <ReasonBadge label={item.reason} dimensionId={item.dimensionId} />
                      <ProbabilityPill probability={item.confidence} />
                      {item.flaggedCount >= 2 ? (
                        <span className="xp-tabular rounded-md border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                          累犯 {item.flaggedCount} 次
                        </span>
                      ) : null}
                      {item.status !== 'pending' ? (
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${statusInfo.cls}`}
                        >
                          {statusInfo.label}
                        </span>
                      ) : null}
                    </div>

                    {/* Source Tweet Snippet */}
                    {item.sourceTweetSnippet ? (
                      <p className="mt-2 line-clamp-2 rounded-lg border border-slate-800/80 bg-[#0B0F14]/75 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-300">
                        {item.sourceTweetSnippet}
                      </p>
                    ) : null}

                    {item.lastError ? (
                      <p className="mt-1.5 text-[11px] text-rose-300">
                        上次失败：{item.lastError}
                      </p>
                    ) : null}
                  </div>
                </div>

                {/* Full-width compact single-row action bar (stays 1-line at 360–420px) */}
                {isActionable ? (
                  <div className="mt-2.5 flex items-center gap-1 border-t border-slate-800/70 pt-2">
                    <button
                      type="button"
                      disabled={isBusy || breakerActive}
                      onClick={() => void handleSingle(item, 'block')}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-rose-500/35 bg-rose-500/12 px-1.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Ban className="h-3 w-3 shrink-0" />
                      <span>拉黑</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || breakerActive}
                      onClick={() => void handleSingle(item, 'mute')}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-amber-500/35 bg-amber-500/12 px-1.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <VolumeX className="h-3 w-3 shrink-0" />
                      <span>静音</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSingle(item, 'local_mute')}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                    >
                      <EyeOff className="h-3 w-3 shrink-0" />
                      <span>仅本地</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTrustItem(item)}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/22 disabled:opacity-40"
                    >
                      <UserCheck className="h-3 w-3 shrink-0" />
                      <span>信任</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDismissItem(item)}
                      className="ml-auto inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded-md border border-slate-700/80 bg-slate-800/60 px-1.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700/80 disabled:opacity-40"
                    >
                      <X className="h-3 w-3 shrink-0" />
                      <span>忽略</span>
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
