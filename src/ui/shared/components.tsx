import {
  useEffect,
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { DIMENSION_METADATA } from '@shared/constants';
import { isCircuitBreakerActive } from '@shared/storage';
import type { BuiltInDimensionId, CircuitBreakerState } from '@shared/types';
import { formatCountdown, formatPercent } from './runtime';

// ----------------------------------------------------------------------------
// BrandMark
// ----------------------------------------------------------------------------

export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#1D9BF0]/15 ring-1 ring-[#1D9BF0]/35"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.68)}
        height={Math.round(size * 0.68)}
        viewBox="0 0 24 24"
        fill="none"
      >
        <path
          d="M12 2.5L4.5 5.6V11.4C4.5 16.4 7.7 20.9 12 22.3C16.3 20.9 19.5 16.4 19.5 11.4V5.6L12 2.5Z"
          fill="#1D9BF0"
          fillOpacity="0.22"
          stroke="#1D9BF0"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M9.2 9.2L14.8 14.8M14.8 9.2L9.2 14.8"
          stroke="#E6EDF3"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

// ----------------------------------------------------------------------------
// ToggleSwitch
// ----------------------------------------------------------------------------

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  size?: 'sm' | 'md';
  tone?: 'sky' | 'emerald' | 'amber';
  testId?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  label,
  size = 'md',
  tone = 'sky',
  testId,
}: ToggleSwitchProps) {
  const activeBg =
    tone === 'emerald'
      ? 'bg-emerald-500'
      : tone === 'amber'
        ? 'bg-amber-500'
        : 'bg-[#1D9BF0]';

  const trackCls = size === 'sm' ? 'h-4.5 w-8' : 'h-5.5 w-10';
  const thumbCls =
    size === 'sm'
      ? checked
        ? 'h-3.5 w-3.5 translate-x-4'
        : 'h-3.5 w-3.5 translate-x-0.5'
      : checked
        ? 'h-4 w-4 translate-x-5'
        : 'h-4 w-4 translate-x-0.5';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/60 disabled:cursor-not-allowed disabled:opacity-45 ${trackCls} ${
        checked ? activeBg : 'bg-slate-700/80'
      }`}
    >
      <span
        className={`inline-block transform rounded-full bg-white shadow-sm transition-transform duration-150 ${thumbCls}`}
      />
    </button>
  );
}

// ----------------------------------------------------------------------------
// ProbabilityPill & ReasonBadge
// ----------------------------------------------------------------------------

export type BadgeTone = 'amber' | 'rose' | 'orange' | 'purple' | 'sky' | 'red' | 'emerald' | 'slate';

const TONE_CLASSES: Record<BadgeTone, string> = {
  amber: 'bg-amber-500/12 text-amber-300 border-amber-500/30',
  rose: 'bg-rose-500/12 text-rose-300 border-rose-500/30',
  orange: 'bg-orange-500/12 text-orange-300 border-orange-500/30',
  purple: 'bg-purple-500/12 text-purple-300 border-purple-500/30',
  sky: 'bg-sky-500/12 text-sky-300 border-sky-500/30',
  red: 'bg-red-500/12 text-red-300 border-red-500/30',
  emerald: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/30',
  slate: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
};

export function resolveDimensionTone(dimensionId?: string): BadgeTone {
  if (!dimensionId) return 'slate';
  if (dimensionId in DIMENSION_METADATA) {
    return DIMENSION_METADATA[dimensionId as BuiltInDimensionId]?.badgeColor ?? 'slate';
  }
  if (dimensionId.startsWith('custom_')) return 'sky';
  return 'slate';
}

export function ProbabilityPill({
  probability,
  tone,
  label,
}: {
  probability: number;
  tone?: BadgeTone;
  label?: string;
}) {
  const autoTone: BadgeTone =
    tone ?? (probability >= 0.85 ? 'rose' : probability >= 0.7 ? 'amber' : 'slate');
  return (
    <span
      className={`xp-tabular inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${TONE_CLASSES[autoTone] ?? TONE_CLASSES.slate}`}
    >
      {label ? <span>{label}</span> : null}
      <span>{formatPercent(probability)}</span>
    </span>
  );
}

export function ReasonBadge({
  label,
  dimensionId,
  tone,
  probability,
}: {
  label: string;
  dimensionId?: string;
  tone?: BadgeTone;
  probability?: number;
}) {
  const resolvedTone = tone ?? resolveDimensionTone(dimensionId);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${TONE_CLASSES[resolvedTone] ?? TONE_CLASSES.slate}`}
    >
      {dimensionId === 'genuine_builder' ? (
        <Sparkles className="h-3 w-3 shrink-0" />
      ) : null}
      <span className="truncate">{label}</span>
      {typeof probability === 'number' ? (
        <span className="xp-tabular opacity-90">{formatPercent(probability)}</span>
      ) : null}
    </span>
  );
}

// ----------------------------------------------------------------------------
// CircuitBreakerBanner
// ----------------------------------------------------------------------------

export function CircuitBreakerBanner({
  state,
  onReset,
  compact = false,
  resetting = false,
}: {
  state: CircuitBreakerState;
  onReset: () => void;
  compact?: boolean;
  resetting?: boolean;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const active = isCircuitBreakerActive(state, nowMs);

  useEffect(() => {
    if (!active || !state.resumeAt) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, state.resumeAt]);

  if (!active) return null;

  const countdown = state.resumeAt ? formatCountdown(state.resumeAt, nowMs) : '待手动解除';

  if (compact) {
    return (
      <div
        role="alert"
        data-testid="circuit-breaker-banner"
        className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/12 px-2.5 py-2 text-xs text-rose-200"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <div className="min-w-0">
            <div className="truncate font-semibold text-rose-100">风控熔断保护已触发</div>
            <div className="xp-tabular truncate text-[11px] text-rose-300/90">
              剩余冷却 {countdown}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={resetting}
          onClick={onReset}
          className="shrink-0 cursor-pointer rounded-md border border-rose-400/40 bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/35 disabled:opacity-50"
        >
          解除熔断
        </button>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="circuit-breaker-banner"
      className="rounded-xl border border-rose-500/40 bg-rose-950/45 p-3 text-rose-100 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold text-rose-100">
                账号保护熔断已触发 · 已暂停 X 原生拉黑/静音
              </span>
              {state.httpStatus ? (
                <span className="xp-tabular rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
                  HTTP {state.httpStatus}
                </span>
              ) : null}
            </div>
            <p className="text-[11px] leading-relaxed text-rose-200/85">
              {state.reason || '检测到 X 平台频控或风控挑战，系统已自动停止原生操作以保护账号安全。'}
            </p>
            <div className="xp-tabular text-[11px] text-rose-300/90">
              自动恢复倒计时：<span className="font-semibold text-rose-100">{countdown}</span>
              <span className="ml-2 text-rose-300/75">（本地屏蔽与信息流净化不受影响）</span>
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={resetting}
          onClick={onReset}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/25 px-2.5 py-1.5 text-[11px] font-medium text-rose-50 transition hover:bg-rose-500/40 disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3" />
          <span>手动解除熔断</span>
        </button>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// ApiKeyMissingBanner
// ----------------------------------------------------------------------------

export function ApiKeyMissingBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
      <div className="flex min-w-0 items-center gap-2">
        <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="truncate">尚未配置 Gemini API Key，当前仅本地规则生效</span>
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className="shrink-0 cursor-pointer rounded-md bg-amber-500/20 px-2 py-1 text-[11px] font-medium text-amber-100 ring-1 ring-amber-400/35 transition hover:bg-amber-500/30"
      >
        去配置
      </button>
    </div>
  );
}

// ----------------------------------------------------------------------------
// EmptyState
// ----------------------------------------------------------------------------

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-[#11161D]/60 px-4 py-8 text-center">
      <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-slate-800/80 text-slate-400 ring-1 ring-slate-700/60">
        {icon}
      </div>
      <p className="text-xs font-medium text-slate-200">{title}</p>
      {description ? (
        <p className="mt-1 max-w-[280px] text-[11px] leading-relaxed text-slate-400">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

// ----------------------------------------------------------------------------
// ToastBanner
// ----------------------------------------------------------------------------

export interface ToastMessage {
  id: number;
  tone: 'success' | 'error' | 'info' | 'warning';
  text: string;
}

export function ToastBanner({
  toast,
  onDismiss,
}: {
  toast: ToastMessage | null;
  onDismiss: () => void;
}) {
  if (!toast) return null;

  const styles = {
    success: 'border-emerald-500/35 bg-emerald-950/90 text-emerald-100',
    error: 'border-rose-500/40 bg-rose-950/90 text-rose-100',
    warning: 'border-amber-500/40 bg-amber-950/90 text-amber-100',
    info: 'border-sky-500/35 bg-slate-900/95 text-sky-100',
  }[toast.tone];

  const Icon = {
    success: CheckCircle2,
    error: ShieldAlert,
    warning: AlertTriangle,
    info: Info,
  }[toast.tone];

  return (
    <div
      role="status"
      data-testid="toast-banner"
      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur ${styles}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{toast.text}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭提示"
        className="shrink-0 cursor-pointer rounded p-0.5 opacity-75 hover:opacity-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// ----------------------------------------------------------------------------
// SectionCard
// ----------------------------------------------------------------------------

export function SectionCard({
  title,
  subtitle,
  icon,
  rightSlot,
  children,
  className = '',
  tone = 'default',
}: {
  title?: string;
  subtitle?: string;
  icon?: ReactNode;
  rightSlot?: ReactNode;
  children: ReactNode;
  className?: string;
  tone?: 'default' | 'emerald' | 'rose';
}) {
  const borderClass =
    tone === 'emerald'
      ? 'border-emerald-500/30 bg-emerald-950/15'
      : tone === 'rose'
        ? 'border-rose-500/30 bg-rose-950/15'
        : 'border-slate-800/90 bg-[#11161D]';

  return (
    <section className={`rounded-xl border p-3.5 ${borderClass} ${className}`}>
      {title || rightSlot ? (
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            {icon ? <span className="mt-0.5 shrink-0">{icon}</span> : null}
            <div className="min-w-0">
              {title ? (
                <h2 className="text-xs font-semibold tracking-wide text-slate-100">{title}</h2>
              ) : null}
              {subtitle ? (
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">{subtitle}</p>
              ) : null}
            </div>
          </div>
          {rightSlot ? <div className="shrink-0">{rightSlot}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

// ----------------------------------------------------------------------------
// AuthorAvatar
// ----------------------------------------------------------------------------

const AVATAR_TONES = [
  'bg-sky-500/20 text-sky-300 ring-sky-500/30',
  'bg-emerald-500/20 text-emerald-300 ring-emerald-500/30',
  'bg-purple-500/20 text-purple-300 ring-purple-500/30',
  'bg-amber-500/20 text-amber-300 ring-amber-500/30',
  'bg-rose-500/20 text-rose-300 ring-rose-500/30',
];

export function AuthorAvatar({
  handle,
  displayName,
  avatarUrl,
  size = 32,
}: {
  handle: string;
  displayName?: string;
  avatarUrl?: string;
  size?: number;
}) {
  const [imgError, setImgError] = useState(false);
  const label = (displayName || handle || '?').trim();
  const initial = (label.replace(/^@+/, '')[0] ?? '?').toUpperCase();
  const toneIndex =
    Array.from(handle.toLowerCase()).reduce((acc, ch) => acc + ch.charCodeAt(0), 0) %
    AVATAR_TONES.length;
  const toneCls = AVATAR_TONES[toneIndex] ?? AVATAR_TONES[0];

  if (avatarUrl && !imgError) {
    return (
      <img
        src={avatarUrl}
        alt={label}
        onError={() => setImgError(true)}
        style={{ width: size, height: size }}
        className="shrink-0 rounded-full object-cover ring-1 ring-slate-700/80"
      />
    );
  }

  return (
    <span
      style={{ width: size, height: size }}
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-xs font-semibold ring-1 ${toneCls}`}
    >
      {initial}
    </span>
  );
}

// ----------------------------------------------------------------------------
// RangeSliderField
// ----------------------------------------------------------------------------

export interface RangeSliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (next: number) => void;
  valueDisplay: ReactNode;
  valueTestId?: string;
  disabled?: boolean;
  id?: string;
  testId?: string;
  tone?: 'sky' | 'emerald';
  className?: string;
  headerClassName?: string;
  labelClassName?: string;
  valueClassName?: string;
  sliderClassName?: string;
  footer?: ReactNode;
}

export function RangeSliderField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  valueDisplay,
  valueTestId,
  disabled = false,
  id,
  testId,
  tone = 'sky',
  className = '',
  headerClassName = 'flex items-center justify-between gap-2 text-xs',
  labelClassName = 'text-slate-300',
  valueClassName = 'xp-tabular font-semibold text-sky-300',
  sliderClassName = 'mt-2 w-full',
  footer,
}: RangeSliderFieldProps) {
  const generatedId = useId();
  const sliderId = id ?? generatedId;
  const toneCls = tone === 'emerald' ? 'xp-slider-emerald' : '';

  return (
    <div className={className}>
      <div className={headerClassName}>
        <label htmlFor={sliderId} className={`cursor-pointer ${labelClassName}`}>
          {label}
        </label>
        {typeof valueDisplay === 'string' || typeof valueDisplay === 'number' ? (
          <span className={valueClassName} data-testid={valueTestId}>
            {valueDisplay}
          </span>
        ) : (
          <div data-testid={valueTestId}>{valueDisplay}</div>
        )}
      </div>
      <input
        id={sliderId}
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`xp-slider ${toneCls} ${sliderClassName}`.trim()}
      />
      {footer}
    </div>
  );
}

// ----------------------------------------------------------------------------
// FormField, LabeledInput, LabeledSelect & LabeledTextarea
// ----------------------------------------------------------------------------

export interface FormFieldProps {
  label: string;
  id?: string;
  srOnlyLabel?: boolean;
  className?: string;
  labelClassName?: string;
  children: (id: string) => ReactNode;
}

export function FormField({
  label,
  id,
  srOnlyLabel = false,
  className = '',
  labelClassName = 'mb-1 block text-[11px] font-medium text-slate-300',
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;

  return (
    <div className={className}>
      <label htmlFor={fieldId} className={srOnlyLabel ? 'sr-only' : labelClassName}>
        {label}
      </label>
      {children(fieldId)}
    </div>
  );
}

export interface LabeledInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className'> {
  label: string;
  id?: string;
  srOnlyLabel?: boolean;
  className?: string;
  labelClassName?: string;
  inputClassName?: string;
  endAdornment?: ReactNode;
}

export function LabeledInput({
  label,
  id,
  srOnlyLabel = false,
  className = '',
  labelClassName,
  inputClassName = '',
  endAdornment,
  type = 'text',
  ...inputProps
}: LabeledInputProps) {
  return (
    <FormField
      label={label}
      id={id}
      srOnlyLabel={srOnlyLabel}
      className={className}
      labelClassName={labelClassName}
    >
      {(fieldId) =>
        endAdornment ? (
          <div className="relative">
            <input id={fieldId} type={type} className={inputClassName} {...inputProps} />
            {endAdornment}
          </div>
        ) : (
          <input id={fieldId} type={type} className={inputClassName} {...inputProps} />
        )
      }
    </FormField>
  );
}

export interface LabeledSelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'className'> {
  label: string;
  id?: string;
  srOnlyLabel?: boolean;
  className?: string;
  labelClassName?: string;
  selectClassName?: string;
  children: ReactNode;
}

export function LabeledSelect({
  label,
  id,
  srOnlyLabel = false,
  className = '',
  labelClassName,
  selectClassName = '',
  children,
  ...selectProps
}: LabeledSelectProps) {
  return (
    <FormField
      label={label}
      id={id}
      srOnlyLabel={srOnlyLabel}
      className={className}
      labelClassName={labelClassName}
    >
      {(fieldId) => (
        <select id={fieldId} className={selectClassName} {...selectProps}>
          {children}
        </select>
      )}
    </FormField>
  );
}

export interface LabeledTextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'className'> {
  label: string;
  id?: string;
  srOnlyLabel?: boolean;
  className?: string;
  labelClassName?: string;
  textareaClassName?: string;
}

export function LabeledTextarea({
  label,
  id,
  srOnlyLabel = false,
  className = '',
  labelClassName,
  textareaClassName = '',
  ...textareaProps
}: LabeledTextareaProps) {
  return (
    <FormField
      label={label}
      id={id}
      srOnlyLabel={srOnlyLabel}
      className={className}
      labelClassName={labelClassName}
    >
      {(fieldId) => <textarea id={fieldId} className={textareaClassName} {...textareaProps} />}
    </FormField>
  );
}
