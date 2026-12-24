import { useState, type FormEvent } from 'react';
import {
  Check,
  Edit3,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { sanitizeRuleId } from '@shared/storage';
import type {
  CustomRule,
  DeepPartial,
  DimensionAction,
  ExtensionSettings,
} from '@shared/types';
import {
  EmptyState,
  ProbabilityPill,
  SectionCard,
  ToggleSwitch,
} from '@ui/shared/components';
import { formatPercent } from '@ui/shared/runtime';

interface CustomRulesSectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

interface PresetTemplate {
  id: string;
  name: string;
  instruction: string;
  threshold: number;
  action: DimensionAction;
}

const PRESET_TEMPLATES: readonly PresetTemplate[] = [
  {
    id: 'preset_ai_prompt_course',
    name: '过滤卖 AI 提示词/付费课营销号',
    instruction:
      '判断该推文是否在兜售 AI 提示词合集、高价 AI 副业培训课、知识星球/私域付费群，或用“免费领 1000 个 Prompt”诱导进私域转化。',
    threshold: 0.72,
    action: 'collapse',
  },
  {
    id: 'preset_indie_mrr_anxiety',
    name: '过滤晒收入/独立开发焦虑贴',
    instruction:
      '判断该推文是否属于缺乏真实技术细节与产品复盘、纯晒 Stripe/MRR 截图制造独立开发暴富焦虑或引流卖模板的炫耀贴。',
    threshold: 0.75,
    action: 'collapse',
  },
  {
    id: 'preset_nocode_vaporware',
    name: '过滤无代码纯画饼 AI 概念贴',
    instruction:
      '判断该推文是否用渲染图、空洞概念或“10分钟用无代码替代整个团队”等话术纯画饼，没有任何可验证 Demo、源码或真实工程细节。',
    threshold: 0.74,
    action: 'stage_block',
  },
];

export function CustomRulesSection({
  settings,
  onPatch,
  onNotify,
}: CustomRulesSectionProps) {
  const rules = settings.filter.customRules;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [instruction, setInstruction] = useState('');
  const [threshold, setThreshold] = useState(0.72);
  const [action, setAction] = useState<DimensionAction>('collapse');
  const [enabled, setEnabled] = useState(true);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setInstruction('');
    setThreshold(0.72);
    setAction('collapse');
    setEnabled(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanInstruction = instruction.trim();
    if (!cleanName || !cleanInstruction) {
      onNotify('warning', '请填写规则名称与自然语言判定描述');
      return;
    }

    if (editingId) {
      const nextRules = rules.map((r) =>
        r.id === editingId
          ? {
              ...r,
              name: cleanName,
              instruction: cleanInstruction,
              threshold,
              action,
              enabled,
            }
          : r,
      );
      const ok = await onPatch({ filter: { customRules: nextRules } }, `已更新规则「${cleanName}」`);
      if (ok) resetForm();
      return;
    }

    const newRule: CustomRule = {
      id: sanitizeRuleId(`custom_${Date.now()}`),
      name: cleanName,
      instruction: cleanInstruction,
      threshold,
      action,
      enabled,
      createdAt: Date.now(),
    };

    const ok = await onPatch(
      { filter: { customRules: [...rules, newRule] } },
      `已新增自定义规则「${cleanName}」`,
    );
    if (ok) resetForm();
  };

  const handleApplyPreset = async (preset: PresetTemplate) => {
    const exists = rules.some((r) => r.id === preset.id || r.name === preset.name);
    if (exists) {
      onNotify('info', `模板「${preset.name}」已在规则列表中`);
      return;
    }
    const newRule: CustomRule = {
      id: preset.id,
      name: preset.name,
      instruction: preset.instruction,
      threshold: preset.threshold,
      action: preset.action,
      enabled: true,
      createdAt: Date.now(),
    };
    await onPatch(
      { filter: { customRules: [...rules, newRule] } },
      `已一键添加模板「${preset.name}」`,
    );
  };

  const handleStartEdit = (rule: CustomRule) => {
    setEditingId(rule.id);
    setName(rule.name);
    setInstruction(rule.instruction);
    setThreshold(rule.threshold);
    setAction(rule.action);
    setEnabled(rule.enabled);
  };

  const handleDelete = async (rule: CustomRule) => {
    const nextRules = rules.filter((r) => r.id !== rule.id);
    const ok = await onPatch({ filter: { customRules: nextRules } }, `已删除规则「${rule.name}」`);
    if (ok && editingId === rule.id) {
      resetForm();
    }
  };

  const handleToggleRule = async (rule: CustomRule, nextEnabled: boolean) => {
    const nextRules = rules.map((r) => (r.id === rule.id ? { ...r, enabled: nextEnabled } : r));
    await onPatch(
      { filter: { customRules: nextRules } },
      `规则「${rule.name}」已${nextEnabled ? '启用' : '停用'}`,
    );
  };

  return (
    <div className="space-y-4" data-testid="options-section-custom-rules">
      {/* Zero-extra-latency Explanation + One-click Presets */}
      <SectionCard
        title="一键预设规则模板"
        subtitle="所有自定义自然语言规则都会直接编译为 Gemini Decisions API（gemini-decision-2）的并行 noul 问题，与内置维度同次请求打分、零额外延迟"
        icon={<Sparkles className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PRESET_TEMPLATES.map((preset) => {
            const added = rules.some((r) => r.id === preset.id || r.name === preset.name);
            return (
              <div
                key={preset.id}
                className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3"
              >
                <div>
                  <div className="text-xs font-semibold text-slate-100">{preset.name}</div>
                  <p className="mt-1.5 line-clamp-3 text-[11px] leading-relaxed text-slate-400">
                    {preset.instruction}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={added}
                  data-testid={`btn-preset-${preset.id}`}
                  onClick={() => void handleApplyPreset(preset)}
                  className={`mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                    added
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 cursor-default'
                      : 'border-[#1D9BF0]/40 bg-[#1D9BF0]/12 text-sky-200 hover:bg-[#1D9BF0]/22'
                  }`}
                >
                  {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                  <span>{added ? '已添加到规则' : '一键添加'}</span>
                </button>
              </div>
            );
          })}
        </div>
      </SectionCard>

      {/* Create / Edit Rule Form */}
      <SectionCard
        title={editingId ? '编辑自定义规则' : '新建自然语言过滤规则'}
        subtitle="用中文或英文直接描述你不想看到的内容特征"
        icon={<Wand2 className="h-4 w-4 text-purple-400" />}
        rightSlot={
          editingId ? (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              <X className="h-3 w-3" />
              <span>取消编辑</span>
            </button>
          ) : null
        }
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-8">
              <label
                htmlFor="custom-rule-name"
                className="mb-1 block text-[11px] font-medium text-slate-300"
              >
                规则名称
              </label>
              <input
                id="custom-rule-name"
                type="text"
                value={name}
                data-testid="input-rule-name"
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：过滤卖课引流贴"
                className="w-full rounded-lg border border-slate-700/90 bg-[#0B0F14] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor="custom-rule-action"
                className="mb-1 block text-[11px] font-medium text-slate-300"
              >
                触发动作
              </label>
              <select
                id="custom-rule-action"
                value={action}
                data-testid="select-rule-action"
                onChange={(e) => setAction(e.target.value as DimensionAction)}
                className="w-full rounded-lg border border-slate-700/90 bg-[#0B0F14] px-2.5 py-2 text-xs text-slate-100 focus:border-[#1D9BF0] focus:outline-none"
              >
                <option value="collapse">仅折叠</option>
                <option value="stage_block">折叠并入拉黑队列</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="custom-rule-instruction"
              className="mb-1 block text-[11px] font-medium text-slate-300"
            >
              自然语言判定描述（直接编译为 noul 判定问题）
            </label>
            <textarea
              id="custom-rule-instruction"
              rows={3}
              value={instruction}
              data-testid="input-rule-instruction"
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="例如：判断该推文是否在贩卖 AI 焦虑、推销付费提示词或要求评论关键词领资料..."
              className="w-full resize-y rounded-lg border border-slate-700/90 bg-[#0B0F14] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-800 bg-[#0B0F14]/70 px-3 py-2.5">
            <div className="min-w-[180px] flex-1">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="custom-rule-threshold" className="text-slate-400">
                  概率阈值
                </label>
                <span className="xp-tabular font-semibold text-sky-300">
                  {formatPercent(threshold)}
                </span>
              </div>
              <input
                id="custom-rule-threshold"
                type="range"
                min={0.5}
                max={0.95}
                step={0.01}
                value={threshold}
                aria-label="自定义规则概率阈值"
                aria-valuetext={formatPercent(threshold)}
                data-testid="slider-rule-threshold"
                onChange={(e) => setThreshold(Number(e.target.value))}
                className="xp-slider mt-1.5 w-full"
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-300">立即启用</span>
              <ToggleSwitch
                size="sm"
                checked={enabled}
                label="新规则是否启用"
                onChange={setEnabled}
              />
            </div>

            <button
              type="submit"
              data-testid="btn-submit-rule"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1D9BF0] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#1a8cd8]"
            >
              {editingId ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{editingId ? '保存修改' : '添加规则'}</span>
            </button>
          </div>
        </form>
      </SectionCard>

      {/* Saved Custom Rules List */}
      <SectionCard
        title={`已保存的自定义规则 (${rules.length})`}
        subtitle="可随时启停、调整或删除"
      >
        {rules.length === 0 ? (
          <EmptyState
            icon={<Wand2 className="h-5 w-5 text-slate-400" />}
            title="尚未添加自定义规则"
            description="你可以从上方一键导入预设模板，或使用自然语言创建专属过滤规则。"
          />
        ) : (
          <div className="space-y-2.5">
            {rules.map((rule) => (
              <article
                key={rule.id}
                data-testid={`custom-rule-item-${rule.id}`}
                className={`rounded-xl border p-3 transition ${
                  rule.enabled
                    ? 'border-slate-800 bg-[#0B0F14]/80'
                    : 'border-slate-800/50 bg-[#0B0F14]/40 opacity-65'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-xs font-semibold text-slate-100">{rule.name}</h3>
                      <ProbabilityPill probability={rule.threshold} tone="sky" label="阈值" />
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          rule.action === 'stage_block'
                            ? 'border-rose-500/35 bg-rose-500/15 text-rose-300'
                            : 'border-slate-700 bg-slate-800 text-slate-300'
                        }`}
                      >
                        {rule.action === 'stage_block' ? '折叠+进拉黑队列' : '仅折叠'}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      {rule.instruction}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <ToggleSwitch
                      size="sm"
                      checked={rule.enabled}
                      label={`切换规则 ${rule.name}`}
                      onChange={(next) => void handleToggleRule(rule, next)}
                    />
                    <button
                      type="button"
                      aria-label={`编辑规则 ${rule.name}`}
                      data-testid={`btn-edit-rule-${rule.id}`}
                      onClick={() => handleStartEdit(rule)}
                      className="cursor-pointer rounded-md border border-slate-700/80 bg-slate-800/70 p-1.5 text-slate-300 hover:bg-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`删除规则 ${rule.name}`}
                      data-testid={`btn-delete-rule-${rule.id}`}
                      onClick={() => void handleDelete(rule)}
                      className="cursor-pointer rounded-md border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
