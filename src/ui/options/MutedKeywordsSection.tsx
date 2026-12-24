import { useState, type FormEvent } from 'react';
import { AlertCircle, Filter, Plus, Regex, X } from 'lucide-react';
import {
  MAX_MUTED_KEYWORDS_COUNT,
  parseRegexLiteral,
  validateMutedKeyword,
} from '@shared/keyword-matcher';
import type { DeepPartial, ExtensionSettings } from '@shared/types';
import { SectionCard } from '@ui/shared/components';

interface MutedKeywordsSectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
}

const MUTED_KEYWORDS_COPY = {
  title: '本地关键词与正则屏蔽（Local Keyword & Regex Mute）',
  subtitle:
    '在调用 Gemini 前纯本地即时折叠匹配的短语、话题标签或 /正则/，零延迟、$0 额度消耗，未配置 API Key 也可独立运行。白名单与受保护账号优先豁免。',
  subtitleEn:
    '$0 local filter · Zero API latency & quota cost (works without Gemini API key). Whitelisted & protected accounts remain safe.',
  placeholder: '输入关键词、#标签 或 /regex/i（例如 #giveaway、免费领资料、/\\b(airdrop|presale)\\b/i）',
  addButton: '添加 / Add',
  emptyText:
    '暂未配置本地屏蔽词。支持大小写不敏感的普通关键词/短语，以及 /pattern/ 或 /pattern/i 正则语法。',
  emptyTextEn:
    'No muted keywords yet. Supports case-insensitive plain keywords/phrases and /pattern/ or /pattern/i regex syntax.',
  duplicateError: '该关键词或正则规则已存在 / This keyword or regex pattern already exists.',
  limitError: `最多支持 ${MAX_MUTED_KEYWORDS_COUNT} 条本地屏蔽规则 / Maximum ${MAX_MUTED_KEYWORDS_COUNT} local mute rules allowed.`,
} as const;

export function MutedKeywordsSection({ settings, onPatch }: MutedKeywordsSectionProps) {
  const mutedKeywords = settings.filter.mutedKeywords ?? [];
  const [draft, setDraft] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const check = validateMutedKeyword(draft);
    if (!check.ok) {
      const msg = [check.errorZh, check.errorEn].filter(Boolean).join(' / ');
      setValidationError(msg);
      return;
    }

    if (mutedKeywords.length >= MAX_MUTED_KEYWORDS_COUNT) {
      setValidationError(MUTED_KEYWORDS_COPY.limitError);
      return;
    }

    const exists = mutedKeywords.some((existing) =>
      check.isRegex
        ? existing === check.normalized
        : existing.toLowerCase() === check.normalized.toLowerCase(),
    );
    if (exists) {
      setValidationError(MUTED_KEYWORDS_COPY.duplicateError);
      return;
    }

    setValidationError(null);
    const next = [...mutedKeywords, check.normalized];
    setDraft('');
    void onPatch(
      { filter: { mutedKeywords: next } },
      `已添加本地屏蔽规则：${check.normalized}（$0 本地过滤）`,
    );
  };

  const handleRemove = (target: string) => {
    const next = mutedKeywords.filter((item) => item !== target);
    void onPatch(
      { filter: { mutedKeywords: next } },
      `已移除本地屏蔽规则：${target}`,
    );
  };

  return (
    <SectionCard
      title={MUTED_KEYWORDS_COPY.title}
      subtitle={MUTED_KEYWORDS_COPY.subtitle}
      icon={<Filter className="h-4 w-4 text-emerald-400" />}
      rightSlot={
        <div className="flex items-center gap-1.5">
          <span
            data-testid="badge-local-keyword-zero-cost"
            className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
          >
            $0 Local Filter
          </span>
          <span
            data-testid="badge-muted-keywords-count"
            className="xp-tabular rounded-full border border-slate-700/80 bg-slate-800/70 px-2 py-0.5 text-[10.5px] text-slate-300"
          >
            {mutedKeywords.length}
          </span>
        </div>
      }
    >
      <div className="space-y-3" data-testid="options-section-muted-keywords">
        <p className="text-[11px] leading-relaxed text-slate-400">
          {MUTED_KEYWORDS_COPY.subtitleEn}
        </p>

        <form onSubmit={handleSubmit} className="flex gap-1.5">
          <input
            type="text"
            value={draft}
            data-testid="input-muted-keyword"
            aria-label="添加本地屏蔽关键词或正则"
            aria-invalid={validationError ? 'true' : 'false'}
            onChange={(e) => {
              setDraft(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder={MUTED_KEYWORDS_COPY.placeholder}
            className={`min-w-0 flex-1 rounded-lg border bg-[#0B0F14]/85 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none ${
              validationError
                ? 'border-rose-500/70 focus:border-rose-400'
                : 'border-slate-700/90 focus:border-[#1D9BF0]'
            }`}
          />
          <button
            type="submit"
            data-testid="btn-add-muted-keyword"
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{MUTED_KEYWORDS_COPY.addButton}</span>
          </button>
        </form>

        {validationError ? (
          <div
            role="alert"
            data-testid="muted-keyword-error"
            className="flex items-start gap-1.5 rounded-lg border border-rose-500/35 bg-rose-950/35 px-2.5 py-2 text-[11px] text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span>{validationError}</span>
          </div>
        ) : null}

        {mutedKeywords.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" data-testid="muted-keywords-list">
            {mutedKeywords.map((entry) => {
              const isRegex = parseRegexLiteral(entry).isRegex;
              return (
                <span
                  key={entry}
                  data-testid="muted-keyword-chip"
                  className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
                    isRegex
                      ? 'border-purple-500/35 bg-purple-950/45 font-mono text-purple-200'
                      : 'border-emerald-500/35 bg-emerald-950/40 text-emerald-200'
                  }`}
                >
                  {isRegex ? (
                    <Regex className="h-3 w-3 shrink-0 text-purple-300" aria-hidden="true" />
                  ) : null}
                  <span className="truncate">{entry}</span>
                  <button
                    type="button"
                    aria-label={`移除屏蔽词 ${entry}`}
                    data-testid={`btn-remove-muted-keyword-${entry}`}
                    onClick={() => handleRemove(entry)}
                    className="cursor-pointer rounded-full p-0.5 hover:bg-white/10"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : (
          <div
            data-testid="muted-keywords-empty"
            className="rounded-lg border border-slate-800/80 bg-[#0B0F14]/65 px-3 py-2 text-[11px] text-slate-400"
          >
            <div>{MUTED_KEYWORDS_COPY.emptyText}</div>
            <div className="mt-0.5 text-[10.5px] text-slate-500">
              {MUTED_KEYWORDS_COPY.emptyTextEn}
            </div>
          </div>
        )}
      </div>
    </SectionCard>
  );
}
