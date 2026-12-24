import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  FileSearch,
  RefreshCw,
  Settings,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { isCircuitBreakerActive } from '@shared/storage';
import { handleTabListKeyDown } from '@ui/shared/a11y';
import {
  ApiKeyMissingBanner,
  BrandMark,
  CircuitBreakerBanner,
  ToastBanner,
  ToggleSwitch,
  type ToastMessage,
} from '@ui/shared/components';
import { openOptionsPage } from '@ui/shared/runtime';
import { useDashboard } from '@ui/shared/useDashboard';
import { AuthorsAndListsTab } from './AuthorsAndListsTab';
import { HiddenFeedLogTab } from './HiddenFeedLogTab';
import { StagingQueueTab } from './StagingQueueTab';
import { StatsAndCostTab } from './StatsAndCostTab';

export type SidePanelTabId = 'queue' | 'log' | 'authors' | 'stats';

const SIDEPANEL_TAB_IDS: readonly SidePanelTabId[] = ['queue', 'log', 'authors', 'stats'];

export function SidePanelApp() {
  const {
    snapshot,
    loading,
    refreshing,
    error,
    refresh,
    updateSettings,
    toggleEnabled,
    trustAuthor,
    untrustAuthor,
    localMuteAuthor,
    localUnmuteAuthor,
    stageAuthor,
    dismissStagedAuthor,
    executeSingleAction,
    startBatch,
    pauseBatch,
    resumeBatch,
    cancelBatch,
    resetCircuitBreaker,
    requestFactCheck,
  } = useDashboard({ recentLimit: 60 });

  const [activeTab, setActiveTab] = useState<SidePanelTabId>('queue');
  const tabRefs = useRef<Partial<Record<SidePanelTabId, HTMLButtonElement | null>>>({});
  const [resettingBreaker, setResettingBreaker] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback(
    (tone: ToastMessage['tone'], text: string) => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ id: Date.now(), tone, text });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
      }, 3600);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const settings = snapshot?.settings;
  const hasApiKey = Boolean(settings?.api.geminiApiKey.trim());
  const breakerActive = snapshot ? isCircuitBreakerActive(snapshot.circuitBreaker) : false;
  const pendingCount = snapshot
    ? snapshot.stagingQueue.filter((it) => it.status === 'pending' || it.status === 'failed')
        .length
    : 0;
  const hiddenCount = snapshot?.recentHidden.length ?? 0;

  const handleResetBreaker = async () => {
    setResettingBreaker(true);
    const res = await resetCircuitBreaker();
    setResettingBreaker(false);
    if (res.ok) {
      notify('success', '已手动解除风控熔断保护');
    } else {
      notify('error', res.error || '解除熔断失败');
    }
  };

  const tabs: ReadonlyArray<{
    id: SidePanelTabId;
    label: string;
    icon: typeof ShieldAlert;
    badge?: number;
  }> = [
    { id: 'queue', label: '待拉黑队列', icon: ShieldAlert, badge: pendingCount },
    { id: 'log', label: '净化日志', icon: FileSearch, badge: hiddenCount },
    { id: 'authors', label: '作者与名单', icon: Users },
    { id: 'stats', label: '统计与费用', icon: BarChart3 },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0F14] text-slate-100">
      {/* Sticky Top Bar */}
      <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-[#11161D]/95 backdrop-blur">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <BrandMark size={26} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-sm font-semibold tracking-tight text-slate-50">
                  XPurify
                </h1>
                <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 sm:inline">
                  控制台
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                {settings?.enabled ? '实时信息流净化中' : '已暂停净化'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ToggleSwitch
              checked={Boolean(settings?.enabled)}
              disabled={loading || !settings}
              label="切换 XPurify 总开关"
              testId="sidepanel-master-toggle"
              onChange={() => {
                void toggleEnabled().then((res) => {
                  if (!res.ok) notify('error', res.error || '切换失败');
                });
              }}
            />
            <button
              type="button"
              onClick={() => void refresh(false)}
              disabled={refreshing}
              title="刷新数据"
              aria-label="刷新数据"
              className="cursor-pointer rounded-lg border border-slate-800 bg-[#0B0F14] p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100 disabled:opacity-50"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={openOptionsPage}
              title="打开完整设置"
              aria-label="打开完整设置"
              data-testid="btn-sidepanel-settings"
              className="cursor-pointer rounded-lg border border-slate-800 bg-[#0B0F14] p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
            >
              <Settings aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 4-Tab Navigation Bar */}
        <nav
          className="grid grid-cols-4 border-t border-slate-800/80 bg-[#0E1319] px-1.5"
          role="tablist"
          aria-orientation="horizontal"
          aria-label="侧边栏功能切换"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`sidepanel-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`sidepanel-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                data-testid={`sidepanel-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(event) => {
                  handleTabListKeyDown({
                    event,
                    ids: SIDEPANEL_TAB_IDS,
                    activeId: activeTab,
                    orientation: 'horizontal',
                    onSelect: setActiveTab,
                    focusTab: (nextId) => tabRefs.current[nextId]?.focus(),
                  });
                }}
                className={`relative flex cursor-pointer flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium transition ${
                  active ? 'text-[#1D9BF0]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <div className="relative flex items-center gap-1">
                  <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  {typeof tab.badge === 'number' && tab.badge > 0 ? (
                    <span
                      className={`xp-tabular rounded-full px-1.5 py-0 text-[10px] font-semibold leading-tight ${
                        tab.id === 'queue'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {tab.badge > 99 ? '99+' : tab.badge}
                    </span>
                  ) : null}
                </div>
                <span className="truncate">{tab.label}</span>
                {active ? (
                  <span className="absolute right-2 bottom-0 left-2 h-0.5 rounded-full bg-[#1D9BF0]" />
                ) : null}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="flex-1 space-y-3 p-3">
        {/* Toast Banner */}
        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

        {/* Missing API Key Banner */}
        {settings && !hasApiKey ? (
          <ApiKeyMissingBanner onOpenSettings={openOptionsPage} />
        ) : null}

        {/* Circuit Breaker Alert Banner */}
        {snapshot && breakerActive ? (
          <CircuitBreakerBanner
            state={snapshot.circuitBreaker}
            resetting={resettingBreaker}
            onReset={() => void handleResetBreaker()}
          />
        ) : null}

        {/* Loading / Error / Tab Views */}
        {loading && !snapshot ? (
          <div
            className="space-y-2.5"
            data-testid="sidepanel-loading"
            role="status"
            aria-busy="true"
            aria-label="正在加载控制台数据"
          >
            <div className="h-12 animate-pulse rounded-xl bg-slate-800/50" />
            <div className="h-24 animate-pulse rounded-xl bg-slate-800/50" />
            <div className="h-24 animate-pulse rounded-xl bg-slate-800/50" />
          </div>
        ) : error && !snapshot ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/35 bg-rose-950/35 p-4 text-xs text-rose-200"
          >
            <div className="flex items-center gap-2 font-semibold text-rose-100">
              <AlertCircle className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <span>无法加载净化控制台</span>
            </div>
            <p className="mt-1.5 text-[11px] text-rose-200/80">{error}</p>
            <button
              type="button"
              onClick={() => void refresh(false)}
              className="mt-3 cursor-pointer rounded-lg bg-rose-500/20 px-3 py-1.5 text-[11px] font-medium text-rose-100 hover:bg-rose-500/35"
            >
              重新连接
            </button>
          </div>
        ) : snapshot && settings ? (
          <div
            id={`sidepanel-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`sidepanel-tab-${activeTab}`}
          >
            {activeTab === 'queue' ? (
              <StagingQueueTab
                items={snapshot.stagingQueue}
                batchState={snapshot.batchState}
                circuitBreaker={snapshot.circuitBreaker}
                safety={settings.safety}
                onExecuteSingle={executeSingleAction}
                onStartBatch={startBatch}
                onPauseBatch={pauseBatch}
                onResumeBatch={resumeBatch}
                onCancelBatch={cancelBatch}
                onTrust={trustAuthor}
                onDismiss={dismissStagedAuthor}
                onNotify={notify}
              />
            ) : null}

            {activeTab === 'log' ? (
              <HiddenFeedLogTab
                hiddenTweets={snapshot.recentHidden}
                allEvaluations={snapshot.recentEvaluations}
                onFactCheck={requestFactCheck}
                onTrust={trustAuthor}
                onStage={stageAuthor}
                onNotify={notify}
              />
            ) : null}

            {activeTab === 'authors' ? (
              <AuthorsAndListsTab
                settings={settings}
                repeatOffenders={snapshot.repeatOffenders}
                auditLog={snapshot.auditLog}
                onStage={stageAuthor}
                onTrust={trustAuthor}
                onUntrust={untrustAuthor}
                onLocalMute={localMuteAuthor}
                onLocalUnmute={localUnmuteAuthor}
                onUpdateSettings={updateSettings}
                onNotify={notify}
              />
            ) : null}

            {activeTab === 'stats' ? (
              <StatsAndCostTab
                todayStats={snapshot.todayStats}
                recentStats={snapshot.recentStats}
                recentHidden={snapshot.recentHidden}
              />
            ) : null}
          </div>
        ) : null}
      </main>
    </div>
  );
}
