import { useRef, useState, type FormEvent } from 'react';
import {
  ClipboardList,
  Eye,
  EyeOff,
  Flame,
  Plus,
  ShieldAlert,
  ShieldPlus,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { normalizeHandle } from '@shared/storage';
import type {
  ActionAuditEntry,
  ActionExecutionMethod,
  AuditActionType,
  AuthorReputation,
  DeepPartial,
  ExtensionSettings,
  StageAuthorInput,
} from '@shared/types';
import { handleTabListKeyDown } from '@ui/shared/a11y';
import { AuthorAvatar, EmptyState, SectionCard } from '@ui/shared/components';
import { formatClockTime, formatRelativeTime } from '@ui/shared/runtime';
import type { MutationOutcome } from '@ui/shared/useDashboard';

interface AuthorsAndListsTabProps {
  settings: ExtensionSettings;
  repeatOffenders: AuthorReputation[];
  auditLog: ActionAuditEntry[];
  onStage: (item: StageAuthorInput) => Promise<MutationOutcome>;
  onTrust: (input: { handle: string; displayName?: string; userId?: string }) => Promise<MutationOutcome>;
  onUntrust: (handle: string) => Promise<MutationOutcome>;
  onLocalMute: (input: { handle: string; displayName?: string; reason?: string }) => Promise<MutationOutcome>;
  onLocalUnmute: (handle: string) => Promise<MutationOutcome>;
  onUpdateSettings: (patch: DeepPartial<ExtensionSettings>) => Promise<MutationOutcome>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

type SubView = 'offenders' | 'lists' | 'audit';

const SUB_VIEW_IDS: readonly SubView[] = ['offenders', 'lists', 'audit'];

const AUDIT_ACTION_LABELS: Record<AuditActionType, { label: string; tone: string }> = {
  native_block: { label: '原生拉黑', tone: 'text-rose-300 bg-rose-500/15 border-rose-500/30' },
  native_mute: { label: '原生静音', tone: 'text-amber-300 bg-amber-500/15 border-amber-500/30' },
  native_unblock: { label: '取消拉黑', tone: 'text-slate-300 bg-slate-700/40 border-slate-600/40' },
  local_mute: { label: '本地屏蔽', tone: 'text-sky-300 bg-sky-500/15 border-sky-500/30' },
  local_unmute: { label: '取消本地屏蔽', tone: 'text-slate-300 bg-slate-700/40 border-slate-600/40' },
  trust_whitelist: { label: '加入白名单', tone: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' },
  untrust_whitelist: { label: '移出白名单', tone: 'text-slate-300 bg-slate-700/40 border-slate-600/40' },
  stage_enqueue: { label: '入待拉黑队列', tone: 'text-purple-300 bg-purple-500/15 border-purple-500/30' },
  stage_dismiss: { label: '忽略队列项', tone: 'text-slate-400 bg-slate-800 border-slate-700' },
  circuit_breaker_trip: { label: '触发风控熔断', tone: 'text-rose-200 bg-rose-600/25 border-rose-500/40' },
  circuit_breaker_reset: { label: '解除风控熔断', tone: 'text-emerald-200 bg-emerald-600/20 border-emerald-500/40' },
};

const METHOD_BADGES: Record<ActionExecutionMethod, { label: string; cls: string }> = {
  dom_visible: { label: '页面菜单', cls: 'bg-sky-500/12 text-sky-300 border-sky-500/30' },
  dom_helper_tab: { label: '主页标签页', cls: 'bg-purple-500/12 text-purple-300 border-purple-500/30' },
  local_only: { label: '本地', cls: 'bg-slate-700/50 text-slate-300 border-slate-600/50' },
  system: { label: '系统', cls: 'bg-slate-800 text-slate-400 border-slate-700' },
};

export function AuthorsAndListsTab({
  settings,
  repeatOffenders,
  auditLog,
  onStage,
  onTrust,
  onUntrust,
  onLocalMute,
  onLocalUnmute,
  onUpdateSettings,
  onNotify,
}: AuthorsAndListsTabProps) {
  const [subView, setSubView] = useState<SubView>('offenders');
  const subTabRefs = useRef<Partial<Record<SubView, HTMLButtonElement | null>>>({});
  const [whitelistInput, setWhitelistInput] = useState('');
  const [localMuteInput, setLocalMuteInput] = useState('');
  const [overrideInput, setOverrideInput] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const localMuteSet = new Set(settings.filter.localMuteHandles);

  const handleAddWhitelist = async (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeHandle(whitelistInput);
    if (!norm) return;
    const res = await onTrust({ handle: norm });
    if (res.ok) {
      setWhitelistInput('');
      onNotify('success', `已添加 @${norm} 到白名单`);
    } else {
      onNotify('error', res.error || '添加白名单失败');
    }
  };

  const handleAddLocalMute = async (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeHandle(localMuteInput);
    if (!norm) return;
    const res = await onLocalMute({ handle: norm, reason: '手动添加本地屏蔽' });
    if (res.ok) {
      setLocalMuteInput('');
      onNotify('success', `已本地屏蔽 @${norm}（$0 API 成本）`);
    } else {
      onNotify('error', res.error || '添加本地屏蔽失败');
    }
  };

  const handleAddOverride = async (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeHandle(overrideInput);
    if (!norm) return;
    const current = settings.filter.unprotectedFollowingHandles;
    if (current.includes(norm)) {
      setOverrideInput('');
      return;
    }
    const res = await onUpdateSettings({
      filter: { unprotectedFollowingHandles: [...current, norm] },
    });
    if (res.ok) {
      setOverrideInput('');
      onNotify('success', `已将 @${norm} 加入已关注例外（允许过滤）`);
    } else {
      onNotify('error', res.error || '更新例外列表失败');
    }
  };

  const handleRemoveOverride = async (handle: string) => {
    const next = settings.filter.unprotectedFollowingHandles.filter((h) => h !== handle);
    const res = await onUpdateSettings({
      filter: { unprotectedFollowingHandles: next },
    });
    if (res.ok) {
      onNotify('info', `已移出例外：@${handle}`);
    } else {
      onNotify('error', res.error || '移除失败');
    }
  };

  return (
    <div className="space-y-3" data-testid="tab-authors-lists">
      {/* Sub-view switcher */}
      <div
        role="tablist"
        aria-orientation="horizontal"
        aria-label="作者与名单子视图"
        className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800/90 bg-[#11161D] p-1"
      >
        {[
          { id: 'offenders' as const, label: '高频累犯', count: repeatOffenders.length },
          { id: 'lists' as const, label: '白名单 & 屏蔽', count: undefined },
          { id: 'audit' as const, label: '操作审计日志', count: auditLog.length },
        ].map((item) => {
          const active = subView === item.id;
          return (
            <button
              key={item.id}
              ref={(el) => {
                subTabRefs.current[item.id] = el;
              }}
              id={`authors-subtab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`authors-subpanel-${item.id}`}
              tabIndex={active ? 0 : -1}
              data-testid={`authors-subtab-${item.id}`}
              onClick={() => setSubView(item.id)}
              onKeyDown={(event) => {
                handleTabListKeyDown({
                  event,
                  ids: SUB_VIEW_IDS,
                  activeId: subView,
                  orientation: 'horizontal',
                  onSelect: setSubView,
                  focusTab: (nextId) => subTabRefs.current[nextId]?.focus(),
                });
              }}
              className={`cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                active
                  ? 'bg-[#1D9BF0]/20 text-sky-200 ring-1 ring-[#1D9BF0]/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>{item.label}</span>
              {typeof item.count === 'number' && item.count > 0 ? (
                <span className="xp-tabular ml-1 text-[10px] opacity-75">({item.count})</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div
        id={`authors-subpanel-${subView}`}
        role="tabpanel"
        aria-labelledby={`authors-subtab-${subView}`}
      >

      {/* Sub-view 1: Top Repeat Offenders */}
      {subView === 'offenders' ? (
        repeatOffenders.length === 0 ? (
          <EmptyState
            icon={<Flame className="h-5 w-5 text-amber-400" />}
            title="暂无高频累犯记录"
            description="当同一账号多次发布低质噪音或 AI 回复 Bot 内容时，会自动累计信誉并展示在此。"
          />
        ) : (
          <div className="space-y-2">
            {repeatOffenders.map((author) => {
              const isLocalMuted =
                author.autoLocalMuted || localMuteSet.has(author.handleLower);
              const isBusy = busyKey === author.handleLower;

              return (
                <article
                  key={author.handleLower}
                  className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3 space-y-2"
                >
                  <div className="flex items-start gap-2.5">
                    <AuthorAvatar
                      handle={author.handle}
                      displayName={author.displayName}
                      avatarUrl={author.avatarUrl}
                      size={32}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="min-w-0">
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {author.displayName || author.handle}
                          </span>
                          <span className="ml-1.5 text-[11px] text-slate-400">
                            @{author.handle}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-slate-500">
                          {formatRelativeTime(author.lastSeenAt)}
                        </span>
                      </div>

                      <div className="xp-tabular mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-300">
                          累犯 {author.flaggedCount} 次
                        </span>
                        {author.aiBotFlags > 0 ? (
                          <span className="rounded border border-purple-500/35 bg-purple-500/15 px-1.5 py-0.5 text-purple-300">
                            AI Bot {author.aiBotFlags}
                          </span>
                        ) : null}
                        {author.hypeFlags > 0 ? (
                          <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                            吹牛/标题党 {author.hypeFlags}
                          </span>
                        ) : null}
                        {isLocalMuted ? (
                          <span className="rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-300">
                            已自动本地屏蔽
                          </span>
                        ) : null}
                      </div>

                      {author.sampleReasons.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {author.sampleReasons.slice(0, 3).map((reason, idx) => (
                            <span
                              key={`${author.handleLower}-r-${idx}`}
                              className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400"
                            >
                              {reason}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyKey(author.handleLower);
                            const res = await onStage({
                              handle: author.handle,
                              displayName: author.displayName,
                              userId: author.userId,
                              avatarUrl: author.avatarUrl,
                              reason: author.sampleReasons[0] || `高频累犯 (${author.flaggedCount}次)`,
                              confidence: 0.9,
                              sourceTweetId: author.lastTweetId || `rep_${author.handleLower}`,
                              sourceTweetSnippet: author.sampleReasons.join(' · '),
                              flaggedCount: author.flaggedCount,
                            });
                            setBusyKey(null);
                            if (res.ok) onNotify('success', `已将 @${author.handle} 送入待拉黑队列`);
                            else onNotify('error', res.error || '入队列失败');
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/22"
                        >
                          <ShieldPlus className="h-3 w-3" />
                          <span>入队列</span>
                        </button>

                        {isLocalMuted ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyKey(author.handleLower);
                              const res = await onLocalUnmute(author.handle);
                              setBusyKey(null);
                              if (res.ok) onNotify('info', `已取消本地屏蔽 @${author.handle}`);
                              else onNotify('error', res.error || '取消失败');
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                          >
                            <Eye className="h-3 w-3" />
                            <span>取消本地屏蔽</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyKey(author.handleLower);
                              const res = await onLocalMute({
                                handle: author.handle,
                                displayName: author.displayName,
                                reason: '高频累犯本地屏蔽',
                              });
                              setBusyKey(null);
                              if (res.ok) onNotify('success', `已本地屏蔽 @${author.handle}`);
                              else onNotify('error', res.error || '操作失败');
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/12 px-2 py-1 text-[11px] text-sky-200 hover:bg-sky-500/22"
                          >
                            <EyeOff className="h-3 w-3" />
                            <span>本地屏蔽</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyKey(author.handleLower);
                            const res = await onTrust({
                              handle: author.handle,
                              displayName: author.displayName,
                              userId: author.userId,
                            });
                            setBusyKey(null);
                            if (res.ok) onNotify('success', `已信任 @${author.handle}`);
                            else onNotify('error', res.error || '操作失败');
                          }}
                          className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/22"
                        >
                          <UserCheck className="h-3 w-3" />
                          <span>信任</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : null}

      {/* Sub-view 2: Whitelist, Local Mute & Following Overrides */}
      {subView === 'lists' ? (
        <div className="space-y-3">
          {/* Whitelist */}
          <SectionCard
            title="白名单（永久免检保护）"
            subtitle="名单内账号永不折叠且消耗 $0 API 费用"
            icon={<Sparkles className="h-4 w-4 text-emerald-400" />}
            tone="emerald"
          >
            <form onSubmit={(e) => void handleAddWhitelist(e)} className="flex gap-1.5">
              <input
                type="text"
                value={whitelistInput}
                aria-label="输入要加入白名单的账号"
                data-testid="input-whitelist-handle"
                onChange={(e) => setWhitelistInput(e.target.value)}
                placeholder="输入 @handle，例如 alice_dev"
                className="min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-[#0B0F14] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500/60 focus:outline-none"
              />
              <button
                type="submit"
                data-testid="btn-add-whitelist"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 py-1.5 text-xs font-medium text-emerald-200 ring-1 ring-emerald-500/35 hover:bg-emerald-500/30"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加</span>
              </button>
            </form>

            {settings.filter.whitelistHandles.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {settings.filter.whitelistHandles.map((h) => (
                  <span
                    key={h}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/60 px-2 py-0.5 text-[11px] text-emerald-200"
                  >
                    <span>@{h}</span>
                    <button
                      type="button"
                      aria-label={`移出白名单 @${h}`}
                      onClick={async () => {
                        const res = await onUntrust(h);
                        if (res.ok) onNotify('info', `已将 @${h} 移出白名单`);
                      }}
                      className="cursor-pointer rounded-full p-0.5 hover:bg-emerald-500/25"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-slate-500">当前暂无自定义白名单账号</p>
            )}
          </SectionCard>

          {/* Local Mute List */}
          <SectionCard
            title="本地屏蔽名单（0 风控 · 0 API 费用）"
            subtitle="不调用 X 接口，直接本地即时折叠该账号所有推文与回复"
            icon={<EyeOff className="h-4 w-4 text-sky-400" />}
          >
            <form onSubmit={(e) => void handleAddLocalMute(e)} className="flex gap-1.5">
              <input
                type="text"
                value={localMuteInput}
                aria-label="输入要本地屏蔽的账号"
                onChange={(e) => setLocalMuteInput(e.target.value)}
                placeholder="输入 @handle 加入本地屏蔽"
                className="min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-[#0B0F14] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0]/60 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#1D9BF0]/20 px-2.5 py-1.5 text-xs font-medium text-sky-200 ring-1 ring-[#1D9BF0]/35 hover:bg-[#1D9BF0]/30"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>屏蔽</span>
              </button>
            </form>

            {settings.filter.localMuteHandles.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {settings.filter.localMuteHandles.map((h) => (
                  <span
                    key={h}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-950/50 px-2 py-0.5 text-[11px] text-sky-200"
                  >
                    <span>@{h}</span>
                    <button
                      type="button"
                      aria-label={`取消本地屏蔽 @${h}`}
                      onClick={async () => {
                        const res = await onLocalUnmute(h);
                        if (res.ok) onNotify('info', `已取消本地屏蔽 @${h}`);
                      }}
                      className="cursor-pointer rounded-full p-0.5 hover:bg-sky-500/25"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-slate-500">当前暂无本地屏蔽账号</p>
            )}
          </SectionCard>

          {/* Following Protection Overrides */}
          <SectionCard
            title="已关注但允许过滤（例外列表）"
            subtitle="即使开启了“自动保护已关注账号”，以下账号仍会被 AI 评估净化"
            icon={<Users className="h-4 w-4 text-amber-400" />}
          >
            <form onSubmit={(e) => void handleAddOverride(e)} className="flex gap-1.5">
              <input
                type="text"
                value={overrideInput}
                aria-label="输入已关注但允许过滤的账号"
                onChange={(e) => setOverrideInput(e.target.value)}
                placeholder="输入已关注但需过滤的 @handle"
                className="min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-[#0B0F14] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-500/60 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1.5 text-xs font-medium text-amber-200 ring-1 ring-amber-500/35 hover:bg-amber-500/30"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加</span>
              </button>
            </form>

            {settings.filter.unprotectedFollowingHandles.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {settings.filter.unprotectedFollowingHandles.map((h) => (
                  <span
                    key={h}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-950/40 px-2 py-0.5 text-[11px] text-amber-200"
                  >
                    <span>@{h}</span>
                    <button
                      type="button"
                      aria-label={`移除例外 @${h}`}
                      onClick={() => void handleRemoveOverride(h)}
                      className="cursor-pointer rounded-full p-0.5 hover:bg-amber-500/25"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-slate-500">当前暂无已关注例外账号</p>
            )}
          </SectionCard>
        </div>
      ) : null}

      {/* Sub-view 3: Action Audit Log */}
      {subView === 'audit' ? (
        auditLog.length === 0 ? (
          <EmptyState
            icon={<ClipboardList className="h-5 w-5 text-slate-400" />}
            title="暂无操作审计日志"
            description="所有原生拉黑、静音、本地屏蔽、白名单与熔断变更都会按时间顺序完整留痕。"
          />
        ) : (
          <div className="space-y-1.5">
            {auditLog.map((entry, idx) => {
              const actionMeta = AUDIT_ACTION_LABELS[entry.action] ?? {
                label: String(entry.action || '操作'),
                tone: 'text-slate-300 bg-slate-800 border-slate-700',
              };
              const methodMeta = entry.method ? METHOD_BADGES[entry.method] : undefined;
              return (
                <div
                  key={entry.id ?? `${entry.timestamp}-${idx}`}
                  className="rounded-xl border border-slate-800/90 bg-[#11161D] px-3 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${actionMeta.tone}`}
                      >
                        {actionMeta.label}
                      </span>
                      {entry.handle ? (
                        <span className="truncate font-semibold text-slate-200">
                          @{entry.handle}
                        </span>
                      ) : null}
                      {!entry.success ? (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-rose-400">
                          <ShieldAlert className="h-3 w-3" />
                          失败
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {methodMeta ? (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${methodMeta.cls}`}
                        >
                          {methodMeta.label}
                        </span>
                      ) : null}
                      <span className="xp-tabular text-[10px] text-slate-500">
                        {formatClockTime(entry.timestamp)}
                      </span>
                    </div>
                  </div>
                  {entry.detail ? (
                    <p className="mt-1 text-[11px] text-slate-400">{entry.detail}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )
      ) : null}
      </div>
    </div>
  );
}
