import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecisionApiError } from '@background/decision-client';
import type { BuiltDecisionBatch } from '@background/rubric-builder';
import {
  evaluateShortCircuit,
  evaluateTweetsPipeline,
  fuseTweetAnswers,
} from '@background/scoring-engine';
import {
  DEFAULT_SETTINGS,
  clearAllData,
  getAuthorReputation,
  getDailyUsage,
  getStagingQueueItem,
  getTweetDecision,
  listRecentAuditEntries,
  mergeSettingsPatch,
  resetDbConnectionForTests,
  upsertStagingQueueItem,
} from '@shared/index';
import type { DecisionAnswer, NormalizedTweet } from '@shared/types';

function makeTweet(id: string, overrides: Partial<NormalizedTweet> = {}): NormalizedTweet {
  return {
    tweetId: id,
    context: 'for_you',
    text: 'Default engineering tweet text',
    createdAt: '2026-12-14T08:00:00Z',
    author: {
      userId: `uid_${id}`,
      handle: `Author_${id}`,
      handleLower: `author_${id}`,
      displayName: `Author ${id}`,
      isBlueVerified: false,
      viewerFollowing: false,
      viewerFollowedBy: false,
      viewerBlocking: false,
      viewerMuting: false,
    },
    isReply: false,
    isRetweet: false,
    isQuote: false,
    media: [],
    expandedUrls: [],
    hashtags: [],
    source: 'graphql',
    capturedAt: 1_797_235_200_000,
    ...overrides,
  };
}

describe('background/scoring-engine', () => {
  beforeEach(async () => {
    await resetDbConnectionForTests();
    await clearAllData();
  });

  afterEach(async () => {
    await clearAllData();
    await resetDbConnectionForTests();
  });

  it('short-circuits whitelist, following protection (with override), local mute, autoLocalMuted, and valid cache', () => {
    const now = 2_000_000;
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      filter: {
        whitelistHandles: ['maker_dev'],
        unprotectedFollowingHandles: ['noisy_followed'],
        localMuteHandles: ['muted_spammer'],
      },
    });

    // 1. Whitelist
    const tWhite = makeTweet('1', {
      author: { ...makeTweet('1').author, handle: 'maker_dev', handleLower: 'maker_dev' },
    });
    expect(evaluateShortCircuit({ tweet: tWhite, settings, nowMs: now })?.source).toBe('whitelist');

    // 2. Following protected
    const tFollow = makeTweet('2', {
      author: {
        ...makeTweet('2').author,
        handle: 'eng_lead',
        handleLower: 'eng_lead',
        viewerFollowing: true,
      },
    });
    expect(evaluateShortCircuit({ tweet: tFollow, settings, nowMs: now })?.source).toBe(
      'protected_relation',
    );

    // 3. Following overridden in unprotectedFollowingHandles -> does NOT short-circuit
    const tOverridden = makeTweet('3', {
      author: {
        ...makeTweet('3').author,
        handle: 'noisy_followed',
        handleLower: 'noisy_followed',
        viewerFollowing: true,
      },
    });
    expect(evaluateShortCircuit({ tweet: tOverridden, settings, nowMs: now })).toBeNull();

    // 4. Local mute overrides stale cached keep
    const tMuted = makeTweet('4', {
      author: {
        ...makeTweet('4').author,
        handle: 'muted_spammer',
        handleLower: 'muted_spammer',
      },
    });
    const mutedRes = evaluateShortCircuit({
      tweet: tMuted,
      settings,
      cached: {
        tweetId: '4',
        authorHandle: 'muted_spammer',
        authorHandleLower: 'muted_spammer',
        authorDisplayName: 'Muted',
        tweetSnippet: 'x',
        context: 'for_you',
        action: 'keep',
        source: 'gemini_decision',
        scores: [],
        evaluatedAt: now - 1000,
      },
      nowMs: now,
    });
    expect(mutedRes?.action).toBe('collapse');
    expect(mutedRes?.source).toBe('local_mute');

    // 5. Repeat-offender autoLocalMuted
    const tAuto = makeTweet('5');
    const autoRes = evaluateShortCircuit({
      tweet: tAuto,
      settings,
      reputation: {
        handleLower: 'author_5',
        handle: 'Author_5',
        displayName: 'Author 5',
        flaggedCount: 3,
        aiBotFlags: 1,
        hypeFlags: 2,
        trustedCount: 0,
        autoLocalMuted: true,
        firstSeenAt: now - 5000,
        lastSeenAt: now - 1000,
        sampleReasons: ['标题党'],
      },
      nowMs: now,
    });
    expect(autoRes?.action).toBe('collapse');
    expect(autoRes?.source).toBe('local_mute');
    expect(autoRes?.primaryReason).toBe('高频累犯自动屏蔽');

    // 6. Valid cache hit vs expired cache miss
    const tCache = makeTweet('6');
    const cachedHit = evaluateShortCircuit({
      tweet: tCache,
      settings,
      cached: {
        tweetId: '6',
        authorHandle: 'Author_6',
        authorHandleLower: 'author_6',
        authorDisplayName: 'Author 6',
        tweetSnippet: 'x',
        context: 'for_you',
        action: 'collapse',
        source: 'gemini_decision',
        primaryReason: '博眼球 / 夸张标题党',
        scores: [],
        evaluatedAt: now - 10_000,
      },
      nowMs: now,
    });
    expect(cachedHit?.source).toBe('cache');
    expect(cachedHit?.action).toBe('collapse');
  });

  it('protects genuine builder tweets from borderline hype false positives while allowing custom rules', () => {
    const customRule = {
      id: 'no_crypto',
      name: '屏蔽币圈推广',
      instruction: 'Promotes crypto?',
      threshold: 0.75,
      enabled: true,
      action: 'collapse' as const,
      createdAt: 1000,
    };
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      filter: { customRules: [customRule] },
    });
    const builderTweet = makeTweet('b1', {
      text: 'Just shipped OpenTool v3 with 40% lower RAM usage! Full Rust profiling breakdown + GitHub repo.',
      expandedUrls: ['https://github.com/example/open-tool'],
    });

    // Strong genuine_builder (0.89) saves borderline clickbait_hype (0.76 < boosted 0.87)
    const answers: Record<string, DecisionAnswer> = {
      genuine_builder: { type: 'noul', noul: 0.89, confidence: 0.89 },
      clickbait_hype: { type: 'noul', noul: 0.76, confidence: 0.76 },
      implausible_tech: { type: 'noul', noul: 0.50, confidence: 0.50 },
    };

    const fused = fuseTweetAnswers({
      tweet: builderTweet,
      answersByDimension: answers,
      customRuleMap: {},
      settings,
    });

    expect(fused.action).toBe('keep');
    expect(fused.protectedByBuilder).toBe(true);
    expect(fused.builderProbability).toBe(0.89);
    expect(fused.suggestFactCheck).toBe(true); // implausible_tech >= 0.45
    expect(fused.tweetText).toBe(builderTweet.text);
    expect(fused.expandedUrls).toEqual(['https://github.com/example/open-tool']);
    expect(fused.tweetCreatedAt).toBe('2026-12-14T08:00:00Z');

    // User custom rule is NOT dampened by builder protection
    const customFused = fuseTweetAnswers({
      tweet: builderTweet,
      answersByDimension: {
        genuine_builder: { type: 'noul', noul: 0.89, confidence: 0.89 },
        custom_no_crypto: { type: 'noul', noul: 0.82, confidence: 0.82 },
      },
      customRuleMap: { custom_no_crypto: customRule },
      settings,
    });
    expect(customFused.action).toBe('collapse');
    expect(customFused.primaryReason).toBe('屏蔽币圈推广');
  });

  it('bisects Free Tier micro-batch on HTTP 400 safety block so only the NSFW tweet is isolated', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-free-key', apiTier: 'free' },
    });

    const tweets = [
      makeTweet('safe_0', { text: 'Normal engineering post 0' }),
      makeTweet('nsfw_1', { text: 'NSFW_TRIGGER_CONTENT' }),
      makeTweet('hype_2', { text: 'BREAKING: RIP Python!' }),
      makeTweet('safe_3', { text: 'Normal engineering post 3' }),
    ];

    const caller = vi.fn(async (batch: BuiltDecisionBatch) => {
      const serialized = JSON.stringify(batch.request.input);
      if (serialized.includes('NSFW_TRIGGER_CONTENT')) {
        throw new DecisionApiError({
          message: 'Blocked by safety filter',
          httpStatus: 400,
          errorCode: 'safety',
          isSafetyBlock: true,
        });
      }

      const answers: Record<string, DecisionAnswer> = {};
      for (const [qKey, mapping] of Object.entries(batch.keyMap)) {
        const isHype = mapping.tweetId === 'hype_2' && mapping.dimensionId === 'clickbait_hype';
        answers[qKey] = {
          type: 'noul',
          noul: isHype ? 0.91 : 0.08,
          confidence: isHype ? 0.91 : 0.92,
        };
      }
      return {
        answers,
        usage: {
          totalInputTokens: 200,
          textInputTokens: 200,
          imageInputTokens: 0,
          totalOutputTokens: 0,
        },
      };
    });

    const summary = await evaluateTweetsPipeline(tweets, settings, { decisionCaller: caller });

    expect(summary.results.safe_0?.action).toBe('keep');
    expect(summary.results.safe_0?.source).toBe('gemini_decision');
    expect(summary.results.nsfw_1?.source).toBe('safety_blocked');
    expect(summary.results.nsfw_1?.action).toBe('keep');
    expect(summary.results.hype_2?.action).toBe('collapse');
    expect(summary.results.hype_2?.primaryDimensionId).toBe('clickbait_hype');
    expect(summary.results.safe_3?.action).toBe('keep');

    // Free Tier cost should always be $0
    const stats = await getDailyUsage();
    expect(stats.estimatedCostUsd).toBe(0);
    expect(stats.hiddenTweets).toBe(1);
  });

  it('auto-escalates repeat-offender authors at threshold 3 and collapses 4th tweet at $0 API cost', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-paid-key', apiTier: 'paid' },
      filter: {
        escalation: {
          enabled: true,
          repeatOffenderThreshold: 3,
          autoLocalMute: true,
          autoStageForBlock: true,
        },
      },
    });

    const makeRepeatTweet = (id: string) =>
      makeTweet(id, {
        text: 'BREAKING: This old tool just broke the internet!',
        author: {
          ...makeTweet(id).author,
          handle: 'RepeatHypeBot',
          handleLower: 'repeathypebot',
          displayName: 'Repeat Hype',
        },
      });

    const hypeCaller = vi.fn(async (batch: BuiltDecisionBatch) => {
      const answers: Record<string, DecisionAnswer> = {};
      for (const [qKey, mapping] of Object.entries(batch.keyMap)) {
        const hit = mapping.dimensionId === 'clickbait_hype';
        answers[qKey] = {
          type: 'noul',
          noul: hit ? 0.90 : 0.05,
          confidence: hit ? 0.90 : 0.95,
        };
      }
      return {
        answers,
        usage: {
          totalInputTokens: 500,
          textInputTokens: 220,
          imageInputTokens: 280,
          totalOutputTokens: 0,
        },
      };
    });

    // Strikes 1, 2, 3
    await evaluateTweetsPipeline([makeRepeatTweet('s1')], settings, { decisionCaller: hypeCaller });
    await evaluateTweetsPipeline([makeRepeatTweet('s2')], settings, { decisionCaller: hypeCaller });
    const s3 = await evaluateTweetsPipeline([makeRepeatTweet('s3')], settings, {
      decisionCaller: hypeCaller,
    });

    expect(hypeCaller).toHaveBeenCalledTimes(3);
    expect(s3.results.s3?.escalatedAuthor).toBe(true);
    expect(s3.escalatedHandles).toEqual(['repeathypebot']);
    expect(s3.newlyStagedHandles).toEqual(['repeathypebot']);

    const rep = await getAuthorReputation('repeathypebot');
    expect(rep?.flaggedCount).toBe(3);
    expect(rep?.autoLocalMuted).toBe(true);

    const staged = await getStagingQueueItem('repeathypebot');
    expect(staged?.status).toBe('pending');
    expect(staged?.flaggedCount).toBe(3);

    // Strike 4 -> short-circuits locally at $0 API cost!
    const s4 = await evaluateTweetsPipeline([makeRepeatTweet('s4')], settings, {
      decisionCaller: hypeCaller,
    });
    expect(hypeCaller).toHaveBeenCalledTimes(3); // NO new Gemini call!
    expect(s4.results.s4?.source).toBe('local_mute');
    expect(s4.results.s4?.action).toBe('collapse');

    // Verify paid cost calculation: 3 calls * 500 tok = 1500 tok * $0.10 / 1M = $0.00015
    const usage = await getDailyUsage();
    expect(usage.stage1Calls).toBe(3);
    expect(usage.localMuteHits).toBe(1);
    expect(usage.estimatedCostUsd).toBeCloseTo(0.00015, 6);

    // Verify decision persisted to IndexedDB
    expect((await getTweetDecision('s3'))?.escalatedAuthor).toBe(true);
  });

  it('short-circuits promoted ads ($0, never flagged/staged), OP-answered replies, and pure-image meme replies', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-paid-key', apiTier: 'paid' },
      filter: { scope: { hidePromotedAds: true } },
    });
    const caller = vi.fn(async () => {
      throw new Error('Gemini should NOT be called for short-circuited items!');
    });

    const promotedAd = makeTweet('ad_1', {
      isPromoted: true,
      text: 'Try our enterprise cloud today!',
      author: { ...makeTweet('ad_1').author, handle: 'AdCorp', handleLower: 'adcorp' },
    });
    const opAnsweredReply = makeTweet('rep_op', {
      context: 'replies',
      isReply: true,
      repliedByOp: true,
      text: '买了。谢谢你推荐！',
      author: { ...makeTweet('rep_op').author, handle: 'happy_customer', handleLower: 'happy_customer' },
    });
    const pureImageMeme = makeTweet('rep_meme', {
      context: 'replies',
      isReply: true,
      text: '   ',
      media: [{ id: 'm1', kind: 'photo', url: 'https://pbs.twimg.com/media/meme.png' }],
      author: { ...makeTweet('rep_meme').author, handle: 'meme_poster', handleLower: 'meme_poster' },
    });

    const summary = await evaluateTweetsPipeline([promotedAd, opAnsweredReply, pureImageMeme], settings, {
      decisionCaller: caller,
    });

    expect(caller).not.toHaveBeenCalled();

    // Promoted Ad collapsed at $0 cost, NEVER flagged or staged
    expect(summary.results.ad_1?.action).toBe('collapse');
    expect(summary.results.ad_1?.source).toBe('promoted_ad');
    expect(summary.results.ad_1?.primaryReason).toBe('推广广告');
    expect(await getAuthorReputation('adcorp')).toBeUndefined();
    expect(await getStagingQueueItem('adcorp')).toBeUndefined();
    const usage = await getDailyUsage();
    expect(usage.stage1Calls).toBe(0);
    expect(usage.estimatedCostUsd).toBe(0);

    // When hidePromotedAds is false, ad stays 'keep' at $0 cost
    const keepAdSettings = mergeSettingsPatch(settings, {
      filter: { scope: { hidePromotedAds: false } },
    });
    const keepAd = evaluateShortCircuit({
      tweet: promotedAd,
      settings: keepAdSettings,
      nowMs: Date.now(),
    });
    expect(keepAd?.action).toBe('keep');
    expect(keepAd?.source).toBe('promoted_ad');

    // OP-answered & pure-image meme replies are protected
    expect(summary.results.rep_op?.action).toBe('keep');
    expect(summary.results.rep_op?.source).toBe('protected_relation');
    expect(summary.results.rep_meme?.action).toBe('keep');
    expect(summary.results.rep_meme?.source).toBe('protected_relation');
  });

  it('enforces v0.2 ai_reply_bot staging discipline (0.88 collapses only; >=0.92 stages) and independent Retweet evaluation', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-paid-key', apiTier: 'paid' },
    });

    // Default v0.2 ai_reply_bot has threshold 0.85 & action 'collapse'
    const reply = makeTweet('rep_disc', {
      context: 'replies',
      isReply: true,
      text: 'Spot on! Game changer!',
      author: { ...makeTweet('rep_disc').author, handle: 'MaybeBot', handleLower: 'maybebot' },
    });

    // 0.80 -> keep
    const res80 = fuseTweetAnswers({
      tweet: reply,
      answersByDimension: {
        ai_reply_bot: { type: 'noul', noul: 0.80, confidence: 0.80 },
      },
      customRuleMap: {},
      settings,
    });
    expect(res80.action).toBe('keep');

    // 0.88 -> gentle collapse (NOT stage_block!)
    const res88 = fuseTweetAnswers({
      tweet: reply,
      answersByDimension: {
        ai_reply_bot: { type: 'noul', noul: 0.88, confidence: 0.88 },
      },
      customRuleMap: {},
      settings,
    });
    expect(res88.action).toBe('collapse');

    // 0.94 (>= 0.92 prob & conf) -> stage_block!
    const res94 = fuseTweetAnswers({
      tweet: reply,
      answersByDimension: {
        ai_reply_bot: { type: 'noul', noul: 0.94, confidence: 0.94 },
      },
      customRuleMap: {},
      settings,
    });
    expect(res94.action).toBe('stage_block');

    // Independent Retweet judgment: retweeted by a followed friend, but original author is NOT followed
    const rtTweet = makeTweet('rt_unfollowed', {
      isRetweet: true,
      retweetedByHandle: 'eng_lead',
      author: {
        ...makeTweet('rt_unfollowed').author,
        handle: 'HypeStranger',
        handleLower: 'hypestranger',
        viewerFollowing: false,
      },
    });
    expect(
      evaluateShortCircuit({
        tweet: rtTweet,
        settings: mergeSettingsPatch(settings, { filter: { whitelistHandles: ['eng_lead'] } }),
        nowMs: Date.now(),
      }),
    ).toBeNull();
  });

  it('short-circuits mutedKeywords (plain & /regex/i) at $0 cost even without Gemini API key, respecting whitelist & protected relations', async () => {
    const now = 3_000_000;
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: '' }, // No Gemini API key configured!
      filter: {
        whitelistHandles: ['trusted_dev'],
        mutedKeywords: [
          '/[broken_regex/', // Invalid regex must be ignored gracefully
          '#giveaway',
          '免费领资料',
          '/\\b(airdrop|presale)\\b/i',
        ],
      },
    });

    const caller = vi.fn(async () => {
      throw new Error('Gemini API must NOT be called for local keyword short-circuit!');
    });

    // 1. Plain keyword match (case-insensitive)
    const tPlain = makeTweet('kw_1', {
      text: 'Comment now to enter our #GIVEAWAY!',
    });
    // 2. Regex match (/pattern/i)
    const tRegex = makeTweet('kw_2', {
      text: 'Massive token AIRDROP claim link in bio!',
    });
    // 3. Whitelisted author containing muted keyword -> PROTECTED (whitelist wins)
    const tWhitelist = makeTweet('kw_white', {
      text: 'Warning: watch out for fake #giveaway and airdrop scams',
      author: {
        ...makeTweet('kw_white').author,
        handle: 'trusted_dev',
        handleLower: 'trusted_dev',
      },
    });
    // 4. Protected following author containing muted keyword -> PROTECTED (following wins)
    const tFollowing = makeTweet('kw_follow', {
      text: 'Here is our official presale postmortem',
      author: {
        ...makeTweet('kw_follow').author,
        handle: 'friend_eng',
        handleLower: 'friend_eng',
        viewerFollowing: true,
      },
    });
    // 5. Thread OP reply containing muted keyword -> PROTECTED
    const tThreadOp = makeTweet('kw_op', {
      context: 'replies',
      isReply: true,
      isThreadOp: true,
      text: 'Clarification: we are NOT doing an airdrop',
    });
    // 6. Non-matching tweet without API key -> falls back cleanly to error_fallback
    const tUnmatched = makeTweet('kw_none', {
      text: 'Just published a Rust allocator benchmark',
    });

    // Also verify mutedKeyword overrides a stale cached 'keep' result
    const overrideRes = evaluateShortCircuit({
      tweet: tPlain,
      settings,
      cached: {
        tweetId: 'kw_1',
        authorHandle: tPlain.author.handle,
        authorHandleLower: tPlain.author.handleLower,
        authorDisplayName: tPlain.author.displayName,
        tweetSnippet: tPlain.text,
        context: 'for_you',
        action: 'keep',
        source: 'gemini_decision',
        scores: [],
        evaluatedAt: now - 1000,
      },
      nowMs: now,
    });
    expect(overrideRes?.action).toBe('collapse');
    expect(overrideRes?.source).toBe('local_mute');
    expect(overrideRes?.primaryReason).toBe('本地关键词：#giveaway');

    const summary = await evaluateTweetsPipeline(
      [tPlain, tRegex, tWhitelist, tFollowing, tThreadOp, tUnmatched],
      settings,
      { decisionCaller: caller, nowMs: now },
    );

    expect(caller).not.toHaveBeenCalled();

    expect(summary.results.kw_1?.action).toBe('collapse');
    expect(summary.results.kw_1?.source).toBe('local_mute');
    expect(summary.results.kw_1?.primaryReason).toBe('本地关键词：#giveaway');

    expect(summary.results.kw_2?.action).toBe('collapse');
    expect(summary.results.kw_2?.source).toBe('local_mute');
    expect(summary.results.kw_2?.primaryReason).toBe('本地正则：/\\b(airdrop|presale)\\b/i');

    expect(summary.results.kw_white?.action).toBe('keep');
    expect(summary.results.kw_white?.source).toBe('whitelist');

    expect(summary.results.kw_follow?.action).toBe('keep');
    expect(summary.results.kw_follow?.source).toBe('protected_relation');

    expect(summary.results.kw_op?.action).toBe('keep');
    expect(summary.results.kw_op?.source).toBe('protected_relation');

    expect(summary.results.kw_none?.action).toBe('keep');
    expect(summary.results.kw_none?.source).toBe('error_fallback');

    const usage = await getDailyUsage();
    expect(usage.stage1Calls).toBe(0);
    expect(usage.localMuteHits).toBe(2);
    expect(usage.hiddenTweets).toBe(2);
    expect(usage.estimatedCostUsd).toBe(0);
  });

  it('persists uncapped daily aiBotsCaught counter whenever hidden tweets trigger ai_reply_bot', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-paid-key', apiTier: 'paid' },
    });

    const parent = {
      tweetId: 'parent_bot_count',
      authorHandle: 'op_builder',
      authorDisplayName: 'OP Builder',
      text: 'Released our open-source compiler today.',
    };

    const replyBot1 = makeTweet('rep_bot_1', {
      context: 'replies',
      isReply: true,
      parentTweet: parent,
      text: 'This is not just a tool, it is a paradigm shift!',
      author: { ...makeTweet('rep_bot_1').author, handle: 'BotOne', handleLower: 'botone' },
    });
    const replyBot2 = makeTweet('rep_bot_2', {
      context: 'replies',
      isReply: true,
      parentTweet: parent,
      text: 'Spot on! Game changer for the whole industry!',
      author: { ...makeTweet('rep_bot_2').author, handle: 'BotTwo', handleLower: 'bottwo' },
    });
    const hypeTweet = makeTweet('hype_non_bot', {
      context: 'for_you',
      isReply: false,
      text: 'RIP Python! I replaced all servers with 2 lines of HTML.',
      author: { ...makeTweet('hype_non_bot').author, handle: 'HypeGuy', handleLower: 'hypeguy' },
    });

    await evaluateTweetsPipeline([replyBot1, replyBot2, hypeTweet], settings, {
      decisionCaller: async (batch) => {
        const answers: Record<string, { type: 'noul'; noul: number; confidence: number }> = {};
        for (const [qKey, mapping] of Object.entries(batch.keyMap)) {
          if (mapping.dimensionId === 'ai_reply_bot') {
            answers[qKey] = { type: 'noul', noul: 0.94, confidence: 0.94 };
          } else if (mapping.tweetId === 'hype_non_bot' && mapping.dimensionId === 'implausible_tech') {
            answers[qKey] = { type: 'noul', noul: 0.92, confidence: 0.92 };
          } else {
            answers[qKey] = { type: 'noul', noul: 0.1, confidence: 0.9 };
          }
        }
        return {
          answers,
          usage: { totalInputTokens: 300, textInputTokens: 300, imageInputTokens: 0, totalOutputTokens: 0 },
        };
      },
    });

    const stats = await getDailyUsage();
    expect(stats.hiddenTweets).toBe(3);
    expect(stats.aiBotsCaught).toBe(2);
  });

  it('handles multiple flagged tweets from the same author in one batch with sequential semantics and 2 transactions', async () => {
    const settings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-gemini-paid-key', apiTier: 'paid' },
      filter: {
        escalation: {
          enabled: true,
          repeatOffenderThreshold: 3,
          autoLocalMute: true,
          autoStageForBlock: true,
        },
      },
    });

    // Seed a terminal 'blocked' staging item for another author to verify terminal status preservation
    await upsertStagingQueueItem(
      {
        handle: 'AlreadyBlocked',
        displayName: 'Already Blocked',
        reason: 'AI 自动回复 Bot',
        confidence: 0.9,
        sourceTweetId: 'prev_1',
        sourceTweetSnippet: 'old spam',
        flaggedCount: 3,
        status: 'blocked',
      },
      1_000,
    );

    const makeBatchTweet = (id: string, handle: string) =>
      makeTweet(id, {
        text: `BREAKING hype tweet ${id}`,
        author: {
          ...makeTweet(id).author,
          handle,
          handleLower: handle.toLowerCase(),
          displayName: handle,
        },
      });

    const batchTweets = [
      makeBatchTweet('b1', 'BatchRepeatBot'),
      makeBatchTweet('b2', 'BatchRepeatBot'),
      makeBatchTweet('b3', 'BatchRepeatBot'),
      {
        ...makeBatchTweet('b4', 'AlreadyBlocked'),
        context: 'replies' as const,
        isReply: true,
      },
      makeBatchTweet('b5', 'CleanUser1'),
      makeBatchTweet('b6', 'CleanUser2'),
      makeBatchTweet('b7', 'CleanUser3'),
      makeBatchTweet('b8', 'CleanUser4'),
    ];

    const caller = vi.fn(async (batch: BuiltDecisionBatch) => {
      const answers: Record<string, DecisionAnswer> = {};
      for (const [qKey, mapping] of Object.entries(batch.keyMap)) {
        const isRepeat = mapping.tweetId === 'b1' || mapping.tweetId === 'b2' || mapping.tweetId === 'b3';
        const isBlockedBot = mapping.tweetId === 'b4';
        const hitHype = isRepeat && mapping.dimensionId === 'clickbait_hype';
        const hitStageBot = isBlockedBot && mapping.dimensionId === 'ai_reply_bot';
        answers[qKey] = {
          type: 'noul',
          noul: hitStageBot ? 0.95 : hitHype ? 0.91 : 0.05,
          confidence: 0.95,
        };
      }
      return {
        answers,
        usage: {
          totalInputTokens: 100,
          textInputTokens: 100,
          imageInputTokens: 0,
          totalOutputTokens: 0,
        },
      };
    });

    // Instrument IndexedDB transactions to confirm <= 2 transactions for the entire pipeline
    let txCount = 0;
    const origProtoTx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      txCount++;
      return origProtoTx.apply(this, args);
    };

    let summary;
    try {
      summary = await evaluateTweetsPipeline(batchTweets, settings, {
        decisionCaller: caller,
        nowMs: 5_000,
      });
    } finally {
      IDBDatabase.prototype.transaction = origProtoTx;
    }

    expect(txCount).toBe(2);

    // Repeat author crossed threshold 3 on the 3rd tweet in the same batch
    expect(summary.escalatedHandles).toEqual(['batchrepeatbot']);
    expect(summary.newlyStagedHandles).toEqual(['batchrepeatbot', 'alreadyblocked']);
    expect(summary.results.b1?.escalatedAuthor).toBeUndefined();
    expect(summary.results.b2?.escalatedAuthor).toBeUndefined();
    expect(summary.results.b3?.escalatedAuthor).toBe(true);
    expect((await getTweetDecision('b3'))?.escalatedAuthor).toBe(true);

    const rep = await getAuthorReputation('batchrepeatbot');
    expect(rep?.flaggedCount).toBe(3);
    expect(rep?.autoLocalMuted).toBe(true);

    const stagedRepeat = await getStagingQueueItem('batchrepeatbot');
    expect(stagedRepeat?.status).toBe('pending');
    expect(stagedRepeat?.flaggedCount).toBe(3);

    // Terminal 'blocked' status preserved when re-flagged in the same batch
    const stagedBlocked = await getStagingQueueItem('alreadyblocked');
    expect(stagedBlocked?.status).toBe('blocked');

    // Audit entries recorded in exact sequential order: local_mute (b3) -> stage_enqueue (b3) -> stage_enqueue (b4)
    const auditEntries = (await listRecentAuditEntries(10)).reverse();
    expect(auditEntries.map((e) => [e.action, e.handleLower, e.tweetId])).toEqual([
      ['local_mute', 'batchrepeatbot', 'b3'],
      ['stage_enqueue', 'batchrepeatbot', 'b3'],
      ['stage_enqueue', 'alreadyblocked', 'b4'],
    ]);
  });

  it('enforces shared concurrency limits (6 paid, 4 free) across concurrent evaluateTweetsPipeline calls without deadlocking safety bisect', async () => {
    const makePassingResponse = (batch: BuiltDecisionBatch) => {
      const answers: Record<string, DecisionAnswer> = {};
      for (const qKey of Object.keys(batch.keyMap)) {
        answers[qKey] = { type: 'noul', noul: 0.05, confidence: 0.95 };
      }
      return {
        answers,
        usage: {
          totalInputTokens: 100,
          textInputTokens: 100,
          imageInputTokens: 0,
          totalOutputTokens: 0,
        },
      };
    };

    // 1. Paid tier: 4 concurrent calls * 4 tweets = 16 single-tweet units -> peak active MUST stay <= 6
    const paidSettings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-paid-key', apiTier: 'paid' },
    });
    let paidActive = 0;
    let paidMaxActive = 0;
    const paidCaller = vi.fn(async (batch: BuiltDecisionBatch) => {
      paidActive++;
      if (paidActive > paidMaxActive) paidMaxActive = paidActive;
      await new Promise((r) => setTimeout(r, 15));
      paidActive--;
      return makePassingResponse(batch);
    });

    const paidBatches = Array.from({ length: 4 }, (_, b) =>
      Array.from({ length: 4 }, (_, i) => makeTweet(`paid_${b}_${i}`)),
    );
    const paidSummaries = await Promise.all(
      paidBatches.map((tweets) =>
        evaluateTweetsPipeline(tweets, paidSettings, { decisionCaller: paidCaller }),
      ),
    );

    expect(paidCaller).toHaveBeenCalledTimes(16);
    expect(paidMaxActive).toBeLessThanOrEqual(6);
    expect(paidMaxActive).toBe(6);
    expect(paidActive).toBe(0);
    for (const s of paidSummaries) {
      expect(Object.keys(s.results)).toHaveLength(4);
    }

    // 2. Free tier: 4 concurrent calls * 8 tweets = 8 micro-batches -> peak active MUST stay <= 4
    const freeSettings = mergeSettingsPatch(DEFAULT_SETTINGS, {
      api: { geminiApiKey: 'test-free-key', apiTier: 'free' },
    });
    let freeActive = 0;
    let freeMaxActive = 0;
    const freeCaller = vi.fn(async (batch: BuiltDecisionBatch) => {
      freeActive++;
      if (freeActive > freeMaxActive) freeMaxActive = freeActive;
      await new Promise((r) => setTimeout(r, 15));
      freeActive--;
      return makePassingResponse(batch);
    });

    const freeBatches = Array.from({ length: 4 }, (_, b) =>
      Array.from({ length: 8 }, (_, i) => makeTweet(`free_${b}_${i}`)),
    );
    const freeSummaries = await Promise.all(
      freeBatches.map((tweets) =>
        evaluateTweetsPipeline(tweets, freeSettings, { decisionCaller: freeCaller }),
      ),
    );

    expect(freeCaller).toHaveBeenCalledTimes(8);
    expect(freeMaxActive).toBeLessThanOrEqual(4);
    expect(freeMaxActive).toBe(4);
    expect(freeActive).toBe(0);
    for (const s of freeSummaries) {
      expect(Object.keys(s.results)).toHaveLength(8);
    }

    // 3. Concurrent safety-block bisection on Free tier: all 4 slots simultaneously bisect -> zero deadlock, cap <= 4
    let bisectActive = 0;
    let bisectMaxActive = 0;
    const bisectCaller = vi.fn(async (batch: BuiltDecisionBatch) => {
      bisectActive++;
      if (bisectActive > bisectMaxActive) bisectMaxActive = bisectActive;
      await new Promise((r) => setTimeout(r, 10));
      const serialized = JSON.stringify(batch.request.input);
      bisectActive--;
      if (serialized.includes('NSFW_CONCURRENT_TRIGGER')) {
        throw new DecisionApiError({
          message: 'Blocked by safety filter',
          httpStatus: 400,
          errorCode: 'safety',
          isSafetyBlock: true,
        });
      }
      return makePassingResponse(batch);
    });

    const bisectBatches = Array.from({ length: 4 }, (_, b) => [
      makeTweet(`bisect_${b}_0`, { text: 'Clean post 0' }),
      makeTweet(`bisect_${b}_1`, { text: 'NSFW_CONCURRENT_TRIGGER' }),
      makeTweet(`bisect_${b}_2`, { text: 'Clean post 2' }),
      makeTweet(`bisect_${b}_3`, { text: 'Clean post 3' }),
    ]);

    const bisectSummaries = await Promise.all(
      bisectBatches.map((tweets) =>
        evaluateTweetsPipeline(tweets, freeSettings, { decisionCaller: bisectCaller }),
      ),
    );

    expect(bisectMaxActive).toBeLessThanOrEqual(4);
    expect(bisectActive).toBe(0);
    for (let b = 0; b < 4; b++) {
      expect(bisectSummaries[b]!.results[`bisect_${b}_0`]?.source).toBe('gemini_decision');
      expect(bisectSummaries[b]!.results[`bisect_${b}_1`]?.source).toBe('safety_blocked');
      expect(bisectSummaries[b]!.results[`bisect_${b}_2`]?.source).toBe('gemini_decision');
      expect(bisectSummaries[b]!.results[`bisect_${b}_3`]?.source).toBe('gemini_decision');
    }
  });
});
