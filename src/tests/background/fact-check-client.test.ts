import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseInteractionsFactCheckResponse,
  runFactCheck,
} from '@background/fact-check-client';
import {
  DEFAULT_SETTINGS,
  GEMINI_API_CONFIG,
  clearAllData,
  getDailyUsage,
  getFactCheck,
  mergeSettingsPatch,
  resetDbConnectionForTests,
} from '@shared/index';
import type { NormalizedTweet } from '@shared/types';

function makeTechTweet(overrides: Partial<NormalizedTweet> = {}): NormalizedTweet {
  return {
    tweetId: 'fc_100',
    context: 'for_you',
    text: 'BREAKING: Just dropped! Brand new open-source tool lets you convert any web page into a desktop app in Rust!',
    createdAt: '2026-12-14T08:00:00Z',
    author: {
      userId: 'u99',
      handle: 'TechHypeDaily',
      handleLower: 'techhypedaily',
      displayName: 'Tech Hype Daily',
      isBlueVerified: true,
      viewerFollowing: false,
      viewerFollowedBy: false,
      viewerBlocking: false,
      viewerMuting: false,
    },
    isReply: false,
    isRetweet: false,
    isQuote: false,
    media: [],
    expandedUrls: ['https://github.com/example/open-tool'],
    hashtags: [],
    source: 'graphql',
    capturedAt: 1_797_235_200_000,
    ...overrides,
  };
}

describe('background/fact-check-client', () => {
  beforeEach(async () => {
    await resetDbConnectionForTests();
    await clearAllData();
  });

  afterEach(async () => {
    await clearAllData();
    await resetDbConnectionForTests();
  });

  it('calls POST /v1/interactions with store=false, google_search + url_context, parses citations, and caches in IDB', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: {
        geminiApiKey: 'test-gemini-paid-key-001',
        apiTier: 'paid',
        factCheckModel: 'gemini-helium',
        factCheckUseUrlContext: true,
      },
    });

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe(GEMINI_API_CONFIG.INTERACTIONS_ENDPOINT);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe('gemini-helium');
      expect(body.store).toBe(false);
      expect(body.generation_config).toEqual({ thinking_level: 'low' });
      expect(body.tools).toEqual([{ type: 'google_search' }, { type: 'url_context' }]);

      const jsonText =
        '```json\n' +
        JSON.stringify({
          verdict: 'rehashed_old',
          summaryZh: '该开源项目 OpenTool 早在 2022 年即已发布，并非今日全新推出的工具。',
          timelineNoteZh: 'GitHub 首次发布于 2022-10',
        }) +
        '\n```';

      return new Response(
        JSON.stringify({
          id: 'inter_1',
          status: 'completed',
          steps: [
            {
              type: 'google_search_call',
              arguments: { queries: ['github example open-tool release date'] },
            },
            {
              type: 'google_search_result',
              result: [{ search_suggestions: '<div class="search-chip">Google Search</div>' }],
            },
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: jsonText,
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'https://github.com/example/open-tool',
                      title: 'github.com/example/open-tool',
                      start_index: 10,
                      end_index: 40,
                    },
                  ],
                },
              ],
            },
          ],
          usage: {
            total_input_tokens: 800,
            total_output_tokens: 200,
            total_thought_tokens: 100,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const tweet = makeTechTweet();
    const res1 = await runFactCheck(tweet, settings, { fetchImpl: fetchMock });

    expect(res1.verdict).toBe('rehashed_old');
    expect(res1.verdictLabelZh).toBe('旧闻翻炒');
    expect(res1.timelineNoteZh).toBe('GitHub 首次发布于 2022-10');
    expect(res1.citations).toHaveLength(1);
    expect(res1.citations[0]?.url).toBe('https://github.com/example/open-tool');
    expect(res1.searchQueries).toEqual(['github example open-tool release date']);
    expect(res1.searchEntryPointHtml).toContain('Google Search');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Cached in IndexedDB
    const cached = await getFactCheck('fc_100');
    expect(cached?.verdict).toBe('rehashed_old');

    // Second call hits cache without fetching
    const res2 = await runFactCheck(tweet, settings, { fetchImpl: fetchMock });
    expect(res2.verdict).toBe('rehashed_old');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Force refresh bypasses cache
    await runFactCheck(tweet, settings, { fetchImpl: fetchMock, forceRefresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const stats = await getDailyUsage();
    expect(stats.stage2Calls).toBe(2);
  });

  it('uses thinking_level minimal on gemini-3.5-flash-lite and explains Paid Tier requirement on grounding 403', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: {
        geminiApiKey: 'test-gemini-free-key-001',
        apiTier: 'free',
        factCheckModel: 'gemini-3.5-flash-lite',
        factCheckUseUrlContext: false,
      },
    });

    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe('gemini-3.5-flash-lite');
      expect(body.generation_config).toEqual({ thinking_level: 'minimal' });
      expect(body.tools).toEqual([{ type: 'google_search' }]);

      return new Response(
        JSON.stringify({
          error: {
            code: 'permission_denied',
            message: 'Grounding with google_search is not supported on Free Tier.',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await runFactCheck(makeTechTweet({ tweetId: 'fc_free' }), settings, {
      fetchImpl: fetchMock,
    });

    expect(res.verdict).toBe('unverifiable');
    expect(res.summaryZh).toContain('Paid Tier');
    expect(res.errorMessage).toContain('Free Tier');
    // Error results must NOT be cached
    expect(await getFactCheck('fc_free')).toBeUndefined();
  });

  it('gracefully falls back when model returns non-JSON prose and defensively parses raw.outputs', () => {
    const parsed = parseInteractionsFactCheckResponse({
      tweetId: 'fc_prose',
      modelUsed: 'gemini-helium',
      checkedAt: 1000,
      raw: {
        output_text: '经核查该基准数据暂无公开论文支持。',
      },
    });
    expect(parsed.verdict).toBe('unverifiable');
    expect(parsed.summaryZh).toBe('经核查该基准数据暂无公开论文支持。');

    const fromOutputs = parseInteractionsFactCheckResponse({
      tweetId: 'fc_outputs',
      modelUsed: 'gemini-helium',
      checkedAt: 2000,
      raw: {
        outputs: [
          {
            type: 'google_search_call',
            arguments: { queries: ['benchmark verification 2026'] },
          },
          {
            type: 'google_search_result',
            result: { search_suggestions: '<div>Search Chip</div>' },
          },
          {
            type: 'text',
            text: JSON.stringify({
              verdict: 'exaggerated_false',
              summaryZh: '该性能数据存在明显夸大，实测延迟高出 20 倍。',
              timelineNoteZh: '官方评测发表于 2026-11',
            }),
            annotations: [
              {
                type: 'url_citation',
                url: 'https://arxiv.org/abs/2611.00001',
                title: 'arXiv Paper',
                start_index: 0,
                end_index: 20,
              },
            ],
          },
        ],
      },
    });
    expect(fromOutputs.verdict).toBe('exaggerated_false');
    expect(fromOutputs.verdictLabelZh).toBe('夸大 / 失实');
    expect(fromOutputs.citations).toHaveLength(1);
    expect(fromOutputs.citations[0]?.url).toBe('https://arxiv.org/abs/2611.00001');
    expect(fromOutputs.searchQueries).toEqual(['benchmark verification 2026']);
    expect(fromOutputs.searchEntryPointHtml).toContain('Search Chip');
  });

  it('binds default globalThis.fetch to WorkerGlobalScope during runFactCheck so strict brand checks succeed', async () => {
    const originalFetch = globalThis.fetch;
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: {
        geminiApiKey: 'test-gemini-paid-brand-key',
        apiTier: 'paid',
        factCheckModel: 'gemini-helium',
      },
    });

    globalThis.fetch = function (this: unknown): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError(
          "Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation",
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      verdict: 'verified',
                      summaryZh: '核心事实属实。',
                      timelineNoteZh: '2026-12 首次发布',
                    }),
                  },
                ],
              },
            ],
            usage: { total_input_tokens: 120, total_output_tokens: 40 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    } as unknown as typeof fetch;

    try {
      const res = await runFactCheck(makeTechTweet({ tweetId: 'fc_brand_check' }), settings);
      expect(res.verdict).toBe('verified');
      expect(res.errorMessage).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('defensively falls back to gemini-helium when given an unknown runtime factCheckModel', async () => {
    const legacySettings = {
      ...DEFAULT_SETTINGS,
      api: {
        ...DEFAULT_SETTINGS.api,
        geminiApiKey: 'test-gemini-paid-fallback-key',
        apiTier: 'paid' as const,
        factCheckModel: 'legacy-unknown-model' as unknown as typeof DEFAULT_SETTINGS.api.factCheckModel,
      },
    };

    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe('gemini-helium');
      expect(body.generation_config).toEqual({ thinking_level: 'low' });
      return new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            verdict: 'verified',
            summaryZh: '已安全回退至 gemini-helium 并完成核查。',
          }),
          usage: { total_input_tokens: 100, total_output_tokens: 50 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await runFactCheck(makeTechTweet({ tweetId: 'fc_fallback' }), legacySettings, {
      fetchImpl: fetchMock,
    });
    expect(res.modelUsed).toBe('gemini-helium');
    expect(res.verdict).toBe('verified');
    expect(res.estimatedCostUsd).toBeGreaterThan(0);

    const parsedFallback = parseInteractionsFactCheckResponse({
      tweetId: 'fc_parse_fallback',
      modelUsed: 'legacy-unknown-model' as unknown as typeof DEFAULT_SETTINGS.api.factCheckModel,
      checkedAt: 3000,
      raw: {
        output_text: JSON.stringify({ verdict: 'unverifiable', summaryZh: '暂无公开资料。' }),
        usage: { total_input_tokens: 1000, total_output_tokens: 200 },
      },
    });
    expect(parsedFallback.estimatedCostUsd).toBeGreaterThan(0);
  });
});
