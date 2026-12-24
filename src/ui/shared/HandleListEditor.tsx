import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { normalizeHandle } from '@shared/storage';
import { LabeledInput } from '@ui/shared/components';

const DEFAULT_INPUT_CLASS =
  'w-full rounded-lg border border-slate-700/90 bg-[#11161D] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none';

const DEFAULT_SUBMIT_CLASS =
  'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700';

const DEFAULT_REMOVE_BUTTON_CLASS = 'cursor-pointer rounded-full p-0.5 hover:bg-white/10';

export interface HandleListEditorProps {
  title?: string;
  subtitle?: string;
  inputLabel?: string;
  frameless?: boolean;
  handles: readonly string[];
  placeholder: string;
  badgeCls: string;
  submitLabel?: string;
  emptyText?: string;
  removeAriaLabel?: (handle: string) => string;
  inputClassName?: string;
  submitClassName?: string;
  removeButtonClassName?: string;
  inputTestId?: string;
  submitTestId?: string;
  quickAdds?: readonly string[];
  onAdd: (handle: string) => boolean | void | Promise<boolean | void>;
  onRemove: (handle: string) => void | Promise<void>;
}

export function HandleListEditor({
  title,
  subtitle,
  inputLabel,
  frameless = false,
  handles,
  placeholder,
  badgeCls,
  submitLabel = '添加',
  emptyText = '暂无条目',
  removeAriaLabel = (h) => `移除 @${h}`,
  inputClassName = DEFAULT_INPUT_CLASS,
  submitClassName = DEFAULT_SUBMIT_CLASS,
  removeButtonClassName = DEFAULT_REMOVE_BUTTON_CLASS,
  inputTestId,
  submitTestId,
  quickAdds,
  onAdd,
  onRemove,
}: HandleListEditorProps) {
  const [draft, setDraft] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeHandle(draft);
    if (!norm) return;
    const result = onAdd(norm);
    if (result instanceof Promise) {
      const resolved = await result;
      if (resolved !== false) {
        setDraft('');
      }
    } else if (result !== false) {
      setDraft('');
    }
  };

  return (
    <div
      className={
        frameless
          ? 'space-y-2.5'
          : 'rounded-xl border border-slate-800/90 bg-[#0B0F14]/75 p-3 space-y-2.5'
      }
    >
      {title || subtitle ? (
        <div>
          {title ? <div className="text-xs font-semibold text-slate-100">{title}</div> : null}
          {subtitle ? <div className="text-[11px] text-slate-400">{subtitle}</div> : null}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="flex items-end gap-1.5">
        <LabeledInput
          className="min-w-0 flex-1"
          label={inputLabel ?? placeholder}
          type="text"
          value={draft}
          data-testid={inputTestId}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
          inputClassName={inputClassName}
        />
        <button type="submit" data-testid={submitTestId} className={submitClassName}>
          <Plus className="h-3.5 w-3.5" />
          <span>{submitLabel}</span>
        </button>
      </form>

      {quickAdds && quickAdds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-slate-500">推荐锚点：</span>
          {quickAdds.map((h) => {
            const exists = handles.includes(h.toLowerCase());
            return (
              <button
                key={h}
                type="button"
                disabled={exists}
                onClick={() => void onAdd(h.toLowerCase())}
                className="cursor-pointer rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-default disabled:opacity-45"
              >
                + @{h}
              </button>
            );
          })}
        </div>
      ) : null}

      {handles.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {handles.map((h) => (
            <span
              key={h}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${badgeCls}`}
            >
              <span>@{h}</span>
              <button
                type="button"
                aria-label={removeAriaLabel(h)}
                onClick={() => void onRemove(h)}
                className={removeButtonClassName}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-slate-500">{emptyText}</p>
      )}
    </div>
  );
}
