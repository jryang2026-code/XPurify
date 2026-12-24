import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Database,
  KeyRound,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_CIRCUIT_BREAKER_STATE,
  XP_STORAGE_KEYS,
} from '@shared/constants';
import { mergeSettingsPatch, sanitizeSettings } from '@shared/storage';
import type {
  CircuitBreakerState,
  DeepPartial,
  ExtensionSettings,
} from '@shared/types';
import { handleTabListKeyDown } from '@ui/shared/a11y';
import {
  BrandMark,
  ToastBanner,
  ToggleSwitch,
  type ToastMessage,
} from '@ui/shared/components';
import { sendRuntimeMessage, subscribeBroadcastEvents } from '@ui/shared/runtime';
import { ApiModelSection } from './ApiModelSection';
import { ListsAndDataSection } from './ListsAndDataSection';
import { StrategySection } from './StrategySection';

export type OptionsSectionId = 'strategy' | 'api' | 'lists_data';

const NAV_ITEMS: ReadonlyArray<{
  id: OptionsSectionId;
  label: string;
  desc: string;
  icon: typeof Sparkles;
}> = [
  { id: 'strategy', label: '净化策略', desc: '强度档位 · 静默灰阶 · 自定义规则', icon: Sparkles },
  { id: 'api', label: 'API 与模型', desc: 'BYOK Key · 配额层 · 高级参数', icon: KeyRound },
  { id: 'lists_data', label: '名单与数据', desc: '扫描范围 · 名单 · 导入/导出 · 风控', icon: Database },
];

const NAV_IDS: readonly OptionsSectionId[] = NAV_ITEMS.map((item) => item.id);

export function OptionsApp() {
  const [activeSection, setActiveSection] = useState<OptionsSectionId>('strategy');
  const tabRefs = useRef<Partial<Record<OptionsSectionId, HTMLButtonElement | null>>>({});
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [circuitBreaker, setCircuitBreaker] = useState<CircuitBreakerState>(
    DEFAULT_CIRCUIT_BREAKER_STATE,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const notify = useCallback((tone: ToastMessage['tone'], text: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), tone, text });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 3600);
  }, []);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    const settingsRes = await sendRuntimeMessage({ type: 'GET_SETTINGS' });
    if (!mountedRef.current) return;

    if (settingsRes.ok) {
      setSettings(sanitizeSettings(settingsRes.data.settings));
      setError(null);
    } else {
      setError(settingsRes.error);
    }
    setLoading(false);

    // Fetch live circuit breaker state non-blockingly if background supports snapshot
    const snapRes = await sendRuntimeMessage({
      type: 'GET_DASHBOARD_SNAPSHOT',
      recentLimit: 1,
    });
    if (mountedRef.current && snapRes.ok) {
      setCircuitBreaker(snapRes.data.snapshot.circuitBreaker);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadInitial();

    const unsubBroadcast = subscribeBroadcastEvents((event) => {
      if (!mountedRef.current) return;
      if (event.type === 'XP_BROADCAST_CIRCUIT_BREAKER') {
        setCircuitBreaker(event.state);
      }
    });

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (!mountedRef.current || areaName !== 'local') return;
      const sc = changes[XP_STORAGE_KEYS.SETTINGS];
      if (sc?.newValue !== undefined) {
        setSettings(sanitizeSettings(sc.newValue));
      }
      const cb = changes[XP_STORAGE_KEYS.CIRCUIT_BREAKER];
      if (cb?.newValue && typeof cb.newValue === 'object') {
        setCircuitBreaker(cb.newValue as CircuitBreakerState);
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      mountedRef.current = false;
      unsubBroadcast();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, [loadInitial]);

  const handlePatch = useCallback(
    async (patch: DeepPartial<ExtensionSettings>, toastText?: string): Promise<boolean> => {
      setSettings((prev) => (prev ? mergeSettingsPatch(prev, patch) : prev));
      setSaving(true);
      const res = await sendRuntimeMessage({ type: 'UPDATE_SETTINGS', patch });
      if (!mountedRef.current) return res.ok;
      setSaving(false);

      if (res.ok) {
        setSettings(sanitizeSettings(res.data.settings));
        if (toastText) {
          notify('success', toastText);
        }
        return true;
      }

      notify('error', res.error || '保存设置失败');
      void loadInitial();
      return false;
    },
    [loadInitial, notify],
  );

  const handleResetCircuitBreaker = useCallback(async (): Promise<boolean> => {
    const res = await sendRuntimeMessage({ type: 'RESET_CIRCUIT_BREAKER' });
    if (!mountedRef.current) return res.ok;
    if (res.ok) {
      setCircuitBreaker(res.data.circuitBreaker);
      notify('success', '已手动解除风控熔断保护');
      return true;
    }
    notify('error', res.error || '解除熔断失败');
    return false;
  }, [notify]);

  const activeMeta = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#0B0F14] text-slate-100">
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col md:flex-row">
        {/* Left Sidebar (Streamlined 3-Tab Progressive Disclosure) */}
        <aside className="w-full shrink-0 border-b border-slate-800/90 bg-[#0E131A] p-4 md:sticky md:top-0 md:h-screen md:w-68 md:border-r md:border-b-0">
          <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-4">
            <div className="flex items-center gap-2.5">
              <BrandMark size={30} />
              <div>
                <h1 className="text-sm font-semibold tracking-tight text-slate-50">XPurify</h1>
                <p className="text-[11px] text-slate-400">极简心流设置</p>
              </div>
            </div>
            {settings ? (
              <ToggleSwitch
                size="sm"
                checked={settings.enabled}
                label="切换全局净化开关"
                testId="options-master-toggle"
                onChange={(next) =>
                  void handlePatch(
                    { enabled: next },
                    next ? '已开启 XPurify 信息流净化' : '已暂停 XPurify 信息流净化',
                  )
                }
              />
            ) : null}
          </div>

          <nav className="mt-4" aria-label="设置分类导航">
            <div
              role="tablist"
              aria-label="设置分类"
              aria-orientation="vertical"
              className="space-y-1.5"
            >
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      tabRefs.current[item.id] = el;
                    }}
                    id={`options-tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`options-panel-${item.id}`}
                    tabIndex={active ? 0 : -1}
                    data-testid={`options-nav-${item.id}`}
                    onClick={() => setActiveSection(item.id)}
                    onKeyDown={(event) => {
                      handleTabListKeyDown({
                        event,
                        ids: NAV_IDS,
                        activeId: activeSection,
                        orientation: 'both',
                        onSelect: setActiveSection,
                        focusTab: (nextId) => tabRefs.current[nextId]?.focus(),
                      });
                    }}
                    className={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                      active
                        ? 'border-[#1D9BF0]/45 bg-[#1D9BF0]/12 text-slate-50'
                        : 'border-transparent text-slate-400 hover:bg-slate-800/45 hover:text-slate-200'
                    }`}
                  >
                    <Icon
                      aria-hidden="true"
                      className={`mt-0.5 h-4 w-4 shrink-0 ${
                        active ? 'text-[#1D9BF0]' : 'text-slate-500'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold">{item.label}</div>
                      <div className="truncate text-[10px] text-slate-500">{item.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </nav>

          <div className="mt-6 hidden rounded-xl border border-slate-800/80 bg-[#11161D] p-3 text-[11px] text-slate-400 md:block">
            <div className="font-medium text-slate-300">实时生效 · 本地隐私</div>
            <p className="mt-1 leading-relaxed text-[10px] text-slate-500">
              所有设置更改自动持久化至本地 <code className="text-slate-400">chrome.storage.local</code>
              ，并即时同步到打开的 X.com 标签页与侧边栏控制台。
            </p>
          </div>
        </aside>

        {/* Scrollable Right Content */}
        <main className="flex-1 px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-3xl space-y-4">
            {/* Section Title Header */}
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-4">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-slate-50">
                  {activeMeta?.label}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">{activeMeta?.desc}</p>
              </div>
              <div className="text-[11px] text-slate-400" role="status" aria-live="polite">
                {saving ? (
                  <span className="text-[#1D9BF0]">正在保存变更...</span>
                ) : settings ? (
                  <span className="text-emerald-400/90">● 配置已同步</span>
                ) : null}
              </div>
            </header>

            {/* Toast Feedback */}
            <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

            {loading && !settings ? (
              <div
                className="space-y-3"
                data-testid="options-loading"
                role="status"
                aria-busy="true"
                aria-label="正在加载配置"
              >
                <div className="h-32 animate-pulse rounded-xl bg-slate-800/50" />
                <div className="h-44 animate-pulse rounded-xl bg-slate-800/50" />
              </div>
            ) : error && !settings ? (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/35 bg-rose-950/35 p-4 text-xs text-rose-200"
              >
                <div className="flex items-center gap-2 font-semibold text-rose-100">
                  <AlertCircle className="h-4 w-4 text-rose-400" aria-hidden="true" />
                  <span>加载配置失败</span>
                </div>
                <p className="mt-1 text-rose-200/80">{error}</p>
                <button
                  type="button"
                  onClick={() => void loadInitial()}
                  className="mt-3 cursor-pointer rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/35"
                >
                  重试
                </button>
              </div>
            ) : settings ? (
              <div
                id={`options-panel-${activeSection}`}
                role="tabpanel"
                aria-labelledby={`options-tab-${activeSection}`}
              >
                {activeSection === 'strategy' ? (
                  <StrategySection
                    settings={settings}
                    onPatch={handlePatch}
                    onNotify={notify}
                  />
                ) : null}

                {activeSection === 'api' ? (
                  <ApiModelSection
                    settings={settings}
                    onPatch={handlePatch}
                    onNotify={notify}
                  />
                ) : null}

                {activeSection === 'lists_data' ? (
                  <ListsAndDataSection
                    settings={settings}
                    circuitBreaker={circuitBreaker}
                    onSettingsReplaced={(next) => setSettings(sanitizeSettings(next))}
                    onPatch={handlePatch}
                    onResetCircuitBreaker={handleResetCircuitBreaker}
                    onNotify={notify}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </main>
      </div>
    </div>
  );
}
