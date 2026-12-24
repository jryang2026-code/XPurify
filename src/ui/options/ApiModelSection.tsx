import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wifi,
  XCircle,
} from 'lucide-react';
import { GEMINI_API_CONFIG } from '@shared/constants';
import type {
  ApiTierMode,
  DecisionModelId,
  DeepPartial,
  ExtensionSettings,
  FactCheckModelId,
  ImageResolutionMode,
} from '@shared/types';
import { SectionCard, ToggleSwitch } from '@ui/shared/components';
import { sendRuntimeMessage } from '@ui/shared/runtime';

interface ApiModelSectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

interface TestResultState {
  valid: boolean;
  latencyMs: number;
  message: string;
  tierHint?: string;
}

export function ApiModelSection({ settings, onPatch, onNotify }: ApiModelSectionProps) {
  const [apiKeyDraft, setApiKeyDraft] = useState(settings.api.geminiApiKey);
  const [showKey, setShowKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [testResult, setTestResult] = useState<TestResultState | null>(null);

  useEffect(() => {
    setApiKeyDraft(settings.api.geminiApiKey);
  }, [settings.api.geminiApiKey]);

  const trimmedDraft = apiKeyDraft.trim();
  const isDirty = trimmedDraft !== settings.api.geminiApiKey.trim();

  const handleSaveKey = async () => {
    setSavingKey(true);
    const ok = await onPatch(
      { api: { geminiApiKey: trimmedDraft } },
      trimmedDraft ? 'Gemini API Key 已加密保存至本地存储' : '已清除 Gemini API Key',
    );
    setSavingKey(false);
    if (ok) {
      setTestResult(null);
    }
  };

  const handleTestKey = async () => {
    const keyToTest = trimmedDraft || settings.api.geminiApiKey.trim();
    if (!keyToTest) {
      setTestResult({
        valid: false,
        latencyMs: 0,
        message: '请先输入 Gemini API Key 再测试连接',
      });
      return;
    }

    setTestingKey(true);
    setTestResult(null);
    const res = await sendRuntimeMessage({
      type: 'TEST_API_KEY',
      apiKey: keyToTest,
      decisionModel: settings.api.decisionModel,
    });
    setTestingKey(false);

    if (res.ok) {
      setTestResult(res.data);
      if (res.data.valid) {
        onNotify('success', `API 连接成功（延迟 ${res.data.latencyMs}ms）`);
        if (isDirty) {
          await onPatch({ api: { geminiApiKey: keyToTest } });
        }
      } else {
        onNotify('error', res.data.message || 'API Key 校验未通过');
      }
    } else {
      setTestResult({
        valid: false,
        latencyMs: 0,
        message: res.error,
      });
      onNotify('error', res.error);
    }
  };

  const imageModes: ReadonlyArray<{
    id: ImageResolutionMode;
    title: string;
    tokens: string;
    desc: string;
  }> = [
    { id: 'off', title: '关闭审图', tokens: '0 tok', desc: '仅分析推文文本与账号元数据，最省费用' },
    { id: 'low', title: '低清审图（推荐）', tokens: '280 tok/图', desc: '足以识别夸张截图、旧图翻炒与图表吹牛' },
    { id: 'medium', title: '中清审图', tokens: '560 tok/图', desc: '更清晰读取代码/文字密集长截图' },
  ];

  const tierOptions: ReadonlyArray<{
    id: ApiTierMode;
    title: string;
    badge: string;
    desc: string;
  }> = [
    {
      id: 'paid',
      title: 'Paid Tier（付费层）',
      badge: '$0.10 / 1M 输入 tok',
      desc: '更高并发与极低单价（1,000 条推文约 $0.06），推荐日常高频浏览使用。',
    },
    {
      id: 'free',
      title: 'Free Tier（免费层）',
      badge: '保守限流模式',
      desc: '自动放慢并发节奏以适配免费额度配额，适合轻度体验与测试。',
    },
  ];

  const decisionModels = Object.values(GEMINI_API_CONFIG.DECISION_MODELS);
  const factCheckModels = Object.values(GEMINI_API_CONFIG.FACT_CHECK_MODELS);
  const imageResSummary =
    settings.api.imageResolution === 'off'
      ? '关闭审图'
      : settings.api.imageResolution === 'medium'
        ? '中清审图'
        : '低清审图';

  return (
    <div className="space-y-4" data-testid="options-section-api">
      {/* Gemini API Key Card */}
      <SectionCard
        title="Gemini API Key（BYOK 本地直连）"
        subtitle="用于调用 Gemini Decision 2（gemini-decision-2）毫秒级多维判定与按需联网核查"
        icon={<KeyRound className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKeyDraft}
                data-testid="input-gemini-api-key"
                aria-label="Gemini API Key"
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder="输入 Google AI Studio Authorization Key"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-lg border border-slate-700/90 bg-[#0B0F14] py-2 pr-9 pl-3 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none"
              />
              <button
                type="button"
                aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                aria-pressed={showKey}
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-slate-400 hover:text-slate-100"
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>

            <button
              type="button"
              disabled={savingKey || !isDirty}
              data-testid="btn-save-api-key"
              onClick={() => void handleSaveKey()}
              className="cursor-pointer rounded-lg bg-[#1D9BF0] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#1a8cd8] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingKey ? '保存中...' : '保存 Key'}
            </button>

            <button
              type="button"
              disabled={testingKey}
              data-testid="btn-test-api-key"
              onClick={() => void handleTestKey()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
            >
              {testingKey ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1D9BF0]" />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-[#1D9BF0]" />
              )}
              <span>{testingKey ? '测试中...' : '测试连接'}</span>
            </button>
          </div>

          {/* Security & 2026 Key Note */}
          <div className="flex items-start gap-2 rounded-lg border border-slate-800 bg-[#0B0F14]/80 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>
              安全说明：API Key 仅保存在本地 <code className="text-slate-300">chrome.storage.local</code>
              ，绝不上传第三方服务器，也不会注入到 x.com 页面脚本中。推荐使用 2026 AI Studio Authorization Key（或仅开启 Generative Language API 权限的受限 Key）。
            </span>
          </div>

          {/* Live Test Result */}
          {testResult ? (
            <div
              role={testResult.valid ? 'status' : 'alert'}
              aria-live="polite"
              data-testid="api-key-test-result"
              className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                testResult.valid
                  ? 'border-emerald-500/35 bg-emerald-950/35 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
              }`}
            >
              {testResult.valid ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <span>{testResult.valid ? '连接正常' : '连接测试失败'}</span>
                  {testResult.latencyMs > 0 ? (
                    <span className="xp-tabular rounded bg-black/30 px-1.5 py-0.5 text-[11px]">
                      延迟 {testResult.latencyMs} ms
                    </span>
                  ) : null}
                  {testResult.tierHint ? (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[11px] text-emerald-300">
                      {testResult.tierHint}
                    </span>
                  ) : null}
                </div>
                <p className="text-[11px] opacity-90">{testResult.message}</p>
              </div>
            </div>
          ) : null}
        </div>
      </SectionCard>

      {/* Paid vs Free Tier (Always Visible) */}
      <SectionCard
        title="API 配额层级"
        subtitle="控制请求并发与费用估算策略"
        icon={<Sparkles className="h-4 w-4 text-amber-400" />}
      >
        <div
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
          role="group"
          aria-label="API 配额层级"
        >
          {tierOptions.map((opt) => {
            const selected = settings.api.apiTier === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={selected}
                onClick={() => void onPatch({ api: { apiTier: opt.id } }, `已切换为 ${opt.title}`)}
                className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                  selected
                    ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/10 ring-1 ring-[#1D9BF0]/30'
                    : 'border-slate-800 bg-[#0B0F14]/70 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">{opt.title}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    {opt.badge}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{opt.desc}</p>
              </button>
            );
          })}
        </div>
      </SectionCard>

      {/* Progressive Disclosure: Advanced Model & Vision Settings */}
      <details
        data-testid="drawer-advanced-api"
        className="xp-drawer group rounded-xl border border-slate-800/90 bg-[#11161D]"
      >
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-200 select-none hover:text-slate-50">
          <div className="flex items-center gap-2">
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 group-open:rotate-90"
            />
            <span>高级模型与审图参数</span>
          </div>
          <span className="xp-tabular truncate text-[11px] font-normal text-slate-400">
            当前：{settings.api.decisionModel} · {imageResSummary} · {settings.api.factCheckModel}{' '}
            核查
          </span>
        </summary>

        <div className="space-y-4 border-t border-slate-800/80 p-3.5">
          {/* Stage-1 Decision Model Selector */}
          <SectionCard
            title="一阶段判定模型（Decisions API）"
            subtitle="用于实时信息流与回复区多维度并行打分，零输出 Token 消耗"
            icon={<Cpu className="h-4 w-4 text-[#1D9BF0]" />}
          >
            <div
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              role="group"
              aria-label="一阶段判定模型"
            >
              {decisionModels.map((model) => {
                const selected = settings.api.decisionModel === model.id;
                return (
                  <button
                    key={model.id}
                    type="button"
                    data-testid={`btn-decision-model-${model.id}`}
                    aria-pressed={selected}
                    onClick={() =>
                      void onPatch(
                        { api: { decisionModel: model.id as DecisionModelId } },
                        `一阶段判定模型已切换为 ${model.id}`,
                      )
                    }
                    className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/10 ring-1 ring-[#1D9BF0]/30'
                        : 'border-slate-800 bg-[#0B0F14]/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100">{model.labelZh}</span>
                      <span className="xp-tabular shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                        {model.latencyHint}
                      </span>
                    </div>
                    <div className="xp-tabular mt-1.5 text-[11px] text-emerald-300/90">
                      ${model.inputUsdPer1M.toFixed(2)} / 1M 输入 tok · 0 输出
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                      <span>{model.probabilityRange}</span>
                      <code className="text-[10px] text-slate-500">{model.id}</code>
                    </div>
                  </button>
                );
              })}
            </div>
          </SectionCard>

          {/* Multimodal Image Vision Settings */}
          <SectionCard
            title="多模态审图配置"
            subtitle="将推文配图与视频封面以低成本分辨率送入 Gemini Decisions API 联合判断"
            icon={<ImageIcon className="h-4 w-4 text-emerald-400" />}
          >
            <div className="space-y-3.5">
              <div
                className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                role="group"
                aria-label="多模态审图分辨率"
              >
                {imageModes.map((mode) => {
                  const selected = settings.api.imageResolution === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() =>
                        void onPatch(
                          { api: { imageResolution: mode.id } },
                          `审图分辨率已设为：${mode.title}`,
                        )
                      }
                      className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                        selected
                          ? 'border-emerald-500/60 bg-emerald-500/10 ring-1 ring-emerald-500/30'
                          : 'border-slate-800 bg-[#0B0F14]/70 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-slate-100">{mode.title}</span>
                      </div>
                      <div className="xp-tabular mt-1 text-[11px] font-medium text-emerald-300">
                        {mode.tokens}
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{mode.desc}</p>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-[#0B0F14]/70 px-3 py-2.5">
                <div>
                  <div className="text-xs font-medium text-slate-200">每条推文最多分析图片数</div>
                  <div className="text-[11px] text-slate-400">
                    超出数量的图片将被跳过以控制 Token 支出（推荐 2 张）
                  </div>
                </div>
                <div className="flex items-center gap-1.5" role="group" aria-label="每条推文最多分析图片数">
                  {[1, 2, 3, 4].map((count) => {
                    const active = settings.api.maxImagesPerTweet === count;
                    return (
                      <button
                        key={count}
                        type="button"
                        aria-pressed={active}
                        aria-label={`最多分析 ${count} 张图片`}
                        disabled={settings.api.imageResolution === 'off'}
                        onClick={() =>
                          void onPatch(
                            { api: { maxImagesPerTweet: count } },
                            `单条推文最多审图 ${count} 张`,
                          )
                        }
                        className={`xp-tabular h-7 w-8 cursor-pointer rounded-md border text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                          active
                            ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/20 text-sky-200'
                            : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {count}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </SectionCard>

          {/* Stage-2 Fact-Check Model */}
          <SectionCard
            title="Stage-2 按需联网核查模型（Google Search Grounding）"
            subtitle="仅在点击“联网核查”按钮时触发，不会对普通信息流自动计费"
            icon={<Globe className="h-4 w-4 text-sky-400" />}
          >
            <div className="space-y-3">
              <div
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                role="group"
                aria-label="联网核查模型"
              >
                {factCheckModels.map((model) => {
                  const selected = settings.api.factCheckModel === model.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() =>
                        void onPatch(
                          { api: { factCheckModel: model.id as FactCheckModelId } },
                          `联网核查模型已切换为 ${model.id}`,
                        )
                      }
                      className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                        selected
                          ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/10 ring-1 ring-[#1D9BF0]/30'
                          : 'border-slate-800 bg-[#0B0F14]/70 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-100">{model.labelZh}</div>
                      <div className="xp-tabular mt-1.5 text-[11px] text-slate-400">
                        输入 ${model.inputUsdPer1M}/1M · 输出 ${model.outputUsdPer1M}/1M · thinking:{' '}
                        {model.thinkingLevel}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-[#0B0F14]/70 px-3 py-2.5">
                <div>
                  <div className="text-xs font-medium text-slate-200">
                    启用 <code className="text-sky-300">url_context</code> 穿透核查外链
                  </div>
                  <div className="text-[11px] text-slate-400">
                    自动读取推文附带的 GitHub / arXiv / 博客链接，精准识别旧闻新炒与数据夸大
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.api.factCheckUseUrlContext}
                  label="启用 url_context"
                  onChange={(next) =>
                    void onPatch(
                      { api: { factCheckUseUrlContext: next } },
                      next ? '已开启 url_context 链接核查' : '已关闭 url_context',
                    )
                  }
                />
              </div>
            </div>
          </SectionCard>
        </div>
      </details>
    </div>
  );
}
