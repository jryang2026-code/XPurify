import { useState, type FormEvent } from 'react';
import { AlertCircle, Plus, Regex, X } from 'lucide-react';
import {
  MAX_MUTED_KEYWORDS_COUNT,
  parseRegexLiteral,
  validateMutedKeyword,
} from '@shared/keyword-matcher';
import type { DeepPartial, ExtensionSettings } from '@shared/types';
import { FormInput } from '@ui/shared/components';

interface MutedKeywordsSectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
}

const MUTED_KEYWORDS_COPY = {
  description:
    '命中推文正文或话题标签后直接在本地即时折叠，零延迟、$0 额度消耗，未配置 API Key 也可独立运行；白名单与受保护账号优先豁免。',
  placeholder: '输入关键词、#标签 或 /正则/i（如 #giveaway、免费领资料、/\\b(airdrop|presale)\\b/i）',
  addButton: '添加',
  emptyText: '暂未配置本地屏蔽词。支持不区分大小写的关键词/短语，以及 /pattern/ 或 /pattern/i 正则。',
  duplicateError: '该关键词或正则规则已存在',
  limitError: `最多支持 ${MAX_MUTED_KEYWORDS_COUNT} 条本地屏蔽规则`,
} as const;

export function MutedKeywordsSection({ settings, onPatch }: MutedKeywordsSectionProps) {
  const mutedKeywords = settings.filter.mutedKeywords ?? [];
  const [draft, setDraft] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const check = validateMutedKeyword(draft);
    if (!check.ok) {
      setValidationError(check.errorZh ?? '规则格式无效');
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
    const ok = await onPatch(
      { filter: { mutedKeywords: next } },
      `已添加本地屏蔽规则：${check.normalized}（$0 本地过滤）`,
    );
    if (ok) {
      setDraft('');
    }
  };

  const handleRemove = (target: string) => {
    const next = mutedKeywords.filter((item) => item !== target);
    void onPatch(
      { filter: { mutedKeywords: next } },
      `已移除本地屏蔽规则：${target}`,
    );
  };

  return (
    <div className="space-y-3" data-testid="options-section-muted-keywords">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] leading-relaxed text-slate-400">
          {MUTED_KEYWORDS_COPY.description}
        </p>
        <span
          data-testid="badge-muted-keywords-count"
          className="xp-tabular shrink-0 rounded-full border border-slate-700/80 bg-slate-800/70 px-2 py-0.5 text-[10.5px] text-slate-300"
        >
          {mutedKeywords.length}
        </span>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-1.5">
        <FormInput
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
          className={`min-w-0 flex-1 bg-[#11161D] px-2.5 py-1.5 text-xs ${
            validationError ? 'border-rose-500/70' : ''
          }`.trim()}
        />
        <button
          type="submit"
          data-testid="btn-add-muted-keyword"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{MUTED_KEYWORDS_COPY.addButton}</span>
        </button>
      </form>

      {validationError ? (
        <div
          role="alert"
          data-testid="muted-keyword-error"
          className="flex items-start gap-1.5 rounded-lg border border-rose-500/35 bg-rose-950/35 px-2.5 py-2 text-[11px] text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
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
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
      ) : (
        <p
          data-testid="muted-keywords-empty"
          className="rounded-lg border border-slate-800/80 bg-[#0B0F14]/65 px-3 py-2 text-[11px] text-slate-400"
        >
          {MUTED_KEYWORDS_COPY.emptyText}
        </p>
      )}
    </div>
  );
}
