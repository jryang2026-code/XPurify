import { useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Database,
  Download,
  FileJson,
  Trash2,
  Upload,
} from 'lucide-react';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { DeepPartial, ExtensionSettings } from '@shared/types';
import { SectionCard } from '@ui/shared/components';
import { sendRuntimeMessage } from '@ui/shared/runtime';

interface DataMaintenanceSectionProps {
  onSettingsReplaced: (next: ExtensionSettings) => void;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', text: string) => void;
}

export function DataMaintenanceSection({
  onSettingsReplaced,
  onPatch,
  onNotify,
}: DataMaintenanceSectionProps) {
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [clearingTarget, setClearingTarget] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExport = async () => {
    setExporting(true);
    const res = await sendRuntimeMessage({
      type: 'EXPORT_CONFIG',
      includeApiKey,
    });
    setExporting(false);

    if (!res.ok) {
      onNotify('error', res.error || '导出配置失败');
      return;
    }

    try {
      const blob = new Blob([res.data.json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const dateStr = new Date().toISOString().slice(0, 10);
      a.download = `xpurify-config-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify(
        'success',
        includeApiKey
          ? '配置已导出（包含 API Key，请注意妥善保管）'
          : '配置已导出（已自动剔除 API Key）',
      );
    } catch {
      onNotify('error', '触发文件下载失败');
    }
  };

  const runImportJson = async (rawJson: string) => {
    const trimmed = rawJson.trim();
    if (!trimmed) {
      onNotify('warning', '请先选择 JSON 配置文件或粘贴配置内容');
      return;
    }
    setImporting(true);
    const res = await sendRuntimeMessage({
      type: 'IMPORT_CONFIG',
      json: trimmed,
    });
    setImporting(false);

    if (res.ok) {
      onSettingsReplaced(res.data.settings);
      setImportText('');
      onNotify('success', '配置导入成功并已立即生效');
    } else {
      onNotify('error', res.error || '导入配置失败：JSON 格式或字段校验未通过');
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await runImportJson(text);
    } catch {
      onNotify('error', '读取配置文件失败');
    } finally {
      e.target.value = '';
    }
  };

  const handleClearCache = async (target: 'decisions' | 'fact_checks' | 'all') => {
    setClearingTarget(target);
    const res = await sendRuntimeMessage({ type: 'CLEAR_CACHE', target });
    setClearingTarget(null);

    if (!res.ok) {
      onNotify('error', res.error || '清理缓存失败');
      return;
    }

    if (target === 'decisions') {
      onNotify('success', '已清理推文判定缓存');
    } else if (target === 'fact_checks') {
      onNotify('success', '已清理联网核查缓存');
    } else {
      setConfirmResetAll(false);
      await onPatch(
        {
          enabled: DEFAULT_SETTINGS.enabled,
          filter: DEFAULT_SETTINGS.filter,
          safety: DEFAULT_SETTINGS.safety,
        },
        '已清除全部本地缓存、队列、审计日志并恢复默认规则配置',
      );
    }
  };

  return (
    <div className="space-y-4" data-testid="options-section-data">
      {/* Export Config */}
      <SectionCard
        title="导出配置（JSON）"
        subtitle="备份过滤维度阈值、自定义规则、白名单与安全限流配置，便于跨设备同步或分享预设"
        icon={<Download className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={includeApiKey}
              data-testid="checkbox-export-include-key"
              onChange={(e) => setIncludeApiKey(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#1D9BF0]"
            />
            <span>
              导出时包含 Gemini API Key
              <span className="ml-1 text-[11px] text-slate-500">（默认不勾选以防密钥泄露）</span>
            </span>
          </label>

          <button
            type="button"
            disabled={exporting}
            data-testid="btn-export-config"
            onClick={() => void handleExport()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1D9BF0] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#1a8cd8] disabled:opacity-50"
          >
            <FileJson className="h-3.5 w-3.5" />
            <span>{exporting ? '导出中...' : '导出 JSON 配置'}</span>
          </button>
        </div>
      </SectionCard>

      {/* Import Config */}
      <SectionCard
        title="导入配置（JSON）"
        subtitle="支持导入 XPurify 导出的 JSON 文件；若导入文件未包含 API Key，将自动保留本地已有 Key"
        icon={<Upload className="h-4 w-4 text-emerald-400" />}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="选择 JSON 配置文件"
              tabIndex={-1}
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5 text-emerald-400" />
              <span>选择 JSON 文件导入</span>
            </button>
          </div>

          <div className="space-y-2">
            <textarea
              rows={4}
              value={importText}
              aria-label="粘贴 JSON 配置内容"
              data-testid="textarea-import-json"
              onChange={(e) => setImportText(e.target.value)}
              placeholder='或直接粘贴 JSON 配置内容，例如 {"app":"xpurify","settings":{...}}'
              className="w-full rounded-lg border border-slate-700/90 bg-[#0B0F14] p-2.5 font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={importing || !importText.trim()}
                data-testid="btn-import-json"
                onClick={() => void runImportJson(importText)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{importing ? '导入校验中...' : '校验并导入 JSON'}</span>
              </button>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* Cache & Danger Zone */}
      <SectionCard
        title="缓存清理与本地数据维护"
        subtitle="所有判定缓存、联网核查记录与作者信誉仅存储在本地浏览器 IndexedDB 中"
        icon={<Database className="h-4 w-4 text-amber-400" />}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">清理推文判定缓存</div>
              <div className="text-[11px] text-slate-400">
                调整过滤阈值或规则后，清理缓存可让已浏览推文按新规则重新评估
              </div>
            </div>
            <button
              type="button"
              disabled={clearingTarget !== null}
              data-testid="btn-clear-decisions-cache"
              onClick={() => void handleClearCache('decisions')}
              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {clearingTarget === 'decisions' ? '清理中...' : '清理判定缓存'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">清理联网核查缓存</div>
              <div className="text-[11px] text-slate-400">
                仅清除 Stage-2 Google Search Grounding 缓存，不影响队列与设置
              </div>
            </div>
            <button
              type="button"
              disabled={clearingTarget !== null}
              onClick={() => void handleClearCache('fact_checks')}
              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {clearingTarget === 'fact_checks' ? '清理中...' : '清理核查缓存'}
            </button>
          </div>

          {/* Danger Zone: Clear All Local Data with confirm guard */}
          <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-200">
                  <AlertTriangle className="h-4 w-4 text-rose-400" />
                  <span>清除全部本地数据并恢复默认配置</span>
                </div>
                <p className="text-[11px] leading-relaxed text-rose-200/75">
                  将清空所有判定缓存、待拉黑队列、累犯记录、操作审计日志与统计数据，并重置过滤规则（不可撤销）。
                </p>
              </div>

              {!confirmResetAll ? (
                <button
                  type="button"
                  data-testid="btn-clear-all-request"
                  onClick={() => setConfirmResetAll(true)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>清除全部数据</span>
                </button>
              ) : (
                <div className="flex items-center gap-2" role="group" aria-label="确认清除全部数据">
                  <button
                    type="button"
                    onClick={() => setConfirmResetAll(false)}
                    className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={clearingTarget !== null}
                    data-testid="btn-clear-all-confirm"
                    onClick={() => void handleClearCache('all')}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{clearingTarget === 'all' ? '清除中...' : '确认彻底清除'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
