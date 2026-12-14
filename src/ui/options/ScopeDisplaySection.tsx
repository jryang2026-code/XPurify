import { useState, type FormEvent } from 'react';
import {
  Compass,
  Eye,
  Plus,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { DISPLAY_MODE_LABELS_ZH } from '@shared/constants';
import { normalizeHandle } from '@shared/storage';
import type {
  DeepPartial,
  ExtensionSettings,
  HiddenDisplayMode,
} from '@shared/types';
import { SectionCard, ToggleSwitch } from '@ui/shared/components';

interface ScopeDisplaySectionProps {
  settings: ExtensionSettings;
  onPatch: (patch: DeepPartial<ExtensionSettings>, toastText?: string) => Promise<boolean>;
}

const DISPLAY_MODES: readonly HiddenDisplayMode[] = ['slim_pill', 'blur_tag', 'full_hide'];

function HandleListEditor({
  title,
  subtitle,
  handles,
  placeholder,
  badgeCls,
  quickAdds,
  onAdd,
  onRemove,
}: {
  title: string;
  subtitle: string;
  handles: string[];
  placeholder: string;
  badgeCls: string;
  quickAdds?: readonly string[];
  onAdd: (handle: string) => void;
  onRemove: (handle: string) => void;
}) {
  const [draft, setDraft] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeHandle(draft);
    if (!norm) return;
    onAdd(norm);
    setDraft('');
  };

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0B0F14]/75 p-3 space-y-2.5">
      <div>
        <div className="text-xs font-semibold text-slate-100">{title}</div>
        <div className="text-[11px] text-slate-400">{subtitle}</div>
      </div>

      <form onSubmit={handleSubmit} className="flex gap-1.5">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-[#11161D] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-[#1D9BF0] focus:outline-none"
        />
        <button
          type="submit"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>添加</span>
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
                onClick={() => onAdd(h.toLowerCase())}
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
                aria-label={`移除 @${h}`}
                onClick={() => onRemove(h)}
                className="cursor-pointer rounded-full p-0.5 hover:bg-white/10"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-slate-500">暂无条目</p>
      )}
    </div>
  );
}

export function ScopeDisplaySection({ settings, onPatch }: ScopeDisplaySectionProps) {
  const { scope, displayMode, whitelistHandles, localMuteHandles, unprotectedFollowingHandles } =
    settings.filter;

  const updateList = (
    key: 'whitelistHandles' | 'localMuteHandles' | 'unprotectedFollowingHandles',
    next: string[],
    toastText: string,
  ) => {
    void onPatch({ filter: { [key]: next } }, toastText);
  };

  return (
    <div className="space-y-4" data-testid="options-section-scope">
      {/* Scan Scope Toggles */}
      <SectionCard
        title="净化扫描范围"
        subtitle="选择需要在 X 哪些信息流视图中启用实时识别与净化"
        icon={<Compass className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {[
            {
              key: 'scanForYou' as const,
              title: 'For You 首页推荐',
              desc: '过滤首页算法推荐中的夸张标题党、反智吹牛与旧闻翻炒',
            },
            {
              key: 'scanReplies' as const,
              title: '推文回复区',
              desc: '重点清理评论区无脑附和的 AI 自动回复 Bot 与蹭流引流号',
            },
            {
              key: 'scanFollowing' as const,
              title: 'Following 关注时间线',
              desc: '默认关闭；开启后将配合下方“保护已关注账号”与例外名单工作',
            },
            {
              key: 'scanSearch' as const,
              title: 'Search 搜索结果',
              desc: '净化热门关键词搜索结果页中的垃圾推广与水贴',
            },
          ].map((item) => (
            <div
              key={item.key}
              className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0F14]/75 p-3"
            >
              <div>
                <div className="text-xs font-semibold text-slate-100">{item.title}</div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                  {item.desc}
                </div>
              </div>
              <ToggleSwitch
                size="sm"
                checked={scope[item.key]}
                label={item.title}
                onChange={(next) =>
                  void onPatch(
                    { filter: { scope: { [item.key]: next } } },
                    `${item.title}已${next ? '开启' : '关闭'}`,
                  )
                }
              />
            </div>
          ))}
        </div>

        {/* Zero-cost Local Promoted Ad Collapse Card */}
        <div
          data-testid="card-hide-promoted-ads"
          className="mt-2.5 flex items-start justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3"
        >
          <div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-100">
              <span>自动本地折叠 X 推广广告（$0 成本）</span>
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
            label="自动本地折叠 X 推广广告"
            testId="toggle-hide-promoted-ads"
            onChange={(next) =>
              void onPatch(
                { filter: { scope: { hidePromotedAds: next } } },
                next ? '已开启本地自动折叠 X 推广广告（$0 成本）' : '已关闭推广广告自动折叠',
              )
            }
          />
        </div>
      </SectionCard>

      {/* Hidden Display Mode */}
      <SectionCard
        title="隐藏推文展示模式"
        subtitle="零 DOM 删除设计，保持 X 虚拟滚动定位丝滑不跳动"
        icon={<Eye className="h-4 w-4 text-sky-400" />}
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {DISPLAY_MODES.map((mode) => {
            const info = DISPLAY_MODE_LABELS_ZH[mode];
            const selected = displayMode === mode;
            const titleMap: Record<HiddenDisplayMode, string> = {
              slim_pill: '~32px 极简折叠条（推荐）',
              blur_tag: '模糊 + 风险标签',
              full_hide: '完全无痕隐藏',
            };
            return (
              <button
                key={mode}
                type="button"
                onClick={() =>
                  void onPatch({ filter: { displayMode: mode } }, `显示模式已切换为：${titleMap[mode]}`)
                }
                className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                  selected
                    ? 'border-[#1D9BF0]/60 bg-[#1D9BF0]/10 ring-1 ring-[#1D9BF0]/30'
                    : 'border-slate-800 bg-[#0B0F14]/75 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-semibold text-slate-100">{titleMap[mode]}</div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{info.desc}</p>
              </button>
            );
          })}
        </div>
      </SectionCard>

      {/* Social Relation Protection */}
      <SectionCard
        title="社交关系自动保护"
        subtitle="减少误杀并节省熟人与原帖作者的 API 调用开销"
        icon={<ShieldCheck className="h-4 w-4 text-emerald-400" />}
      >
        <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-[#0B0F14]/75">
          {[
            {
              key: 'protectFollowing' as const,
              title: '自动白名单保护已关注账号',
              desc: '仅按原帖作者生效；已关注好友的转推（RT）将按原帖作者独立判定。你也可在 X 推文悬停栏对单个已关注账号一键点「开启净化」',
            },
            {
              key: 'protectFollowers' as const,
              title: '保护关注我的账号',
              desc: '避免误折好友与互关读者的互动回复',
            },
            {
              key: 'protectThreadOp' as const,
              title: '保护原帖作者（Thread OP）',
              desc: '推文详情页中，楼主本人的补充回复永不误判为 AI Bot',
            },
          ].map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium text-slate-100">{item.title}</div>
                <div className="text-[11px] text-slate-400">{item.desc}</div>
              </div>
              <ToggleSwitch
                size="sm"
                tone="emerald"
                checked={scope[item.key]}
                label={item.title}
                onChange={(next) =>
                  void onPatch({ filter: { scope: { [item.key]: next } } })
                }
              />
            </div>
          ))}
        </div>
      </SectionCard>

      {/* Quick Handle Lists */}
      <SectionCard
        title="快速名单管理"
        subtitle="支持批量维护白名单、本地零成本屏蔽名单与已关注例外账号"
        icon={<Users className="h-4 w-4 text-amber-400" />}
      >
        <div className="space-y-3">
          <HandleListEditor
            title="白名单账号（Whitelist）"
            subtitle="永不折叠、不计费"
            handles={whitelistHandles}
            placeholder="输入 @handle 加入白名单"
            badgeCls="border-emerald-500/35 bg-emerald-950/50 text-emerald-200"
            onAdd={(h) => {
              if (!whitelistHandles.includes(h)) {
                updateList('whitelistHandles', [...whitelistHandles, h], `已将 @${h} 加入白名单`);
              }
            }}
            onRemove={(h) =>
              updateList(
                'whitelistHandles',
                whitelistHandles.filter((x) => x !== h),
                `已将 @${h} 移出白名单`,
              )
            }
          />

          <HandleListEditor
            title="本地屏蔽账号（Local Mute）"
            subtitle="0 风控、0 API 调用，直接在本地即时折叠"
            handles={localMuteHandles}
            placeholder="输入 @handle 加入本地屏蔽"
            badgeCls="border-sky-500/35 bg-sky-950/50 text-sky-200"
            onAdd={(h) => {
              if (!localMuteHandles.includes(h)) {
                updateList('localMuteHandles', [...localMuteHandles, h], `已本地屏蔽 @${h}`);
              }
            }}
            onRemove={(h) =>
              updateList(
                'localMuteHandles',
                localMuteHandles.filter((x) => x !== h),
                `已取消本地屏蔽 @${h}`,
              )
            }
          />

          <HandleListEditor
            title="已关注但允许过滤（Following Overrides）"
            subtitle="对这些已关注账号取消自动保护，照常参与 AI 净化"
            handles={unprotectedFollowingHandles}
            placeholder="输入 @handle 加入已关注例外"
            badgeCls="border-amber-500/35 bg-amber-950/40 text-amber-200"
            onAdd={(h) => {
              if (!unprotectedFollowingHandles.includes(h)) {
                updateList(
                  'unprotectedFollowingHandles',
                  [...unprotectedFollowingHandles, h],
                  `已将 @${h} 加入已关注例外`,
                );
              }
            }}
            onRemove={(h) =>
              updateList(
                'unprotectedFollowingHandles',
                unprotectedFollowingHandles.filter((x) => x !== h),
                `已移除例外 @${h}`,
              )
            }
          />
        </div>
      </SectionCard>
    </div>
  );
}
