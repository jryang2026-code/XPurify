import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeSettingsPatch } from '@shared/storage';
import type { BatchExecutionState, FactCheckResult } from '@shared/types';
import { SidePanelApp } from '@ui/sidepanel/SidePanelApp';
import {
  clickEl,
  createMockSnapshot,
  installChromeMock,
  renderUi,
  setInputValue,
  type RenderedHarness,
} from './testUtils';

let harness: RenderedHarness | null = null;

afterEach(async () => {
  if (harness) {
    await harness.unmount();
    harness = null;
  }
  vi.unstubAllGlobals();
});

describe('SidePanelApp', () => {
  it('renders Staging Queue, supports single/batch actions, and reacts to batch & circuit breaker broadcasts', async () => {
    let snapshot = createMockSnapshot();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'EXECUTE_SINGLE_NATIVE_ACTION') {
        return { ok: true, method: 'dom_visible' };
      }
      if (msg.type === 'START_BATCH_EXECUTION') {
        const nextBatch: BatchExecutionState = {
          ...snapshot.batchState,
          running: true,
          paused: false,
          actionType: msg.actionType,
          pendingHandles: msg.handles ?? ['aibot_reply99'],
          totalCount: (msg.handles ?? ['aibot_reply99']).length,
          completedCount: 0,
          failedCount: 0,
          currentHandle: (msg.handles ?? ['aibot_reply99'])[0],
          nextScheduledAt: Date.now() + 12_000,
        };
        snapshot = { ...snapshot, batchState: nextBatch };
        return { ok: true, state: nextBatch };
      }
      if (msg.type === 'PAUSE_BATCH_EXECUTION') {
        const nextBatch = { ...snapshot.batchState, paused: true };
        snapshot = { ...snapshot, batchState: nextBatch };
        return { ok: true, state: nextBatch };
      }
      if (msg.type === 'CANCEL_BATCH_EXECUTION') {
        const nextBatch = {
          ...snapshot.batchState,
          running: false,
          paused: false,
          pendingHandles: [],
        };
        snapshot = { ...snapshot, batchState: nextBatch };
        return { ok: true, state: nextBatch };
      }
      if (msg.type === 'RESET_CIRCUIT_BREAKER') {
        snapshot = { ...snapshot, circuitBreaker: { tripped: false } };
        return { ok: true, circuitBreaker: snapshot.circuitBreaker };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<SidePanelApp />);
    const { container } = harness;

    // Quota & Safety bar
    const quotaText = container.querySelector('[data-testid="quota-safety-bar"]')?.textContent ?? '';
    expect(quotaText).toContain('今日拉黑 3/25');
    expect(quotaText).toContain('15分钟 1/5');
    expect(quotaText).toContain('随机间隔 8–20s');

    // Queue items displayed with repeat offender badge
    const firstCard = container.querySelector('[data-testid="queue-item-aibot_reply99"]');
    expect(firstCard?.textContent).toContain('@AiBot_Reply99');
    expect(firstCard?.textContent).toContain('累犯 4 次');
    expect(firstCard?.textContent).toContain('94%');

    // Single-item block action
    const singleBlockBtn = Array.from(firstCard?.querySelectorAll('button') ?? []).find(
      (btn) => btn.textContent?.trim() === '拉黑',
    );
    await clickEl(singleBlockBtn ?? null);
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'EXECUTE_SINGLE_NATIVE_ACTION' &&
          m.handle === 'AiBot_Reply99' &&
          m.actionType === 'block',
      ),
    ).toBe(true);

    // With zero rows selected, all 3 bulk buttons are disabled and cannot start batch execution
    expect(
      (container.querySelector('[data-testid="btn-batch-block"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (container.querySelector('[data-testid="btn-batch-mute"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (container.querySelector('[data-testid="btn-batch-local-mute"]') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await clickEl(container.querySelector('[data-testid="btn-batch-block"]'));
    expect(ctrl.sentMessages.some((m) => m.type === 'START_BATCH_EXECUTION')).toBe(false);

    // Multi-select a single item -> bulk button labels show live count, local mute runs on single click
    const selectCheckboxBtn = firstCard?.querySelector(
      'button[aria-label="选择 @AiBot_Reply99"]',
    );
    await clickEl(selectCheckboxBtn ?? null);
    expect(container.querySelector('[data-testid="btn-batch-block"]')?.textContent).toContain(
      '批量拉黑 (1)',
    );
    expect(container.querySelector('[data-testid="btn-batch-mute"]')?.textContent).toContain(
      '批量静音 (1)',
    );
    expect(container.querySelector('[data-testid="btn-batch-local-mute"]')?.textContent).toContain(
      '本地屏蔽 (1)',
    );
    await clickEl(container.querySelector('[data-testid="btn-batch-local-mute"]'));
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'START_BATCH_EXECUTION' &&
          m.actionType === 'local_mute' &&
          Array.isArray(m.handles) &&
          m.handles.length === 1 &&
          m.handles[0] === 'aibot_reply99',
      ),
    ).toBe(true);

    // Batch progress card appears
    const progressCard = container.querySelector('[data-testid="batch-progress-card"]');
    expect(progressCard).not.toBeNull();
    expect(progressCard?.textContent).toContain('批量队列执行中');
    expect(progressCard?.textContent).toContain('@aibot_reply99');

    // Pause and then Cancel batch
    const pauseBtn = Array.from(progressCard?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === '暂停',
    );
    await clickEl(pauseBtn ?? null);
    expect(ctrl.sentMessages.some((m) => m.type === 'PAUSE_BATCH_EXECUTION')).toBe(true);
    expect(container.querySelector('[data-testid="batch-progress-card"]')?.textContent).toContain(
      '批量队列已暂停',
    );

    const stopBtn = Array.from(
      container.querySelector('[data-testid="batch-progress-card"]')?.querySelectorAll('button') ??
        [],
    ).find((b) => b.textContent?.trim() === '停止');
    await clickEl(stopBtn ?? null);
    expect(ctrl.sentMessages.some((m) => m.type === 'CANCEL_BATCH_EXECUTION')).toBe(true);

    // Re-select a row, then trigger circuit breaker via broadcast -> disables native batch block but keeps local_mute enabled
    await clickEl(selectCheckboxBtn ?? null);
    await ctrl.emitBroadcast({
      type: 'XP_BROADCAST_CIRCUIT_BREAKER',
      state: {
        tripped: true,
        httpStatus: 429,
        reason: '检测到 X HTTP 429 限流',
        resumeAt: Date.now() + 7_200_000,
      },
    });

    const breakerBanner = container.querySelector('[data-testid="circuit-breaker-banner"]');
    expect(breakerBanner).not.toBeNull();
    expect(breakerBanner?.textContent).toContain('检测到 X HTTP 429 限流');
    expect(
      (container.querySelector('[data-testid="btn-batch-block"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (container.querySelector('[data-testid="btn-batch-local-mute"]') as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // Manual reset circuit breaker
    const resetBtn = Array.from(breakerBanner?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('手动解除熔断'),
    );
    await clickEl(resetBtn ?? null);
    expect(ctrl.sentMessages.some((m) => m.type === 'RESET_CIRCUIT_BREAKER')).toBe(true);
    expect(container.querySelector('[data-testid="circuit-breaker-banner"]')).toBeNull();
  });

  it('switches across all 4 tabs, runs inline Fact-Check & Locate Tweet, and renders lists/audit/stats', async () => {
    let snapshot = createMockSnapshot();
    let factCheckCallCount = 0;
    const mockFactCheckError: FactCheckResult = {
      tweetId: '1880000002',
      verdict: 'unverifiable',
      verdictLabelZh: '暂无法证实',
      summaryZh: 'Free Tier 暂不支持 Google Search Grounding，请切换至 Paid Tier Key。',
      citations: [],
      modelUsed: 'gemini-helium',
      checkedAt: Date.now(),
      errorMessage: 'HTTP 403: Search grounding requires billing',
    };
    const mockFactCheck: FactCheckResult = {
      tweetId: '1880000002',
      verdict: 'exaggerated_false',
      verdictLabelZh: '夸大 / 失实',
      summaryZh: '3行 bash 无法替代关系型数据库的 ACID 事务与索引引擎，属于夸张引流。',
      timelineNoteZh: '该脚本原型早在 2021 年博客中出现过。',
      citations: [
        {
          title: 'PostgreSQL ACID Architecture Docs',
          url: 'https://www.postgresql.org/docs/current/',
        },
      ],
      searchEntryPointHtml:
        '<div><a href="https://www.google.com/search?q=PostgreSQL+ACID">PostgreSQL ACID</a><a href="javascript:alert(1)">XSS</a></div>',
      modelUsed: 'gemini-helium',
      checkedAt: Date.now(),
      estimatedCostUsd: 0.0012,
    };

    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'REQUEST_FACT_CHECK') {
        factCheckCallCount += 1;
        // First call returns error state; forceRefresh retry returns valid grounded result
        return { ok: true, result: factCheckCallCount === 1 ? mockFactCheckError : mockFactCheck };
      }
      if (msg.type === 'TRUST_AUTHOR') {
        const nextSettings = mergeSettingsPatch(snapshot.settings, {
          filter: {
            whitelistHandles: [...snapshot.settings.filter.whitelistHandles, msg.handle.toLowerCase()],
          },
        });
        snapshot = { ...snapshot, settings: nextSettings };
        return { ok: true, settings: nextSettings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<SidePanelApp />);
    const { container } = harness;

    // 1. Switch to 净化日志 tab
    await clickEl(container.querySelector('[data-testid="sidepanel-tab-log"]'));
    expect(container.querySelector('[data-testid="tab-hidden-log"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="log-mode-hidden"]')?.textContent).toContain(
      '仅已净化 (2)',
    );
    expect(container.querySelector('[data-testid="log-mode-all"]')?.textContent).toContain(
      '全部扫描记录 (4)',
    );
    expect(container.querySelector('[data-testid="hidden-tweet-1880000001"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="hidden-tweet-1880000002"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="hidden-tweet-1880000003"]')).toBeNull();

    // Switch to 全部扫描记录 -> displays kept Builder-protected tweet, probabilities, and error diagnostic
    await clickEl(container.querySelector('[data-testid="log-mode-all"]'));
    const builderCard = container.querySelector('[data-testid="hidden-tweet-1880000003"]');
    expect(builderCard).not.toBeNull();
    expect(builderCard?.textContent).toContain('✦ Builder 保护');
    expect(builderCard?.textContent).toContain('92%');
    expect(builderCard?.textContent).toContain('31%');

    const errorCard = container.querySelector('[data-testid="hidden-tweet-1880000004"]');
    expect(errorCard).not.toBeNull();
    expect(errorCard?.textContent).toContain('判定异常：HTTP 429: Gemini quota exceeded');

    // Switch back to 仅已净化 before testing dimension chips & fact-check
    await clickEl(container.querySelector('[data-testid="log-mode-hidden"]'));
    expect(container.querySelector('[data-testid="hidden-tweet-1880000003"]')).toBeNull();

    // Filter chip: 反智吹牛
    const hypeChip = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '反智吹牛',
    );
    await clickEl(hypeChip ?? null);
    expect(container.querySelector('[data-testid="hidden-tweet-1880000001"]')).toBeNull();
    expect(container.querySelector('[data-testid="hidden-tweet-1880000002"]')).not.toBeNull();

    // Locate tweet sends SCROLL_TO_TWEET to active X tab
    const hypeCard = container.querySelector('[data-testid="hidden-tweet-1880000002"]');
    const locateBtn = Array.from(hypeCard?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('定位推文'),
    );
    await clickEl(locateBtn ?? null);
    expect(ctrl.tabsSendMessageSpy).toHaveBeenCalledWith(
      42,
      { type: 'SCROLL_TO_TWEET', tweetId: '1880000002' },
    );

    // Inline Fact-Check: sends full tweetText + expandedUrls + createdAt
    const fcBtn = Array.from(hypeCard?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('联网核查'),
    );
    await clickEl(fcBtn ?? null);
    const firstFcMsg = ctrl.sentMessages.find((m) => m.type === 'REQUEST_FACT_CHECK');
    expect(firstFcMsg?.type).toBe('REQUEST_FACT_CHECK');
    if (firstFcMsg?.type === 'REQUEST_FACT_CHECK') {
      expect(firstFcMsg.tweet.text).toContain('https://example.com/fake-bench');
      expect(firstFcMsg.tweet.expandedUrls).toEqual(['https://example.com/fake-bench']);
      expect(firstFcMsg.tweet.createdAt).toBe('2026-12-14T10:00:00Z');
      expect(firstFcMsg.forceRefresh).toBe(false);
    }

    // First response had errorMessage -> renders inline error state (NOT green success)
    const errBox = container.querySelector('[data-testid="fact-check-result-1880000002"]');
    expect(errBox?.getAttribute('data-status')).toBe('error');
    expect(errBox?.textContent).toContain('联网核查失败');
    expect(container.querySelector('[data-testid="toast-banner"]')?.textContent).toContain(
      'Free Tier 暂不支持',
    );

    // Click 重新核查 -> sends forceRefresh: true and renders verdict, citations & safe grounding chips
    await clickEl(container.querySelector('[data-testid="btn-retry-fact-check-1880000002"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'REQUEST_FACT_CHECK' && m.forceRefresh === true,
      ),
    ).toBe(true);
    const fcBox = container.querySelector('[data-testid="fact-check-result-1880000002"]');
    expect(fcBox?.getAttribute('data-status')).toBe('loaded');
    expect(fcBox?.textContent).toContain('夸大 / 失实');
    expect(fcBox?.textContent).toContain('PostgreSQL ACID Architecture Docs');

    // Grounding chips include valid https chip and strip javascript: XSS link
    const chipsBox = container.querySelector('[data-testid="grounding-chips-1880000002"]');
    expect(chipsBox?.textContent).toContain('PostgreSQL ACID');
    expect(chipsBox?.textContent).not.toContain('XSS');

    // 2. Switch to 作者与名单 tab
    await clickEl(container.querySelector('[data-testid="sidepanel-tab-authors"]'));
    expect(container.querySelector('[data-testid="tab-authors-lists"]')).not.toBeNull();
    expect(container.textContent).toContain('@AiBot_Reply99');
    expect(container.textContent).toContain('已自动本地屏蔽');

    // Sub-view: 白名单 & 屏蔽 -> manual whitelist add @alice_dev
    const listsSubBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('白名单 & 屏蔽'),
    );
    await clickEl(listsSubBtn ?? null);
    const whitelistInput = container.querySelector(
      '[data-testid="input-whitelist-handle"]',
    ) as HTMLInputElement;
    await setInputValue(whitelistInput, '@alice_dev');
    await clickEl(container.querySelector('[data-testid="btn-add-whitelist"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'TRUST_AUTHOR' && m.handle === 'alice_dev'),
    ).toBe(true);

    // Sub-view: 操作审计日志
    const auditSubBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('操作审计日志'),
    );
    await clickEl(auditSubBtn ?? null);
    expect(container.textContent).toContain('页面菜单');
    expect(container.textContent).toContain('@spammer_one');

    // 3. Switch to 统计与费用 tab
    await clickEl(container.querySelector('[data-testid="sidepanel-tab-stats"]'));
    const statsTab = container.querySelector('[data-testid="tab-stats-cost"]');
    expect(statsTab).not.toBeNull();
    expect(statsTab?.textContent).toContain('已省 API 调用');
    expect(statsTab?.textContent).toContain('80'); // 65 cache + 15 localMute
    expect(statsTab?.textContent).toContain('$0.0054');
  });

  it('renders promoted_ad entries with $0 slate badge and omits fact-check/trust/stage buttons', async () => {
    const promotedEval = {
      tweetId: '1889999999',
      authorHandle: 'PromoBrandX',
      authorHandleLower: 'promobrandx',
      authorDisplayName: 'Promo Brand',
      tweetSnippet: 'Try our enterprise cloud ad campaign today!',
      context: 'for_you' as const,
      action: 'collapse' as const,
      source: 'promoted_ad' as const,
      primaryReason: '推广广告',
      scores: [],
      evaluatedAt: Date.now() - 10_000,
    };
    const snapshot = createMockSnapshot({
      recentHidden: [promotedEval],
      recentEvaluations: [promotedEval],
    });

    installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<SidePanelApp />);
    const { container } = harness;

    await clickEl(container.querySelector('[data-testid="sidepanel-tab-log"]'));
    const adCard = container.querySelector('[data-testid="hidden-tweet-1889999999"]');
    expect(adCard).not.toBeNull();
    expect(adCard?.querySelector('[data-testid="promoted-badge-1889999999"]')?.textContent).toBe(
      '推广广告 · $0',
    );
    const buttonLabels = Array.from(adCard?.querySelectorAll('button') ?? []).map((b) =>
      b.textContent?.trim(),
    );
    expect(buttonLabels).toContain('定位推文');
    expect(buttonLabels).not.toContain('入拉黑队列');
    expect(buttonLabels).not.toContain('联网核查');
    expect(buttonLabels).not.toContain('信任作者');
  });

  it('shows fixed error toast for failed whitelist and local-mute removals and keeps error toasts visible for 6000ms', async () => {
    const snapshot = createMockSnapshot({
      settings: {
        ...createMockSnapshot().settings,
        filter: {
          ...createMockSnapshot().settings.filter,
          whitelistHandles: ['alice_dev'],
          localMuteHandles: ['spam_bot'],
        },
      },
    });

    installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'UNTRUST_AUTHOR') {
        return { ok: false, error: '移除白名单存储失败' };
      }
      if (msg.type === 'LOCAL_UNMUTE_AUTHOR') {
        return { ok: false, error: '取消本地屏蔽存储失败' };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<SidePanelApp />);
    const { container } = harness;

    await clickEl(container.querySelector('[data-testid="sidepanel-tab-authors"]'));
    const listsSubBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('白名单 & 屏蔽'),
    );
    await clickEl(listsSubBtn ?? null);

    vi.useFakeTimers();
    try {
      // Failed whitelist removal triggers error toast inside fixed viewport overlay
      const untrustBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="移出白名单 @alice_dev"]',
      );
      await act(async () => {
        untrustBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const overlay = container.querySelector('[data-testid="toast-overlay"]');
      const banner = container.querySelector('[data-testid="toast-banner"]');
      expect(overlay?.className).toContain('fixed');
      expect(overlay?.className).toContain('pointer-events-none');
      expect(banner?.className).toContain('pointer-events-auto');
      expect(banner?.getAttribute('role')).toBe('alert');
      expect(banner?.getAttribute('data-tone')).toBe('error');
      expect(banner?.textContent).toContain('移除白名单存储失败');

      // Still visible after 4000ms (longer than 3600ms info/success timeout), dismissed after 6000ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(container.querySelector('[data-testid="toast-banner"]')).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(container.querySelector('[data-testid="toast-banner"]')).toBeNull();

      // Failed local-mute removal triggers error toast
      const unmuteBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="取消本地屏蔽 @spam_bot"]',
      );
      await act(async () => {
        unmuteBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="toast-banner"]')?.textContent).toContain(
        '取消本地屏蔽存储失败',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires inline confirmation for native bulk block/mute with remaining quota and renders uncapped daily AI bot count & unified queue badge', async () => {
    const base = createMockSnapshot();
    const first = base.stagingQueue[0]!;
    const second = base.stagingQueue[1]!;
    const snapshot = createMockSnapshot({
      todayStats: {
        ...base.todayStats,
        hiddenTweets: 92,
        aiBotsCaught: 75,
      },
      recentHidden: [],
      stagingQueue: [
        { ...first, status: 'pending' },
        { ...second, status: 'failed' },
        { ...first, handleLower: 'inprog_bot', handle: 'InProg_Bot', status: 'in_progress' },
        { ...first, handleLower: 'blocked_bot', handle: 'Blocked_Bot', status: 'blocked' },
      ],
    });

    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'START_BATCH_EXECUTION') {
        return {
          ok: true,
          state: {
            ...snapshot.batchState,
            running: true,
            paused: false,
            actionType: msg.actionType,
            pendingHandles: msg.handles ?? [],
            totalCount: (msg.handles ?? []).length,
            completedCount: 0,
            failedCount: 0,
          },
        };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<SidePanelApp />);
    const { container } = harness;

    // Queue tab badge counts pending + failed = 2 (excludes in_progress & blocked)
    expect(container.querySelector('[data-testid="sidepanel-tab-queue"]')?.textContent).toContain(
      '2',
    );

    // Select both actionable rows
    const selectFirst = container.querySelector('button[aria-label="选择 @AiBot_Reply99"]');
    const selectSecond = container.querySelector('button[aria-label="选择 @Hype_Guru"]');
    await clickEl(selectFirst);
    await clickEl(selectSecond);

    // Clicking batch block opens inline confirmation bar instead of starting immediately
    await clickEl(container.querySelector('[data-testid="btn-batch-block"]'));
    expect(ctrl.sentMessages.some((m) => m.type === 'START_BATCH_EXECUTION')).toBe(false);

    const confirmBar = container.querySelector('[data-testid="batch-confirm-bar"]');
    expect(confirmBar).not.toBeNull();
    expect(confirmBar?.textContent).toContain('2');
    expect(confirmBar?.textContent).toContain('X 原生拉黑');
    // Remaining quota: daily 25 - 3 = 22/25, 15m 5 - 1 = 4/5
    expect(confirmBar?.textContent).toContain('22/25');
    expect(confirmBar?.textContent).toContain('4/5');

    // Cancel dismisses inline bar without starting batch
    await clickEl(container.querySelector('[data-testid="btn-cancel-batch-confirm"]'));
    expect(container.querySelector('[data-testid="batch-confirm-bar"]')).toBeNull();
    expect(ctrl.sentMessages.some((m) => m.type === 'START_BATCH_EXECUTION')).toBe(false);

    // Open mute confirmation and confirm
    await clickEl(container.querySelector('[data-testid="btn-batch-mute"]'));
    expect(container.querySelector('[data-testid="batch-confirm-bar"]')?.textContent).toContain(
      'X 原生静音',
    );
    await clickEl(container.querySelector('[data-testid="btn-confirm-batch"]'));
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'START_BATCH_EXECUTION' &&
          m.actionType === 'mute' &&
          Array.isArray(m.handles) &&
          m.handles.length === 2 &&
          m.handles.includes('aibot_reply99') &&
          m.handles.includes('hype_guru'),
      ),
    ).toBe(true);

    // Switch to Stats tab -> displays uncapped aiBotsCaught (75) even though recentHidden is empty
    await clickEl(container.querySelector('[data-testid="sidepanel-tab-stats"]'));
    expect(container.querySelector('[data-testid="metric-today-ai-bots"]')?.textContent).toBe('75');
  });
});
