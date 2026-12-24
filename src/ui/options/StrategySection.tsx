import {
  ChevronRight,
  EyeOff,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { INTENSITY_PRESET_CONFIGS } from '@shared/constants';
import { buildIntensityPresetPatch } from '@shared/storage';
import type {
  DeepPartial,
  ExtensionSettings,
  FilterIntensityPreset,
} from '@shared/types';
import { SectionCard, ToggleSwitch } from '@ui/shared/components';
import { formatPercent } from '@ui/shared/runtime';
import { CustomRulesSection } from './CustomRulesSection';
import { DimensionsSection } from './DimensionsSection';
import { MutedKeywordsSection } from './MutedKeywordsSection';

interface StrategySectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

const PRESET_CARDS: ReadonlyArray<{
  id: Exclude<FilterIntensityPreset, 'custom'>;
  emoji: string;
}> = [
  { id: 'gentle', emoji: '🌿' },
  { id: 'balanced', emoji: '⚖️' },
  { id: 'strict', emoji: '🧹' },
];

export function StrategySection({ settings, onPatch, onNotify }: StrategySectionProps) {
  const { dimensions, scope, intensityPreset, calmPillStyle, builderProtectionThreshold } =
    settings.filter;

  const hypeGroupEnabled =
    dimensions.clickbait_hype.enabled ||
    dimensions.implausible_tech.enabled ||
    dimensions.rehashed_old_tech.enabled ||
    dimensions.engagement_bait.enabled;

  const handleSelectPreset = (presetId: Exclude<FilterIntensityPreset, 'custom'>) => {
    const cfg = INTENSITY_PRESET_CONFIGS[presetId];
    void onPatch(
      buildIntensityPresetPatch(presetId),
      `已切换净化强度：${cfg?.labelZh ?? presetId}`,
    );
  };

  const handleToggleHypeGroup = (next: boolean) => {
    void onPatch(
      {
        filter: {
          dimensions: {
            clickbait_hype: { enabled: next },
            implausible_tech: { enabled: next },
            rehashed_old_tech: { enabled: next },
            engagement_bait: { enabled: next },
          },
        },
      },
      next ? '已开启吹牛、标题党与二手搬运过滤' : '已暂停吹牛、标题党与二手搬运过滤',
    );
  };

  const activePresetLabel =
    intensityPreset && intensityPreset !== 'custom'
      ? (INTENSITY_PRESET_CONFIGS[intensityPreset]?.shortLabelZh ?? '自定义阈值')
      : '自定义阈值';

  return (
    <div className="space-y-4" data-testid="options-section-strategy">
      {/* 3-Level One-Click Intensity Selector */}
      <SectionCard
        title="一键净化强度"
        subtitle="按你的信息流洁癖程度一键校准全部维度与 Builder 保护阈值"
        icon={<Sparkles className="h-4 w-4 text-[#1D9BF0]" />}
        rightSlot={
          intensityPreset === 'custom' ? (
            <span
              data-testid="badge-intensity-custom"
              className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-200"
            >
              自定义
            </span>
          ) : null
        }
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {PRESET_CARDS.map(({ id, emoji }) => {
            const cfg = INTENSITY_PRESET_CONFIGS[id];
            const selected = intensityPreset === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`btn-intensity-${id}`}
                aria-pressed={selected}
                onClick={() => handleSelectPreset(id)}
                className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                  selected
                    ? 'border-[#1D9BF0]/65 bg-[#1D9BF0]/12 ring-1 ring-[#1D9BF0]/35'
                    : 'border-slate-800 bg-[#0B0F14]/75 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                  <span aria-hidden="true">{emoji}</span>
                  <span>{cfg.labelZh}</span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  {cfg.descriptionZh}
                </p>
              </button>
            );
          })}
        </div>
      </SectionCard>

      {/* 4 Plain-Language Master Toggles */}
      <SectionCard
        title="核心净化开关"
        subtitle="无需折腾复杂参数，按场景一键控制常见噪音与广告"
        icon={<Sliders className="h-4 w-4 text-sky-400" />}
      >
        <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-[#0B0F14]/75">
          {/* 1. Hype / Clickbait / Rehash / Bait */}
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-100">吹牛、标题党与二手搬运</div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                自动折掉夸张震惊体、违背常识的假 Demo、旧项目装新发现与引流诱饵贴
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={hypeGroupEnabled}
              label="吹牛、标题党与二手搬运"
              testId="toggle-group-hype"
              onChange={handleToggleHypeGroup}
            />
          </div>

          {/* 2. AI Reply Bot */}
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-100">评论区 AI 自动回复机</div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                自动豁免正常玩梗、表情图与楼主直接回复
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={dimensions.ai_reply_bot.enabled}
              label="评论区 AI 自动回复机"
              testId="toggle-group-ai-bot"
              onChange={(next) =>
                void onPatch(
                  { filter: { dimensions: { ai_reply_bot: { enabled: next } } } },
                  next ? '已开启评论区 AI 回复机识别' : '已关闭评论区 AI 回复机识别',
                )
              }
            />
          </div>

          {/* 3. Toxic Shill Slop */}
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-100">情绪引战与推广喊单</div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                过滤刻意挑拨对立、毫无信息量的纯水贴以及隐蔽软广与币圈喊单
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={dimensions.toxic_shill_slop.enabled}
              label="情绪引战与推广喊单"
              testId="toggle-group-shill"
              onChange={(next) =>
                void onPatch(
                  { filter: { dimensions: { toxic_shill_slop: { enabled: next } } } },
                  next ? '已开启情绪引战与推广喊单过滤' : '已关闭情绪引战与推广喊单过滤',
                )
              }
            />
          </div>

          {/* 4. $0 Local Promoted Ad Collapse (ONLY instance across Options!) */}
          <div
            data-testid="card-hide-promoted-ads"
            className="flex items-center justify-between gap-3 bg-emerald-950/12 px-3.5 py-3"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-100">
                <span>本地 $0 折叠 X 推广广告</span>
                <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  $0 API
                </span>
              </div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                纯本地识别并折叠 X 官方推广广告，绝不发给 Gemini 消耗额度，也不会误入拉黑队列
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              tone="emerald"
              checked={scope.hidePromotedAds}
              label="本地 $0 折叠 X 推广广告"
              testId="toggle-hide-promoted-ads"
              onChange={(next) =>
                void onPatch(
                  { filter: { scope: { hidePromotedAds: next } } },
                  next ? '已开启本地自动折叠 X 推广广告（$0 成本）' : '已关闭推广广告自动折叠',
                )
              }
            />
          </div>
        </div>
      </SectionCard>

      {/* Low-Salience Calm Visual Toggle */}
      <SectionCard
        title="静默灰阶折叠条（推荐・护注意力）"
        subtitle="平时以极淡灰字安静收起，不抢视线、不制造好奇心诱惑；鼠标悬停时才浮出操作按钮。关闭则恢复彩色概率徽章。"
        icon={<EyeOff className="h-4 w-4 text-slate-300" />}
        rightSlot={
          <ToggleSwitch
            checked={calmPillStyle}
            tone="emerald"
            label="静默灰阶折叠条"
            testId="toggle-calm-pill-style"
            onChange={(next) =>
              void onPatch(
                { filter: { calmPillStyle: next } },
                next ? '已开启静默灰阶折叠条（极简护注意力）' : '已切换为彩色概率徽章折叠条',
              )
            }
          />
        }
      >
        <div
          data-testid="card-calm-pill-style"
          className="rounded-lg border border-slate-800/80 bg-[#0B0F14]/70 px-3 py-2 text-[11px] text-slate-400"
        >
          {calmPillStyle
            ? '当前模式：极简静默灰阶（静止时隐藏按钮，悬停浮现「展开 / 信任 / 拉黑 / 核查」，展开原文后自动显示完整标签）。'
            : '当前模式：彩色高辨识徽章（常驻显示维度颜色、置信百分比与快捷操作按钮）。'}
        </div>
      </SectionCard>

      {/* $0 Local Keyword & Regex Mute Short-Circuiting */}
      <MutedKeywordsSection settings={settings} onPatch={onPatch} />

      {/* Plain-Language Custom Rules */}
      <CustomRulesSection settings={settings} onPatch={onPatch} onNotify={onNotify} />

      {/* Progressive Disclosure: Fine-Tune 6 Dimensions & Builder Protection */}
      <details
        data-testid="drawer-advanced-dimensions"
        className="xp-drawer group rounded-xl border border-slate-800/90 bg-[#11161D]"
      >
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-200 select-none hover:text-slate-50">
          <div className="flex items-center gap-2">
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 group-open:rotate-90" />
            <span>高级：微调 6 维度概率阈值与 Builder 干货保护</span>
          </div>
          <span className="xp-tabular shrink-0 text-[11px] font-normal text-slate-400">
            当前：{activePresetLabel} · Builder {formatPercent(builderProtectionThreshold)}
          </span>
        </summary>
        <div className="border-t border-slate-800/80 p-3.5">
          <DimensionsSection settings={settings} onPatch={onPatch} />
        </div>
      </details>
    </div>
  );
}
