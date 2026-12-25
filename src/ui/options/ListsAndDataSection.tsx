import { useState } from 'react';
import { BellOff, ChevronRight } from 'lucide-react';
import { isCircuitBreakerActive } from '@shared/storage';
import type {
  CircuitBreakerState,
  DeepPartial,
  ExtensionSettings,
} from '@shared/types';
import {
  CircuitBreakerBanner,
  SectionCard,
  ToggleSwitch,
} from '@ui/shared/components';
import { DataMaintenanceSection } from './DataMaintenanceSection';
import { MutedKeywordsSection } from './MutedKeywordsSection';
import { SafetyEscalationSection } from './SafetyEscalationSection';
import { ScopeDisplaySection } from './ScopeDisplaySection';

interface ListsAndDataSectionProps {
  settings: ExtensionSettings;
  circuitBreaker: CircuitBreakerState;
  onSettingsReplaced: (next: ExtensionSettings) => void;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onResetCircuitBreaker: () => Promise<boolean>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

export function ListsAndDataSection({
  settings,
  circuitBreaker,
  onSettingsReplaced,
  onPatch,
  onResetCircuitBreaker,
  onNotify,
}: ListsAndDataSectionProps) {
  const [resettingBreaker, setResettingBreaker] = useState(false);
  const breakerActive = isCircuitBreakerActive(circuitBreaker);
  const { escalation } = settings.filter;
  const mutedKeywordsCount = settings.filter.mutedKeywords?.length ?? 0;
  const { safety } = settings;

  const handleReset = async () => {
    setResettingBreaker(true);
    await onResetCircuitBreaker();
    setResettingBreaker(false);
  };

  return (
    <div className="space-y-4" data-testid="options-section-lists-data">
      {/* Only show Circuit Breaker Banner when tripped (zero wasted space when healthy!) */}
      {breakerActive ? (
        <CircuitBreakerBanner
          state={circuitBreaker}
          resetting={resettingBreaker}
          onReset={() => void handleReset()}
        />
      ) : null}

      {/* Scan Scope, Display Mode & Handle Lists */}
      <ScopeDisplaySection settings={settings} onPatch={onPatch} />

      {/* Progressive Disclosure: $0 Local Keyword & Regex Mute */}
      <details
        data-testid="drawer-muted-keywords"
        className="xp-drawer group rounded-xl border border-slate-800/90 bg-[#11161D]"
      >
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-200 select-none hover:text-slate-50">
          <div className="flex items-center gap-2">
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 group-open:rotate-90"
            />
            <span>本地关键词与正则屏蔽（$0 成本）</span>
          </div>
          <span
            data-testid="badge-muted-keywords-summary"
            className="xp-tabular shrink-0 text-[11px] font-normal text-slate-400"
          >
            {mutedKeywordsCount > 0 ? `已配置 ${mutedKeywordsCount} 条规则` : '未配置 · 无需 API Key'}
          </span>
        </summary>
        <div className="border-t border-slate-800/80 p-3.5">
          <MutedKeywordsSection settings={settings} onPatch={onPatch} />
        </div>
      </details>

      {/* Quiet De-Noising Preferences */}
      <SectionCard
        title="静默降噪偏好"
        subtitle="减少通知红点与手动审核负担，让净化在后台安静发生"
        icon={<BellOff className="h-4 w-4 text-sky-400" />}
      >
        <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-[#0B0F14]/75">
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div>
              <div className="text-xs font-medium text-slate-100">
                高频累犯自动本地屏蔽（$0 费用，免手动审核）
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                同一非白名单账号累计违规达到阈值后直接本地静音，不再反复调用 Gemini API
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              tone="emerald"
              checked={escalation.autoLocalMute}
              label="高频累犯自动本地屏蔽"
              testId="toggle-auto-local-mute"
              onChange={(next) =>
                void onPatch(
                  { filter: { escalation: { autoLocalMute: next } } },
                  next ? '已开启高频累犯自动本地屏蔽' : '已关闭高频累犯自动本地屏蔽',
                )
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div>
              <div className="text-xs font-medium text-slate-100">
                工具栏图标显示待拉黑红点数字
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                默认关闭以减少红点打扰，熔断异常仍会以红色“!”提醒
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={safety.showBadgeCount}
              label="工具栏图标显示待拉黑红点数字"
              testId="toggle-show-badge-count"
              onChange={(next) =>
                void onPatch(
                  { safety: { showBadgeCount: next } },
                  next ? '已开启工具栏待拉黑数字角标' : '已关闭工具栏红点角标（保持静默）',
                )
              }
            />
          </div>
        </div>
      </SectionCard>

      {/* Data Export / Import & Cache Maintenance */}
      <DataMaintenanceSection
        settings={settings}
        onSettingsReplaced={onSettingsReplaced}
        onPatch={onPatch}
        onNotify={onNotify}
      />

      {/* Progressive Disclosure: Account Safety Caps & Escalation Details */}
      <details
        data-testid="drawer-advanced-safety"
        className="xp-drawer group rounded-xl border border-slate-800/90 bg-[#11161D]"
      >
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-200 select-none hover:text-slate-50">
          <div className="flex items-center gap-2">
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 group-open:rotate-90" />
            <span>高级：账号风控限流与累犯参数</span>
          </div>
          <span className="xp-tabular shrink-0 text-[11px] font-normal text-slate-400">
            累犯 {escalation.repeatOffenderThreshold} 次升级 · 随机间隔 {safety.minDelaySec}–
            {safety.maxDelaySec}s · 每日上限 {safety.dailyBlockLimit}
          </span>
        </summary>
        <div className="border-t border-slate-800/80 p-3.5">
          <SafetyEscalationSection
            settings={settings}
            circuitBreaker={circuitBreaker}
            onPatch={onPatch}
            onResetCircuitBreaker={onResetCircuitBreaker}
          />
        </div>
      </details>
    </div>
  );
}
