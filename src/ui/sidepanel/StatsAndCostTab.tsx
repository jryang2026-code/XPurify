import { useMemo } from 'react';
import {
  BarChart3,
  Bot,
  Coins,
  Cpu,
  Image as ImageIcon,
  Layers,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { DailyUsageStats, TweetEvaluationResult } from '@shared/types';
import { SectionCard } from '@ui/shared/components';
import { formatTokens, formatUsd } from '@ui/shared/runtime';

interface StatsAndCostTabProps {
  todayStats: DailyUsageStats;
  recentStats: DailyUsageStats[];
  recentHidden: TweetEvaluationResult[];
}

export function StatsAndCostTab({
  todayStats,
  recentStats,
  recentHidden,
}: StatsAndCostTabProps) {
  const todayEvaluated =
    todayStats.stage1Calls + todayStats.cacheHits + todayStats.localMuteHits;
  const todaySavedCalls = todayStats.cacheHits + todayStats.localMuteHits;
  const savedRatio =
    todayEvaluated > 0 ? Math.round((todaySavedCalls / todayEvaluated) * 100) : 0;

  const aiBotsCaught = useMemo(
    () =>
      recentHidden.filter(
        (ev) =>
          ev.primaryDimensionId === 'ai_reply_bot' ||
          ev.scores.some((s) => s.id === 'ai_reply_bot' && s.triggered),
      ).length,
    [recentHidden],
  );

  const totalTokensToday = todayStats.textInputTokens + todayStats.imageInputTokens;
  const textSharePct =
    totalTokensToday > 0
      ? Math.round((todayStats.textInputTokens / totalTokensToday) * 100)
      : 100;
  const imageSharePct = totalTokensToday > 0 ? 100 - textSharePct : 0;

  const sevenDaySeries = useMemo(() => {
    const map = new Map<string, DailyUsageStats>();
    for (const row of recentStats) {
      map.set(row.date, row);
    }
    map.set(todayStats.date, todayStats);
    return Array.from(map.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-7);
  }, [recentStats, todayStats]);

  const sevenDayTotals = useMemo(() => {
    return sevenDaySeries.reduce(
      (acc, d) => {
        acc.evaluated += d.stage1Calls + d.cacheHits + d.localMuteHits;
        acc.hidden += d.hiddenTweets;
        acc.saved += d.cacheHits + d.localMuteHits;
        acc.stage1 += d.stage1Calls;
        acc.stage2 += d.stage2Calls;
        acc.blocks += d.nativeBlocksExecuted;
        acc.mutes += d.nativeMutesExecuted;
        acc.cost += d.estimatedCostUsd;
        return acc;
      },
      {
        evaluated: 0,
        hidden: 0,
        saved: 0,
        stage1: 0,
        stage2: 0,
        blocks: 0,
        mutes: 0,
        cost: 0,
      },
    );
  }, [sevenDaySeries]);

  const maxDailyHidden = Math.max(1, ...sevenDaySeries.map((d) => d.hiddenTweets));

  return (
    <div className="space-y-3" data-testid="tab-stats-cost">
      {/* Highlighted Cost-Saving Banner */}
      <div className="rounded-xl border border-emerald-500/35 bg-gradient-to-br from-emerald-950/50 to-[#11161D] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-200">
            <Zap className="h-4 w-4 text-emerald-400" />
            <span>已省 API 调用（今日零成本命中）</span>
          </div>
          <span className="xp-tabular rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
            省 {savedRatio}%
          </span>
        </div>

        <div className="mt-2 flex items-baseline justify-between gap-2">
          <div className="xp-tabular text-2xl font-bold tracking-tight text-emerald-300">
            {todaySavedCalls.toLocaleString('en-US')}
            <span className="ml-1 text-xs font-normal text-emerald-200/75">次调用</span>
          </div>
          <div className="xp-tabular text-right text-[11px] text-emerald-200/80">
            <div>缓存命中：{todayStats.cacheHits}</div>
            <div>本地屏蔽命中：{todayStats.localMuteHits}</div>
          </div>
        </div>
      </div>

      {/* Today 4-Metric Grid */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Layers className="h-3.5 w-3.5 text-[#1D9BF0]" />
            <span>今日评估总量</span>
          </div>
          <div className="xp-tabular mt-1 text-xl font-semibold text-slate-50">
            {todayEvaluated}
          </div>
          <div className="xp-tabular mt-0.5 text-[10px] text-slate-400">
            已净化 {todayStats.hiddenTweets} 条推文
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Coins className="h-3.5 w-3.5 text-emerald-400" />
            <span>今日预估费用</span>
          </div>
          <div className="xp-tabular mt-1 text-xl font-semibold text-emerald-300">
            {formatUsd(todayStats.estimatedCostUsd)}
          </div>
          <div className="xp-tabular mt-0.5 text-[10px] text-slate-400">
            7日累计 {formatUsd(sevenDayTotals.cost)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Bot className="h-3.5 w-3.5 text-purple-400" />
            <span>近期捕获 AI Bot</span>
          </div>
          <div className="xp-tabular mt-1 text-xl font-semibold text-purple-300">
            {aiBotsCaught}
          </div>
          <div className="xp-tabular mt-0.5 text-[10px] text-slate-400">
            今日入待拉黑队列 {todayStats.stagedAuthors}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#11161D] p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-rose-400" />
            <span>今日原生执行</span>
          </div>
          <div className="xp-tabular mt-1 text-xl font-semibold text-slate-50">
            {todayStats.nativeBlocksExecuted + todayStats.nativeMutesExecuted}
          </div>
          <div className="xp-tabular mt-0.5 text-[10px] text-slate-400">
            拉黑 {todayStats.nativeBlocksExecuted} · 静音 {todayStats.nativeMutesExecuted}
          </div>
        </div>
      </div>

      {/* Token & API Call Breakdown */}
      <SectionCard
        title="Token 与模型调用明细（今日）"
        icon={<Cpu className="h-4 w-4 text-[#1D9BF0]" />}
      >
        <div className="space-y-3 text-xs">
          {/* Text vs Image split bar */}
          <div className="space-y-1.5">
            <div className="xp-tabular flex items-center justify-between text-[11px]">
              <span className="text-slate-300">
                文本输入：{formatTokens(todayStats.textInputTokens)} tok
              </span>
              <span className="inline-flex items-center gap-1 text-slate-300">
                <ImageIcon className="h-3 w-3 text-emerald-400" />
                图片输入：{formatTokens(todayStats.imageInputTokens)} tok
              </span>
            </div>
            <div
              role="img"
              aria-label={`文本输入占 ${textSharePct}%，图片输入占 ${imageSharePct}%`}
              className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800"
            >
              <div
                className="h-full bg-[#1D9BF0]"
                style={{ width: `${textSharePct}%` }}
                title={`文本 ${textSharePct}%`}
              />
              <div
                className="h-full bg-emerald-400"
                style={{ width: `${imageSharePct}%` }}
                title={`图片 ${imageSharePct}%`}
              />
            </div>
          </div>

          {/* Stage-1 & Stage-2 */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div className="rounded-lg border border-slate-800/80 bg-[#0B0F14]/80 px-2.5 py-2">
              <div className="text-[10px] text-slate-400">Stage-1 判定 (Decisions)</div>
              <div className="xp-tabular mt-0.5 text-sm font-semibold text-slate-100">
                {todayStats.stage1Calls} 次
              </div>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[#0B0F14]/80 px-2.5 py-2">
              <div className="flex items-center gap-1 text-[10px] text-slate-400">
                <Sparkles className="h-3 w-3 text-sky-400" />
                <span>Stage-2 联网核查</span>
              </div>
              <div className="xp-tabular mt-0.5 text-sm font-semibold text-slate-100">
                {todayStats.stage2Calls} 次
              </div>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* 7-Day Trend */}
      <SectionCard
        title="近 7 天净化与费用汇总"
        icon={<BarChart3 className="h-4 w-4 text-sky-400" />}
        rightSlot={
          <span className="xp-tabular text-[11px] font-medium text-emerald-300">
            总计 {formatUsd(sevenDayTotals.cost)}
          </span>
        }
      >
        {/* Mini Bar Chart */}
        <div
          role="img"
          className="flex h-24 items-end gap-1.5 pt-2"
          aria-label="近7天净化数量趋势"
        >
          {sevenDaySeries.map((day) => {
            const pct = Math.max(6, Math.round((day.hiddenTweets / maxDailyHidden) * 100));
            const shortDate = day.date.slice(5);
            const isToday = day.date === todayStats.date;
            return (
              <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
                <span className="xp-tabular text-[10px] text-slate-400">{day.hiddenTweets}</span>
                <div className="flex h-14 w-full items-end rounded-t bg-slate-800/45 p-0.5">
                  <div
                    className={`w-full rounded-t transition-all ${
                      isToday ? 'bg-[#1D9BF0]' : 'bg-sky-500/45'
                    }`}
                    style={{ height: `${pct}%` }}
                  />
                </div>
                <span
                  className={`xp-tabular text-[10px] ${
                    isToday ? 'font-semibold text-sky-300' : 'text-slate-500'
                  }`}
                >
                  {shortDate}
                </span>
              </div>
            );
          })}
        </div>

        {/* 7-Day Summary Footer */}
        <div className="xp-tabular mt-3 grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-2.5 text-center text-[11px]">
          <div>
            <div className="text-[10px] text-slate-500">7日总评估</div>
            <div className="font-semibold text-slate-200">{sevenDayTotals.evaluated}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500">7日已净化</div>
            <div className="font-semibold text-sky-300">{sevenDayTotals.hidden}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500">7日已省调用</div>
            <div className="font-semibold text-emerald-300">{sevenDayTotals.saved}</div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
