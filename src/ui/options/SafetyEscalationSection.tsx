import { useState } from 'react';
import {
  CheckCircle2,
  Flame,
  Gauge,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { SAFETY_LIMIT_BOUNDS } from '@shared/constants';
import { isCircuitBreakerActive } from '@shared/storage';
import type {
  CircuitBreakerState,
  DeepPartial,
  ExtensionSettings,
  NativeActionPreference,
} from '@shared/types';
import {
  CircuitBreakerBanner,
  SectionCard,
  ToggleSwitch,
} from '@ui/shared/components';

interface SafetyEscalationSectionProps {
  settings: ExtensionSettings;
  circuitBreaker: CircuitBreakerState;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onResetCircuitBreaker: () => Promise<boolean>;
}

export function SafetyEscalationSection({
  settings,
  circuitBreaker,
  onPatch,
  onResetCircuitBreaker,
}: SafetyEscalationSectionProps) {
  const { escalation } = settings.filter;
  const { safety } = settings;
  const [resetting, setResetting] = useState(false);

  const breakerActive = isCircuitBreakerActive(circuitBreaker);

  const handleReset = async () => {
    setResetting(true);
    await onResetCircuitBreaker();
    setResetting(false);
  };

  const defaultActions: ReadonlyArray<{
    id: NativeActionPreference;
    title: string;
    desc: string;
  }> = [
    { id: 'block', title: 'X 原生拉黑 (Block)', desc: '最彻底，双向屏蔽但受安全配额限制' },
    { id: 'mute', title: 'X 原生静音 (Mute)', desc: '温和隐身，同样遵守节奏限流保护' },
    { id: 'local_mute', title: '仅本地屏蔽 (0风控)', desc: '不调用任何 X 操作，零风控且零 API 费用' },
  ];

  return (
    <div className="space-y-4" data-testid="options-section-safety">
      {/* Circuit Breaker Live Status */}
      <SectionCard
        title="账号风控熔断器状态（Circuit Breaker）"
        subtitle="监听到 X 平台 429 频控、403 异常或风控验证页面时立即停止原生批量操作"
        icon={<ShieldAlert className={`h-4 w-4 ${breakerActive ? 'text-rose-400' : 'text-emerald-400'}`} />}
        tone={breakerActive ? 'rose' : 'emerald'}
      >
        {breakerActive ? (
          <CircuitBreakerBanner
            state={circuitBreaker}
            resetting={resetting}
            onReset={() => void handleReset()}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-[#0B0F14]/65 px-3 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-emerald-200">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>当前风控状态正常，未触发熔断保护。</span>
            </div>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void handleReset()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置状态</span>
            </button>
          </div>
        )}
      </SectionCard>

      {/* Author Repeat-Offender Auto-Escalation */}
      <SectionCard
        title="高频累犯自动升级策略"
        subtitle="同一非白名单账号多次发布垃圾/Bot 内容时自动升级处置，持续降低 API 费用"
        icon={<Flame className="h-4 w-4 text-amber-400" />}
        rightSlot={
          <ToggleSwitch
            checked={escalation.enabled}
            tone="amber"
            label="启用累犯自动升级"
            onChange={(next) =>
              void onPatch(
                { filter: { escalation: { enabled: next } } },
                next ? '已启用高频累犯自动升级' : '已关闭累犯自动升级',
              )
            }
          />
        }
      >
        <div className="space-y-3">
          <div className="rounded-lg border border-slate-800 bg-[#0B0F14]/75 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">触发自动升级的累计违规次数</span>
              <span className="xp-tabular rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-300">
                {escalation.repeatOffenderThreshold} 次
              </span>
            </div>
            <input
              type="range"
              min={SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MIN}
              max={SAFETY_LIMIT_BOUNDS.REPEAT_OFFENDER_MAX}
              step={1}
              disabled={!escalation.enabled}
              value={escalation.repeatOffenderThreshold}
              aria-label="累犯触发次数"
              aria-valuetext={`${escalation.repeatOffenderThreshold} 次`}
              onChange={(e) =>
                void onPatch({
                  filter: {
                    escalation: { repeatOffenderThreshold: Number(e.target.value) },
                  },
                })
              }
              className="xp-slider mt-2.5 w-full"
            />
            <div className="xp-tabular mt-1 flex justify-between text-[10px] text-slate-500">
              <span>2 次（激进）</span>
              <span>3 次（推荐）</span>
              <span>4 次</span>
              <span>5 次（宽松）</span>
            </div>
          </div>

          <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-[#0B0F14]/75">
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium text-slate-100">
                  达标后自动加入本地屏蔽（$0 API 成本）
                </div>
                <div className="text-[11px] text-slate-400">
                  后续再次遇到该账号直接本地折叠，不再调用 Gemini API
                </div>
              </div>
              <ToggleSwitch
                size="sm"
                disabled={!escalation.enabled}
                checked={escalation.autoLocalMute}
                label="累犯自动本地屏蔽"
                onChange={(next) =>
                  void onPatch({ filter: { escalation: { autoLocalMute: next } } })
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium text-slate-100">
                  达标后自动送入「待拉黑队列」
                </div>
                <div className="text-[11px] text-slate-400">
                  自动汇总至侧边栏待审核列表，由你统一确认后匀速执行 X 拉黑/静音
                </div>
              </div>
              <ToggleSwitch
                size="sm"
                disabled={!escalation.enabled}
                checked={escalation.autoStageForBlock}
                label="累犯自动入待拉黑队列"
                onChange={(next) =>
                  void onPatch({ filter: { escalation: { autoStageForBlock: next } } })
                }
              />
            </div>
          </div>
        </div>
      </SectionCard>

      {/* Safety Caps & Paced Execution */}
      <SectionCard
        title="X 原生拉黑/静音安全限流参数"
        subtitle="强制随机间隔、15 分钟窗口限额与每日硬上限，模拟真人操作节奏防止 X 账号风控"
        icon={<Gauge className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="space-y-4">
          {/* Default Batch Action */}
          <div>
            <div className="mb-2 text-xs font-medium text-slate-300">队列默认批量执行方式</div>
            <div
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              role="group"
              aria-label="队列默认批量执行方式"
            >
              {defaultActions.map((opt) => {
                const selected = safety.defaultQueueAction === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      void onPatch(
                        { safety: { defaultQueueAction: opt.id } },
                        `默认执行方式已设为：${opt.title}`,
                      )
                    }
                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                      selected
                        ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/10 ring-1 ring-[#1D9BF0]/30'
                        : 'border-slate-800 bg-[#0B0F14]/75 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-100">{opt.title}</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Numeric Caps Grid */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">随机间隔下限 (minDelaySec)</span>
                <span className="xp-tabular font-semibold text-sky-300">
                  {safety.minDelaySec} 秒
                </span>
              </div>
              <input
                type="range"
                min={SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_FLOOR}
                max={SAFETY_LIMIT_BOUNDS.MIN_DELAY_SEC_CEIL}
                step={1}
                value={safety.minDelaySec}
                aria-label="随机间隔下限"
                aria-valuetext={`${safety.minDelaySec} 秒`}
                onChange={(e) => {
                  const nextMin = Number(e.target.value);
                  void onPatch({
                    safety: {
                      minDelaySec: nextMin,
                      maxDelaySec: Math.max(nextMin, safety.maxDelaySec),
                    },
                  });
                }}
                className="xp-slider mt-2 w-full"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">随机间隔上限 (maxDelaySec)</span>
                <span className="xp-tabular font-semibold text-sky-300">
                  {safety.maxDelaySec} 秒
                </span>
              </div>
              <input
                type="range"
                min={safety.minDelaySec}
                max={SAFETY_LIMIT_BOUNDS.MAX_DELAY_SEC_CEIL}
                step={1}
                value={safety.maxDelaySec}
                aria-label="随机间隔上限"
                aria-valuetext={`${safety.maxDelaySec} 秒`}
                onChange={(e) =>
                  void onPatch({ safety: { maxDelaySec: Number(e.target.value) } })
                }
                className="xp-slider mt-2 w-full"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">每日原生操作上限 (dailyBlockLimit)</span>
                <span className="xp-tabular font-semibold text-rose-300">
                  {safety.dailyBlockLimit} 次/24h
                </span>
              </div>
              <input
                type="range"
                min={SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MIN}
                max={SAFETY_LIMIT_BOUNDS.DAILY_BLOCK_LIMIT_MAX}
                step={1}
                value={safety.dailyBlockLimit}
                aria-label="每日原生操作上限"
                aria-valuetext={`${safety.dailyBlockLimit} 次`}
                onChange={(e) =>
                  void onPatch({ safety: { dailyBlockLimit: Number(e.target.value) } })
                }
                className="xp-slider mt-2 w-full"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">15 分钟窗口上限 (window15MinLimit)</span>
                <span className="xp-tabular font-semibold text-amber-300">
                  {safety.window15MinLimit} 次/15m
                </span>
              </div>
              <input
                type="range"
                min={SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MIN}
                max={SAFETY_LIMIT_BOUNDS.WINDOW_15M_LIMIT_MAX}
                step={1}
                value={safety.window15MinLimit}
                aria-label="15 分钟窗口上限"
                aria-valuetext={`${safety.window15MinLimit} 次`}
                onChange={(e) =>
                  void onPatch({ safety: { window15MinLimit: Number(e.target.value) } })
                }
                className="xp-slider mt-2 w-full"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">熔断冷却时长</span>
                <span className="xp-tabular font-semibold text-slate-200">
                  {safety.circuitBreakerCooldownHours} 小时
                </span>
              </div>
              <input
                type="range"
                min={SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MIN}
                max={SAFETY_LIMIT_BOUNDS.COOLDOWN_HOURS_MAX}
                step={1}
                value={safety.circuitBreakerCooldownHours}
                aria-label="熔断冷却时长"
                aria-valuetext={`${safety.circuitBreakerCooldownHours} 小时`}
                onChange={(e) =>
                  void onPatch({
                    safety: { circuitBreakerCooldownHours: Number(e.target.value) },
                  })
                }
                className="xp-slider mt-2 w-full"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
              <div>
                <div className="text-xs font-medium text-slate-100">允许辅助主页标签页回退</div>
                <div className="text-[11px] text-slate-400">
                  当目标推文不在当前可视区时，自动打开临时后台主页完成拉黑并关闭
                </div>
              </div>
              <ToggleSwitch
                size="sm"
                checked={safety.allowOffscreenHelperTab}
                label="允许辅助主页标签页回退"
                onChange={(next) =>
                  void onPatch({ safety: { allowOffscreenHelperTab: next } })
                }
              />
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
