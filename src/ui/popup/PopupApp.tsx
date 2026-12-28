import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Clock,
  Eye,
  Home,
  Image as ImageIcon,
  MessageSquare,
  PanelRightOpen,
  PauseCircle,
  Play,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { INTENSITY_PRESET_CONFIGS, SNOOZE_PRESET_OPTIONS } from '@shared/constants';
import {
  buildIntensityPresetPatch,
  countActionableQueueItems,
  formatRemainingSnoozeZh,
  getRemainingSnoozeMs,
  isCircuitBreakerActive,
  isFilteringSnoozed,
} from '@shared/storage';
import type { FilterIntensityPreset } from '@shared/types';
import {
  ApiKeyMissingBanner,
  BrandMark,
  CircuitBreakerBanner,
  ToggleSwitch,
} from '@ui/shared/components';
import {
  formatUsd,
  openOptionsPage,
  openSidePanelFromUi,
  queryActiveTabTarget,
  type ActiveTabTarget,
} from '@ui/shared/runtime';
import { useDashboard, type MutationOutcome } from '@ui/shared/useDashboard';

export function PopupApp() {
  const { snapshot, loading, error, refresh, updateSettings, toggleEnabled, resetCircuitBreaker } =
    useDashboard({ recentLimit: 20 });

  const [openingPanel, setOpeningPanel] = useState(false);
  const [resettingBreaker, setResettingBreaker] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const activeTabTargetRef = useRef<ActiveTabTarget>({});

  useEffect(() => {
    let active = true;
    void queryActiveTabTarget().then((target) => {
      if (active) {
        activeTabTargetRef.current = target;
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const settings = snapshot?.settings;
  const snoozed = settings ? isFilteringSnoozed(settings, nowMs) : false;
  const remainingSnoozeMs = settings ? getRemainingSnoozeMs(settings, nowMs) : 0;

  useEffect(() => {
    const snoozeUntil = settings?.snoozeUntil;
    if (!settings?.enabled || typeof snoozeUntil !== 'number') return;

    const tick = () => {
      const current = Date.now();
      setNowMs(current);
      if (current >= snoozeUntil) {
        void refresh(true);
      }
    };

    const timer = window.setInterval(tick, 10_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [settings?.enabled, settings?.snoozeUntil, refresh]);

  const handleSnooze = (minutes: number) => {
    const now = Date.now();
    setNowMs(now);
    const until = now + minutes * 60_000;
    void runSettingsMutation(() => updateSettings({ snoozeUntil: until }), '临时暂停失败');
  };

  const handleResumeSnooze = () => {
    setNowMs(Date.now());
    void runSettingsMutation(() => updateSettings({ snoozeUntil: 0 }), '恢复净化失败');
  };

  const hasApiKey = Boolean(settings?.api.geminiApiKey.trim());
  const apiTier = settings?.api.apiTier ?? 'paid';
  const pendingQueueCount = snapshot ? countActionableQueueItems(snapshot.stagingQueue) : 0;
  const todayHidden = snapshot?.todayStats.hiddenTweets ?? 0;
  const todayCost = snapshot?.todayStats.estimatedCostUsd ?? 0;
  const savedCalls = snapshot
    ? snapshot.todayStats.cacheHits + snapshot.todayStats.localMuteHits
    : 0;

  const breakerActive = snapshot ? isCircuitBreakerActive(snapshot.circuitBreaker) : false;

  const handleOpenSidePanel = () => {
    // Call synchronously inside user click gesture BEFORE any await so Chrome MV3
    // permits chrome.sidePanel.open({ windowId | tabId }) directly.
    const openPromise = openSidePanelFromUi(activeTabTargetRef.current);
    setOpeningPanel(true);
    setActionError(null);
    void openPromise.then((res) => {
      setOpeningPanel(false);
      if (!res.ok) {
        setActionError(res.error);
      }
    });
  };

  const handleResetBreaker = async () => {
    setResettingBreaker(true);
    setActionError(null);
    const res = await resetCircuitBreaker();
    setResettingBreaker(false);
    if (!res.ok && res.error) {
      setActionError(res.error);
    }
  };

  const runSettingsMutation = async (
    action: () => Promise<MutationOutcome>,
    fallbackError: string,
  ) => {
    setActionError(null);
    const res = await action();
    if (!res.ok) {
      setActionError(res.error || fallbackError);
    }
  };

  const apiStatusDot = !settings
    ? { dot: 'bg-slate-500', text: '连接中...', textCls: 'text-slate-400' }
    : !hasApiKey
      ? { dot: 'bg-amber-400', text: '未配置 Key', textCls: 'text-amber-300' }
      : apiTier === 'paid'
        ? { dot: 'bg-emerald-400', text: '已连接 · 付费层', textCls: 'text-emerald-300' }
        : { dot: 'bg-sky-400', text: '已连接 · 免费层', textCls: 'text-sky-300' };

  const imageResolution = settings?.api.imageResolution ?? 'low';
  const imageVisionEnabled = imageResolution !== 'off';
  const activePreset = settings?.filter.intensityPreset;
  const activePresetCfg =
    activePreset && activePreset !== 'custom'
      ? INTENSITY_PRESET_CONFIGS[activePreset]
      : undefined;

  return (
    <div className="w-[360px] bg-[#0B0F14] text-slate-100 select-none">
      {/* Top Header */}
      <header className="flex items-center justify-between gap-2 border-b border-slate-800/90 bg-[#11161D] px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandMark size={28} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="text-sm font-semibold tracking-tight text-slate-50">XPurify</h1>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                净化器
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px]" data-testid="api-status">
              <span className={`h-1.5 w-1.5 rounded-full ${apiStatusDot.dot}`} />
              <span className={apiStatusDot.textCls}>{apiStatusDot.text}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`text-[11px] font-medium ${
              snoozed ? 'text-amber-300' : 'text-slate-400'
            }`}
            data-testid="popup-master-status"
          >
            {!settings?.enabled ? '已暂停' : snoozed ? '暂休中' : '已开启'}
          </span>
          <ToggleSwitch
            checked={Boolean(settings?.enabled)}
            disabled={loading || !settings}
            label="切换 XPurify 总开关"
            testId="popup-master-toggle"
            onChange={() => {
              void runSettingsMutation(() => toggleEnabled(), '切换总开关失败');
            }}
          />
        </div>
      </header>

      <main className="space-y-3 p-3.5">
        {/* Loading / Error State */}
        {loading && !snapshot ? (
          <div className="space-y-2.5 py-2" data-testid="popup-loading">
            <div className="grid grid-cols-3 gap-2">
              <div className="h-16 animate-pulse rounded-xl bg-slate-800/60" />
              <div className="h-16 animate-pulse rounded-xl bg-slate-800/60" />
              <div className="h-16 animate-pulse rounded-xl bg-slate-800/60" />
            </div>
            <div className="h-28 animate-pulse rounded-xl bg-slate-800/60" />
          </div>
        ) : error && !snapshot ? (
          <div className="rounded-xl border border-rose-500/35 bg-rose-950/35 p-3 text-xs text-rose-200">
            <div className="flex items-center gap-1.5 font-medium text-rose-100">
              <AlertCircle className="h-4 w-4 text-rose-400" />
              <span>无法读取扩展状态</span>
            </div>
            <p className="mt-1 text-[11px] text-rose-200/80">{error}</p>
            <button
              type="button"
              onClick={() => void refresh(false)}
              className="mt-2 cursor-pointer rounded-md bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/35"
            >
              重试连接
            </button>
          </div>
        ) : snapshot && settings ? (
          <>
            {/* Circuit Breaker Mini Alert */}
            {breakerActive ? (
              <CircuitBreakerBanner
                state={snapshot.circuitBreaker}
                compact
                resetting={resettingBreaker}
                onReset={() => void handleResetBreaker()}
              />
            ) : null}

            {/* Missing API Key Banner */}
            {!hasApiKey ? <ApiKeyMissingBanner onOpenSettings={openOptionsPage} /> : null}

            {/* Action Error */}
            {actionError ? (
              <div
                role="alert"
                data-testid="popup-action-error"
                className="rounded-lg border border-rose-500/35 bg-rose-950/50 px-2.5 py-1.5 text-[11px] text-rose-200"
              >
                {actionError}
              </div>
            ) : null}

            {/* Temporary Pause / Snooze Control */}
            {settings.enabled ? (
              snoozed ? (
                <section
                  data-testid="popup-snoozed-banner"
                  aria-label="临时暂停状态"
                  className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-950/35 px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <PauseCircle className="h-4 w-4 shrink-0 text-amber-400" />
                    <div className="min-w-0">
                      <div
                        data-testid="popup-snooze-remaining"
                        className="truncate text-xs font-medium text-amber-200"
                      >
                        已暂停 · 剩余 {formatRemainingSnoozeZh(remainingSnoozeMs)}
                      </div>
                      <div className="text-[10px] text-amber-200/70">
                        到期后将自动恢复信息流净化
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="btn-snooze-resume"
                    onClick={handleResumeSnooze}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/30 active:scale-[0.98]"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>立即恢复</span>
                  </button>
                </section>
              ) : (
                <section
                  data-testid="popup-snooze-bar"
                  aria-label="临时暂停净化"
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#11161D] px-2.5 py-1.5"
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    <span>临时暂停</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {SNOOZE_PRESET_OPTIONS.map((opt) => (
                      <button
                        key={opt.minutes}
                        type="button"
                        data-testid={opt.testId}
                        onClick={() => handleSnooze(opt.minutes)}
                        className="cursor-pointer rounded-md border border-slate-700/80 bg-[#0B0F14] px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-amber-500/45 hover:bg-amber-500/10 hover:text-amber-200 active:scale-[0.98]"
                      >
                        {opt.labelZh}
                      </button>
                    ))}
                  </div>
                </section>
              )
            ) : null}

            {/* 3-Tile Compact Metrics Strip */}
            <section className="grid grid-cols-3 gap-2" aria-label="今日关键指标">
              <div className="rounded-xl border border-slate-800/90 bg-[#11161D] px-2.5 py-2.5">
                <div className="flex items-center gap-1 text-[10px] text-slate-400">
                  <Sparkles className="h-3 w-3 text-[#1D9BF0]" />
                  <span>今日已净化</span>
                </div>
                <div
                  className="xp-tabular mt-1 text-lg font-semibold leading-tight text-slate-50"
                  data-testid="metric-today-hidden"
                >
                  {todayHidden}
                </div>
                <div className="xp-tabular mt-0.5 text-[10px] text-emerald-400/90">
                  省 {savedCalls} 次调用
                </div>
              </div>

              <div className="rounded-xl border border-slate-800/90 bg-[#11161D] px-2.5 py-2.5">
                <div className="flex items-center gap-1 text-[10px] text-slate-400">
                  <ShieldCheck className="h-3 w-3 text-rose-400" />
                  <span>待拉黑队列</span>
                </div>
                <div
                  className={`xp-tabular mt-1 text-lg font-semibold leading-tight ${
                    pendingQueueCount > 0 ? 'text-rose-300' : 'text-slate-50'
                  }`}
                  data-testid="metric-pending-queue"
                >
                  {pendingQueueCount}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  {snapshot.batchState.running ? '批量执行中' : '待人工审核'}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800/90 bg-[#11161D] px-2.5 py-2.5">
                <div className="flex items-center gap-1 text-[10px] text-slate-400">
                  <Eye className="h-3 w-3 text-emerald-400" />
                  <span>今日预估费用</span>
                </div>
                <div
                  className="xp-tabular mt-1 text-base font-semibold leading-tight text-emerald-300"
                  data-testid="metric-today-cost"
                >
                  {formatUsd(todayCost)}
                </div>
                <div className="xp-tabular mt-0.5 text-[10px] text-slate-400">
                  {snapshot.todayStats.stage1Calls} 次判定
                </div>
              </div>
            </section>

            {/* Quick 3-Level Intensity Segmented Control */}
            <section
              className="rounded-xl border border-slate-800/90 bg-[#11161D] p-2.5"
              data-testid="popup-intensity-bar"
              aria-label="净化强度档位"
            >
              <div className="mb-1.5 flex items-center justify-between px-0.5 text-[11px]">
                <span className="font-medium text-slate-300">净化强度</span>
                {activePreset === 'custom' ? (
                  <span
                    data-testid="popup-intensity-custom"
                    className="rounded-full border border-amber-500/35 bg-amber-500/15 px-1.5 py-0 text-[10px] font-medium text-amber-200"
                  >
                    自定义
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-500">
                    {activePresetCfg?.labelZh ?? INTENSITY_PRESET_CONFIGS.balanced.labelZh}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#0B0F14] p-1">
                {(['gentle', 'balanced', 'strict'] as const).map(
                  (presetId: Exclude<FilterIntensityPreset, 'custom'>) => {
                    const cfg = INTENSITY_PRESET_CONFIGS[presetId];
                    const selected = settings.filter.intensityPreset === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        data-testid={`popup-intensity-${presetId}`}
                        aria-pressed={selected}
                        onClick={() =>
                          void runSettingsMutation(
                            () => updateSettings(buildIntensityPresetPatch(presetId)),
                            '切换净化强度失败',
                          )
                        }
                        className={`cursor-pointer rounded-md py-1 text-[11px] font-medium transition ${
                          selected
                            ? 'bg-[#1D9BF0]/22 text-sky-200 ring-1 ring-[#1D9BF0]/45'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {cfg.shortLabelZh}
                      </button>
                    );
                  },
                )}
              </div>
            </section>

            {/* Quick Toggles */}
            <section className="rounded-xl border border-slate-800/90 bg-[#11161D] divide-y divide-slate-800/70">
              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <Home className="h-3.5 w-3.5 text-sky-400" />
                  <div>
                    <div className="text-xs font-medium text-slate-100">For You 首页</div>
                    <div className="text-[10px] text-slate-400">自动净化首页推荐信息流</div>
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  checked={settings.filter.scope.scanForYou}
                  label="For You 首页开关"
                  testId="toggle-scan-for-you"
                  onChange={(next) =>
                    void runSettingsMutation(
                      () => updateSettings({ filter: { scope: { scanForYou: next } } }),
                      '更新首页扫描开关失败',
                    )
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-3.5 w-3.5 text-purple-400" />
                  <div>
                    <div className="text-xs font-medium text-slate-100">推文回复区</div>
                    <div className="text-[10px] text-slate-400">重点拦截 AI 自动回复 Bot</div>
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  checked={settings.filter.scope.scanReplies}
                  label="推文回复区开关"
                  testId="toggle-scan-replies"
                  onChange={(next) =>
                    void runSettingsMutation(
                      () => updateSettings({ filter: { scope: { scanReplies: next } } }),
                      '更新回复区扫描开关失败',
                    )
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <ImageIcon className="h-3.5 w-3.5 text-emerald-400" />
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-100">
                      <span>低清审图 (low)</span>
                      <span className="rounded bg-slate-800 px-1 py-0.5 text-[10px] font-normal text-slate-400">
                        {imageResolution === 'medium'
                          ? 'medium · 560 tok'
                          : imageResolution === 'low'
                            ? '280 tok'
                            : '已关闭'}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400">多模态识别截图标题党与旧图</div>
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  tone="emerald"
                  checked={imageVisionEnabled}
                  label="低清审图开关"
                  testId="toggle-image-vision"
                  onChange={(next) =>
                    void runSettingsMutation(
                      () =>
                        updateSettings({
                          api: { imageResolution: next ? 'low' : 'off' },
                        }),
                      '更新审图设置失败',
                    )
                  }
                />
              </div>
            </section>
          </>
        ) : null}

        {/* Action CTAs */}
        <footer className="space-y-2 pt-0.5">
          <button
            type="button"
            disabled={openingPanel}
            data-testid="btn-open-sidepanel"
            onClick={handleOpenSidePanel}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#1D9BF0] px-3.5 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#1a8cd8] active:scale-[0.99] disabled:opacity-60"
          >
            <PanelRightOpen className="h-4 w-4" />
            <span>{openingPanel ? '正在打开侧边栏...' : '打开侧边栏控制台'}</span>
          </button>

          <button
            type="button"
            data-testid="btn-open-options"
            onClick={openOptionsPage}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-[#11161D] px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-[#161D26] hover:text-slate-100"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>打开完整设置</span>
          </button>
        </footer>
      </main>
    </div>
  );
}
