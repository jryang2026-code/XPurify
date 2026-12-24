import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TweetEvaluationResult } from '@shared/types';
import {
  HiddenFeedLogTab,
  matchesFilter,
  matchesSearchQuery,
} from '@ui/sidepanel/HiddenFeedLogTab';
import { clickEl, flushPromises, renderUi, setInputValue, type RenderedHarness } from './testUtils';

let harness: RenderedHarness | null = null;

afterEach(async () => {
  if (harness) {
    await harness.unmount();
    harness = null;
  }
  vi.unstubAllGlobals();
});

function createSampleEvaluations(): {
  hiddenTweets: TweetEvaluationResult[];
  allEvaluations: TweetEvaluationResult[];
} {
  const now = Date.now();
  const botTweet: TweetEvaluationResult = {
    tweetId: 't_bot',
    authorHandle: 'AiBot_Reply99',
    authorHandleLower: 'aibot_reply99',
    authorDisplayName: 'AI Growth Bot',
    tweetSnippet: 'Not just a tool, it is a paradigm shift! Check my bio!',
    context: 'replies',
    action: 'stage_block',
    source: 'gemini_decision',
    primaryReason: 'AI 自动回复 Bot',
    primaryDimensionId: 'ai_reply_bot',
    primaryProbability: 0.94,
    builderProbability: 0.04,
    scores: [
      {
        id: 'ai_reply_bot',
        label: 'AI 自动回复 Bot',
        probability: 0.94,
        confidence: 0.92,
        threshold: 0.85,
        triggered: true,
      },
    ],
    evaluatedAt: now - 10_000,
  };

  const hypeTweet: TweetEvaluationResult = {
    tweetId: 't_hype',
    authorHandle: 'Hype_Guru',
    authorHandleLower: 'hype_guru',
    authorDisplayName: '100x Hype',
    tweetSnippet: 'RIP PostgreSQL! I replaced all databases with 3 lines of bash.',
    tweetText:
      'RIP PostgreSQL! I replaced all production databases with 3 lines of bash. Benchmark details: https://example.com/fake-bench',
    context: 'for_you',
    action: 'collapse',
    source: 'gemini_decision',
    primaryReason: '反智 / 违背技术常识吹牛',
    primaryDimensionId: 'implausible_tech',
    primaryProbability: 0.91,
    scores: [
      {
        id: 'implausible_tech',
        label: '反智 / 违背技术常识吹牛',
        probability: 0.91,
        confidence: 0.89,
        threshold: 0.68,
        triggered: true,
      },
    ],
    evaluatedAt: now - 20_000,
  };

  const customRuleTweet: TweetEvaluationResult = {
    tweetId: 't_custom',
    authorHandle: 'CourseSeller',
    authorHandleLower: 'courseseller',
    authorDisplayName: 'Prompt Course Pro',
    tweetSnippet: 'Buy my $199 prompt engineering cohort today!',
    context: 'for_you',
    action: 'collapse',
    source: 'gemini_decision',
    primaryReason: '卖提示词付费课',
    primaryDimensionId: 'custom_prompt_course',
    primaryProbability: 0.88,
    scores: [
      {
        id: 'custom_prompt_course',
        label: '卖提示词付费课',
        probability: 0.88,
        confidence: 0.86,
        threshold: 0.65,
        triggered: true,
        isCustom: true,
      },
    ],
    evaluatedAt: now - 30_000,
  };

  const promotedTweet: TweetEvaluationResult = {
    tweetId: 't_promo',
    authorHandle: 'PromoBrandX',
    authorHandleLower: 'promobrandx',
    authorDisplayName: 'Promo Brand',
    tweetSnippet: 'Try our enterprise cloud ad campaign today!',
    context: 'for_you',
    action: 'collapse',
    source: 'promoted_ad',
    primaryReason: '推广广告',
    scores: [],
    evaluatedAt: now - 40_000,
  };

  const localMuteTweet: TweetEvaluationResult = {
    tweetId: 't_muted',
    authorHandle: 'NoisyAccount',
    authorHandleLower: 'noisyaccount',
    authorDisplayName: 'Noisy Poster',
    tweetSnippet: 'Daily crypto moon thread #42',
    context: 'for_you',
    action: 'collapse',
    source: 'local_mute',
    primaryReason: '本地屏蔽名单',
    scores: [],
    evaluatedAt: now - 50_000,
  };

  const keptBuilderTweet: TweetEvaluationResult = {
    tweetId: 't_builder',
    authorHandle: 'alice_dev',
    authorHandleLower: 'alice_dev',
    authorDisplayName: 'Alice Dev',
    tweetSnippet: 'Just open-sourced our Rust benchmark harness with reproducible flamegraphs.',
    context: 'for_you',
    action: 'keep',
    source: 'gemini_decision',
    protectedByBuilder: true,
    builderProbability: 0.92,
    scores: [
      {
        id: 'clickbait_hype',
        label: '博眼球 / 夸张标题党',
        probability: 0.25,
        confidence: 0.88,
        threshold: 0.65,
        triggered: false,
      },
      {
        id: 'genuine_builder',
        label: '真工程师 / Builder 保护',
        probability: 0.92,
        confidence: 0.95,
        threshold: 0.65,
        triggered: true,
        isPositive: true,
      },
    ],
    evaluatedAt: now - 60_000,
  };

  const errorTweet: TweetEvaluationResult = {
    tweetId: 't_err',
    authorHandle: 'rate_limited_post',
    authorHandleLower: 'rate_limited_post',
    authorDisplayName: 'Rate Limited Author',
    tweetSnippet: 'Some tweet scanned during transient API error.',
    context: 'for_you',
    action: 'keep',
    source: 'error_fallback',
    scores: [],
    errorMessage: 'HTTP 429: Gemini quota exceeded',
    evaluatedAt: now - 70_000,
  };

  const hiddenTweets = [botTweet, hypeTweet, customRuleTweet, promotedTweet, localMuteTweet];
  const allEvaluations = [...hiddenTweets, keptBuilderTweet, errorTweet];
  return { hiddenTweets, allEvaluations };
}

function createNoopProps() {
  return {
    onFactCheck: vi.fn().mockResolvedValue({ ok: false, error: 'noop' }),
    onTrust: vi.fn().mockResolvedValue({ ok: true }),
    onStage: vi.fn().mockResolvedValue({ ok: true }),
    onNotify: vi.fn(),
  };
}

describe('HiddenFeedLogTab search & filtering helpers', () => {
  it('matchesSearchQuery matches author, @handle, snippet, full tweetText, reason, and errorMessage case-insensitively', () => {
    const { allEvaluations } = createSampleEvaluations();
    const hype = allEvaluations.find((e) => e.tweetId === 't_hype')!;
    const err = allEvaluations.find((e) => e.tweetId === 't_err')!;

    expect(matchesSearchQuery(hype, '   ')).toBe(true);
    expect(matchesSearchQuery(hype, '100X HYPE')).toBe(true);
    expect(matchesSearchQuery(hype, '@hype_guru')).toBe(true);
    expect(matchesSearchQuery(hype, 'POSTGRESQL')).toBe(true);
    // Matches full tweetText (not in tweetSnippet)
    expect(matchesSearchQuery(hype, 'fake-bench')).toBe(true);
    // Matches interception reason
    expect(matchesSearchQuery(hype, '违背技术常识')).toBe(true);
    // Matches errorMessage
    expect(matchesSearchQuery(err, 'quota exceeded')).toBe(true);
    expect(matchesSearchQuery(hype, 'nonexistent-keyword')).toBe(false);
  });

  it('matchesFilter handles built-in dimensions, custom rules, promoted_ad, local_mute, and all', () => {
    const { hiddenTweets } = createSampleEvaluations();
    const bot = hiddenTweets.find((e) => e.tweetId === 't_bot')!;
    const hype = hiddenTweets.find((e) => e.tweetId === 't_hype')!;
    const custom = hiddenTweets.find((e) => e.tweetId === 't_custom')!;
    const promo = hiddenTweets.find((e) => e.tweetId === 't_promo')!;
    const muted = hiddenTweets.find((e) => e.tweetId === 't_muted')!;

    expect(matchesFilter(bot, 'all')).toBe(true);
    expect(matchesFilter(bot, 'ai_reply_bot')).toBe(true);
    expect(matchesFilter(hype, 'ai_reply_bot')).toBe(false);
    expect(matchesFilter(custom, 'custom')).toBe(true);
    expect(matchesFilter(bot, 'custom')).toBe(false);
    expect(matchesFilter(promo, 'promoted_ad')).toBe(true);
    expect(matchesFilter(muted, 'promoted_ad')).toBe(false);
    expect(matchesFilter(muted, 'local_mute')).toBe(true);
    expect(matchesFilter(promo, 'local_mute')).toBe(false);
  });
});

describe('HiddenFeedLogTab UI search & category filtering', () => {
  it('supports case-insensitive keyword search, category filtering, combined filtering, and clearing filters', async () => {
    const { hiddenTweets, allEvaluations } = createSampleEvaluations();
    harness = await renderUi(
      <HiddenFeedLogTab
        hiddenTweets={hiddenTweets}
        allEvaluations={allEvaluations}
        {...createNoopProps()}
      />,
    );
    const { container } = harness;

    const searchInput = container.querySelector(
      '[data-testid="log-search-input"]',
    ) as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    expect(searchInput.getAttribute('aria-label')).toBe('搜索净化日志');

    // Initially all 5 hidden tweets are rendered and '全部' chip is pressed
    expect(container.querySelectorAll('article').length).toBe(5);
    expect(
      container.querySelector('[data-testid="log-filter-all"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('[data-testid="log-mode-hidden"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Search by @handle (case-insensitive)
    await setInputValue(searchInput, '@AIBOT_REPLY99');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_bot"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="log-filter-summary"]')?.textContent).toContain(
      '已匹配 1 / 5 条记录',
    );

    // Inline clear button clears search query
    await clickEl(container.querySelector('[data-testid="log-search-clear"]'));
    expect(searchInput.value).toBe('');
    expect(container.querySelectorAll('article').length).toBe(5);

    // Filter by promoted_ad category
    await clickEl(container.querySelector('[data-testid="log-filter-promoted_ad"]'));
    expect(
      container
        .querySelector('[data-testid="log-filter-promoted_ad"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('[data-testid="log-filter-all"]')?.getAttribute('aria-pressed'),
    ).toBe('false');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_promo"]')).not.toBeNull();

    // Filter by local_mute category
    await clickEl(container.querySelector('[data-testid="log-filter-local_mute"]'));
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_muted"]')).not.toBeNull();

    // Combined keyword + category filtering: match within local_mute
    await setInputValue(searchInput, 'crypto');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_muted"]')).not.toBeNull();

    // Combined keyword + category filtering: keyword belongs to another category -> 0 results & no-match empty state
    await setInputValue(searchInput, 'postgresql');
    expect(container.querySelectorAll('article').length).toBe(0);
    expect(container.textContent).toContain('未找到同时匹配关键词与该维度的记录');
    expect(container.querySelector('[data-testid="log-filter-summary"]')?.textContent).toContain(
      '已匹配 0 / 5 条记录',
    );

    // Clicking empty-state clear button resets both search & category filter
    await clickEl(container.querySelector('[data-testid="log-empty-clear-filters"]'));
    expect(searchInput.value).toBe('');
    expect(
      container.querySelector('[data-testid="log-filter-all"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(container.querySelectorAll('article').length).toBe(5);

    // Escape key in search input clears search query
    await setInputValue(searchInput, 'prompt');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_custom"]')).not.toBeNull();
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushPromises();
    expect(searchInput.value).toBe('');
    expect(container.querySelectorAll('article').length).toBe(5);

    // Toolbar reset button clears active filter + search
    await clickEl(container.querySelector('[data-testid="log-filter-custom"]'));
    await setInputValue(searchInput, 'cohort');
    expect(container.querySelectorAll('article').length).toBe(1);
    await clickEl(container.querySelector('[data-testid="log-clear-filters"]'));
    expect(searchInput.value).toBe('');
    expect(
      container.querySelector('[data-testid="log-filter-all"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(container.querySelectorAll('article').length).toBe(5);
  });

  it('searches kept and error records when viewing all evaluations and exposes live status feedback', async () => {
    const { hiddenTweets, allEvaluations } = createSampleEvaluations();
    harness = await renderUi(
      <HiddenFeedLogTab
        hiddenTweets={hiddenTweets}
        allEvaluations={allEvaluations}
        {...createNoopProps()}
      />,
    );
    const { container } = harness;

    const statusEl = container.querySelector('[data-testid="log-filter-summary"]');
    expect(statusEl?.getAttribute('role')).toBe('status');
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');

    await clickEl(container.querySelector('[data-testid="log-mode-all"]'));
    expect(
      container.querySelector('[data-testid="log-mode-all"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(container.querySelectorAll('article').length).toBe(7);

    const searchInput = container.querySelector(
      '[data-testid="log-search-input"]',
    ) as HTMLInputElement;
    await setInputValue(searchInput, 'flamegraphs');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_builder"]')).not.toBeNull();

    await setInputValue(searchInput, 'HTTP 429');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="hidden-tweet-t_err"]')).not.toBeNull();
  });

  it('distinguishes empty log state from empty-hidden-with-evaluations state', async () => {
    // 1. Completely empty log
    harness = await renderUi(
      <HiddenFeedLogTab hiddenTweets={[]} allEvaluations={[]} {...createNoopProps()} />,
    );
    expect(harness.container.textContent).toContain('暂无已净化推文记录');
    expect(
      harness.container.querySelector('[data-testid="log-empty-clear-filters"]'),
    ).toBeNull();
    await harness.unmount();
    harness = null;

    // 2. Empty hidden log, but allEvaluations has items -> offers switch-to-all action
    const { allEvaluations } = createSampleEvaluations();
    const keptOnly = allEvaluations.filter((e) => e.action === 'keep');
    harness = await renderUi(
      <HiddenFeedLogTab hiddenTweets={[]} allEvaluations={keptOnly} {...createNoopProps()} />,
    );
    expect(harness.container.textContent).toContain('暂无已净化推文记录');
    expect(harness.container.textContent).toContain(`查看全部 ${keptOnly.length} 条扫描记录`);

    const switchBtn = Array.from(harness.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(`查看全部 ${keptOnly.length} 条扫描记录`),
    );
    await clickEl(switchBtn ?? null);
    expect(harness.container.querySelectorAll('article').length).toBe(keptOnly.length);
  });
});
