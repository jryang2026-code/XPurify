import { SlidersHorizontal, Sparkles } from 'lucide-react';
import { DIMENSION_METADATA, NEGATIVE_DIMENSION_IDS } from '@shared/constants';
import type {
  DeepPartial,
  DimensionAction,
  ExtensionSettings,
  NegativeDimensionId,
} from '@shared/types';
import {
  ProbabilityPill,
  ReasonBadge,
  SectionCard,
  ToggleSwitch,
} from '@ui/shared/components';
import { formatPercent } from '@ui/shared/runtime';

interface DimensionsSectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
}

export function DimensionsSection({ settings, onPatch }: DimensionsSectionProps) {
  const { dimensions, builderProtectionEnabled, builderProtectionThreshold } = settings.filter;

  const updateDimension = (
    id: NegativeDimensionId,
    partial: { enabled?: boolean; threshold?: number; action?: DimensionAction },
    toastText?: string,
  ) => {
    void onPatch(
      {
        filter: {
          dimensions: {
            [id]: partial,
          },
        },
      },
      toastText,
    );
  };

  return (
    <div className="space-y-4" data-testid="options-section-dimensions">
      {/* Dedicated Emerald Builder Protection Card */}
      <SectionCard
        title="genuine_builder 干货保护权重（防误杀核心机制）"
        subtitle="以一线开源作者与硬核工程师的实战内容为校准基准"
        icon={<Sparkles className="h-4 w-4 text-emerald-400" />}
        tone="emerald"
        rightSlot={
          <ToggleSwitch
            checked={builderProtectionEnabled}
            tone="emerald"
            label="启用 genuine_builder 干货保护"
            testId="toggle-builder-protection"
            onChange={(next) =>
              void onPatch(
                {
                  filter: {
                    builderProtectionEnabled: next,
                    dimensions: { genuine_builder: { enabled: next } },
                  },
                },
                next ? '已开启真工程师干货保护' : '已关闭真工程师干货保护',
              )
            }
          />
        }
      >
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-emerald-100/85">
            当推文包含真实开源仓库发布、一手调试复盘、性能基准权衡或有理有据的工程批评时，即使作者使用了轻微夸张的表达，只要{' '}
            <code className="rounded bg-emerald-950/80 px-1 py-0.5 text-emerald-300">
              genuine_builder
            </code>{' '}
            概率达到阈值，系统将自动放行保护，避免误杀高质量技术内容（以一线开源作者、独立开发者与硬核工程师的实战分享为校准基准）。
          </p>

          <div className="rounded-lg border border-emerald-500/25 bg-[#0B0F14]/65 p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-emerald-200">干货保护触发阈值（越低保护越强）</span>
              <ProbabilityPill probability={builderProtectionThreshold} tone="emerald" />
            </div>
            <input
              type="range"
              min={0.5}
              max={0.95}
              step={0.01}
              disabled={!builderProtectionEnabled}
              value={builderProtectionThreshold}
              data-testid="slider-builder-threshold"
              aria-label="干货保护阈值"
              aria-valuetext={formatPercent(builderProtectionThreshold)}
              onChange={(e) => {
                const val = Number(e.target.value);
                void onPatch({
                  filter: {
                    builderProtectionThreshold: val,
                    dimensions: { genuine_builder: { threshold: val } },
                  },
                });
              }}
              className="xp-slider xp-slider-emerald mt-2.5 w-full"
            />
            <div className="xp-tabular mt-1 flex justify-between text-[10px] text-emerald-300/70">
              <span>50%（强保护）</span>
              <span>当前 {formatPercent(builderProtectionThreshold)}</span>
              <span>95%（严格放行）</span>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* 6 Built-in Negative Dimensions */}
      <SectionCard
        title="6 大内置噪音识别维度"
        subtitle="v0.2 校准策略：首页维度默认 65%–68%（由 100% 精准度 ✦ Builder 保护防误杀）；AI 回复机默认 85% 并豁免人类玩梗/表情图/楼主直接回复，仅累犯或 ≥92% 超高置信度才自动入待拉黑队列"
        icon={<SlidersHorizontal className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="space-y-3">
          {NEGATIVE_DIMENSION_IDS.map((dimId) => {
            const meta = DIMENSION_METADATA[dimId];
            const cfg = dimensions[dimId];
            return (
              <div
                key={dimId}
                data-testid={`dimension-card-${dimId}`}
                className={`rounded-xl border p-3.5 transition ${
                  cfg.enabled
                    ? 'border-slate-800/95 bg-[#0B0F14]/80'
                    : 'border-slate-800/50 bg-[#0B0F14]/40 opacity-70'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ReasonBadge label={meta.labelZh} dimensionId={dimId} />
                      <code className="text-[10px] text-slate-500">{dimId}</code>
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      {meta.descriptionZh}
                    </p>
                    {dimId === 'ai_reply_bot' ? (
                      <p className="mt-1 rounded-md border border-purple-500/25 bg-purple-950/25 px-2 py-1 text-[10px] leading-relaxed text-purple-200/90">
                        v0.2 精细策略：仅在推文回复区生效 · 自动豁免人类玩梗、表情图/GIF 与楼主互动回复 · 仅累犯或 ≥92% 超高置信度才自动送入待拉黑队列
                      </p>
                    ) : null}
                  </div>
                  <ToggleSwitch
                    checked={cfg.enabled}
                    label={`开关维度 ${meta.labelZh}`}
                    testId={`toggle-dim-${dimId}`}
                    onChange={(next) =>
                      updateDimension(
                        dimId,
                        { enabled: next },
                        `${meta.shortLabelZh}已${next ? '启用' : '停用'}`,
                      )
                    }
                  />
                </div>

                {/* Threshold Slider & Action Selector */}
                <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-800/70 pt-3 sm:grid-cols-12 sm:items-center">
                  <div className="sm:col-span-7">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">判定概率阈值</span>
                      <span
                        className="xp-tabular font-semibold text-sky-300"
                        data-testid={`threshold-value-${dimId}`}
                      >
                        {formatPercent(cfg.threshold)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={0.95}
                      step={0.01}
                      disabled={!cfg.enabled}
                      value={cfg.threshold}
                      data-testid={`slider-dim-${dimId}`}
                      aria-label={`${meta.labelZh} 概率阈值`}
                      aria-valuetext={formatPercent(cfg.threshold)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        updateDimension(dimId, { threshold: val });
                      }}
                      className="xp-slider mt-1.5 w-full"
                    />
                  </div>

                  <div className="sm:col-span-5">
                    <div className="mb-1 text-[11px] text-slate-400">命中触发动作</div>
                    <div
                      role="group"
                      aria-label={`${meta.labelZh} 命中触发动作`}
                      className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#11161D] p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={cfg.action === 'collapse'}
                        disabled={!cfg.enabled}
                        onClick={() =>
                          updateDimension(
                            dimId,
                            { action: 'collapse' },
                            `${meta.shortLabelZh}动作已设为：折叠`,
                          )
                        }
                        className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed ${
                          cfg.action === 'collapse'
                            ? 'bg-sky-500/20 text-sky-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        仅折叠
                      </button>
                      <button
                        type="button"
                        aria-pressed={cfg.action === 'stage_block'}
                        disabled={!cfg.enabled}
                        onClick={() =>
                          updateDimension(
                            dimId,
                            { action: 'stage_block' },
                            `${meta.shortLabelZh}动作已设为：折叠并进待拉黑队列`,
                          )
                        }
                        className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed ${
                          cfg.action === 'stage_block'
                            ? 'bg-rose-500/20 text-rose-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        折叠+进队列
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </SectionCard>
    </div>
  );
}
