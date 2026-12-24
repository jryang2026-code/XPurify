import {
  decodeSnowflakeTimestampMs,
  extractOperationName,
  normalizeUserResult,
  parseGraphQLResponse,
  parseUserByScreenNameResponse,
} from '@content/graphql-parser';
import { installMainHook } from '@content/main-hook';
import { type MainWorldBridgeMessage, XP_BRIDGE_CHANNEL } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FIXED_NOW_MS = Date.parse('2026-12-14T12:00:00Z');

describe('graphql-parser', () => {
  it('extracts watched operation names from rotating GraphQL query hashes', () => {
    expect(
      extractOperationName(
        'https://x.com/i/api/graphql/AbCd1234EfGh/HomeTimeline?variables=%7B%7D',
      ),
    ).toBe('HomeTimeline');
    expect(
      extractOperationName('https://api.x.com/graphql/ZzYyXx99/HomeTimeline?variables=%7B%7D'),
    ).toBe('HomeTimeline');
    expect(
      extractOperationName('https://x.com/i/api/graphql/XyZ9876/TweetDetail?variables=%7B%7D'),
    ).toBe('TweetDetail');
    expect(extractOperationName('https://x.com/i/api/graphql/q123/HomeLatestTimeline')).toBe(
      'HomeLatestTimeline',
    );
    expect(extractOperationName('https://x.com/i/api/graphql/q999/UnknownOp')).toBeNull();
  });

  it('normalizes Nov 2026 modular user schema (no .legacy object)', () => {
    const modularUser = {
      __typename: 'User',
      rest_id: '10001',
      is_blue_verified: true,
      core: {
        screen_name: 'MakerDev',
        name: 'Maker Dev',
        created_at: 'Mon Dec 14 12:00:00 +0000 2020',
      },
      avatar: {
        image_url: 'https://pbs.twimg.com/profile_images/maker_dev.jpg',
      },
      profile_bio: {
        description: 'Building OpenCleaner, FastTerm, NoteApp.',
      },
      relationship_counts: {
        followers: 85000,
        following: 420,
      },
      tweet_counts: {
        tweets: 3200,
      },
      verification: {
        verified: false,
      },
      relationship_perspectives: {
        following: true,
        followed_by: false,
        blocking: false,
        muting: false,
      },
    };

    const author = normalizeUserResult(modularUser, FIXED_NOW_MS);
    expect(author).not.toBeNull();
    expect(author?.userId).toBe('10001');
    expect(author?.handle).toBe('MakerDev');
    expect(author?.handleLower).toBe('makerdev');
    expect(author?.displayName).toBe('Maker Dev');
    expect(author?.avatarUrl).toBe('https://pbs.twimg.com/profile_images/maker_dev.jpg');
    expect(author?.bio).toContain('OpenCleaner');
    expect(author?.followersCount).toBe(85000);
    expect(author?.followingCount).toBe(420);
    expect(author?.tweetCount).toBe(3200);
    expect(author?.isBlueVerified).toBe(true);
    expect(author?.viewerFollowing).toBe(true);
    expect(author?.viewerFollowedBy).toBe(false);
    expect(author?.accountAgeDays).toBeGreaterThan(2000);
  });

  it('falls back cleanly to legacy user.legacy.* schema', () => {
    const legacyUser = {
      __typename: 'User',
      rest_id: '20002',
      is_blue_verified: false,
      legacy: {
        screen_name: 'eng_lead',
        name: 'Alex Chen',
        created_at: 'Wed Dec 14 12:00:00 +0000 2016',
        profile_image_url_https: 'https://pbs.twimg.com/profile_images/eng_lead.png',
        description: 'Engineering & dev-toolkit',
        followers_count: 61000,
        friends_count: 900,
        statuses_count: 5400,
        verified: true,
        following: true,
        followed_by: true,
        blocking: false,
        muting: false,
      },
    };

    const author = normalizeUserResult(legacyUser, FIXED_NOW_MS);
    expect(author).not.toBeNull();
    expect(author?.handle).toBe('eng_lead');
    expect(author?.handleLower).toBe('eng_lead');
    expect(author?.displayName).toBe('Alex Chen');
    expect(author?.followersCount).toBe(61000);
    expect(author?.followingCount).toBe(900);
    expect(author?.tweetCount).toBe(5400);
    expect(author?.isLegacyVerified).toBe(true);
    expect(author?.viewerFollowing).toBe(true);
    expect(author?.viewerFollowedBy).toBe(true);
  });

  it('parses HomeTimeline with TweetWithVisibilityResults, note_tweet, quoted tweet, and video poster media', () => {
    const homePayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-555001',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      feedbackInfo: { feedbackMetadata: 'fb_meta_001' },
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'TweetWithVisibilityResults',
                            tweet: {
                              __typename: 'Tweet',
                              rest_id: '555001',
                              views: { count: '48210' },
                              core: {
                                user_results: {
                                  result: {
                                    __typename: 'User',
                                    rest_id: '9001',
                                    is_blue_verified: true,
                                    core: {
                                      screen_name: 'HypeAccount',
                                      name: 'AI Hype Daily',
                                      created_at: 'Fri Nov 14 12:00:00 +0000 2026',
                                    },
                                    relationship_counts: { followers: 1200, following: 4000 },
                                  },
                                },
                              },
                              note_tweet: {
                                note_tweet_results: {
                                  result: {
                                    text: 'BREAKING!! Full untruncated X Premium long-form hype claim running 1000B model at 240fps on a potato!',
                                    entity_set: {
                                      urls: [{ expanded_url: 'https://github.com/example/demo' }],
                                      hashtags: [{ text: 'AI' }],
                                    },
                                  },
                                },
                              },
                              quoted_status_result: {
                                result: {
                                  __typename: 'Tweet',
                                  rest_id: '444000',
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: '8001',
                                        core: { screen_name: 'OriginalAuthor', name: 'Origin' },
                                      },
                                    },
                                  },
                                  legacy: {
                                    full_text: 'Original paper released 14 months ago.',
                                    created_at: 'Tue Oct 14 12:00:00 +0000 2025',
                                  },
                                },
                              },
                              legacy: {
                                full_text: 'BREAKING!! Truncated preview...',
                                created_at: 'Mon Dec 14 11:00:00 +0000 2026',
                                reply_count: 50,
                                retweet_count: 120,
                                favorite_count: 890,
                                quote_count: 14,
                                bookmark_count: 310,
                                lang: 'en',
                                extended_entities: {
                                  media: [
                                    {
                                      id_str: 'm1',
                                      type: 'photo',
                                      media_url_https: 'https://pbs.twimg.com/media/abc.png',
                                      ext_alt_text: 'benchmark screenshot',
                                      original_info: { width: 1200, height: 675 },
                                    },
                                    {
                                      id_str: 'm2',
                                      type: 'video',
                                      media_url_https:
                                        'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/vid.jpg',
                                    },
                                  ],
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: 'promoted-tweet-999999',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        promotedMetadata: { impressionId: 'ad_1' },
                        tweet_results: {
                          result: { rest_id: '999999', legacy: { full_text: 'Sponsored ad' } },
                        },
                      },
                    },
                  },
                  {
                    entryId: 'tweet-tombstone',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        tweet_results: {
                          result: { __typename: 'TweetTombstone' },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const parsed = parseGraphQLResponse('HomeTimeline', homePayload, FIXED_NOW_MS);
    expect(parsed.context).toBe('for_you');
    expect(parsed.tweets).toHaveLength(1);

    const t = parsed.tweets[0]!;
    expect(t.tweetId).toBe('555001');
    expect(t.text).toContain('Full untruncated X Premium long-form hype claim');
    expect(t.feedbackMetadata).toBe('fb_meta_001');
    expect(t.expandedUrls).toContain('https://github.com/example/demo');
    expect(t.hashtags).toContain('AI');
    expect(t.media).toHaveLength(2);
    expect(t.media[0]).toMatchObject({ kind: 'photo', mimeType: 'image/png' });
    expect(t.media[1]).toMatchObject({ kind: 'video_poster', mimeType: 'image/jpeg' });
    expect(t.isQuote).toBe(true);
    expect(t.quotedTweet?.tweetId).toBe('444000');
    expect(t.quotedTweet?.authorHandle).toBe('OriginalAuthor');
    expect(t.metrics?.viewCount).toBe(48210);
    expect(t.author.accountAgeDays).toBe(30);
  });

  it('unwraps TweetDetail TimelineTimelineModule replies, attaches parentTweet, marks OP, and computes replyLatencySec', () => {
    const detailPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: 'tweet-700001',
                  content: {
                    entryType: 'TimelineTimelineItem',
                    itemContent: {
                      tweetDisplayType: 'Tweet',
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '700001',
                          core: {
                            user_results: {
                              result: {
                                rest_id: '101',
                                is_blue_verified: true,
                                core: { screen_name: 'MakerDev', name: 'Maker Dev' },
                              },
                            },
                          },
                          legacy: {
                            full_text: 'Just shipped OpenCleaner v2.1 with 40% faster disk scan.',
                            created_at: 'Mon Dec 14 10:00:00 +0000 2026',
                            conversation_id_str: '700001',
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: 'conversationthread-700002',
                  content: {
                    entryType: 'TimelineTimelineModule',
                    items: [
                      {
                        entryId: 'conversationthread-700002-tweet-700002',
                        item: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '700002',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '999',
                                      is_blue_verified: true,
                                      core: {
                                        screen_name: 'ReplyGuyBot99',
                                        name: 'Growth Hacker',
                                      },
                                    },
                                  },
                                },
                                legacy: {
                                  full_text: 'Spot on! This changes everything. Truly inspiring!',
                                  created_at: 'Mon Dec 14 10:00:09 +0000 2026',
                                  conversation_id_str: '700001',
                                  in_reply_to_status_id_str: '700001',
                                  in_reply_to_screen_name: 'MakerDev',
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    };

    const parsed = parseGraphQLResponse('TweetDetail', detailPayload, FIXED_NOW_MS);
    expect(parsed.context).toBe('replies');
    expect(parsed.tweets).toHaveLength(2);

    const root = parsed.tweets.find((t) => t.tweetId === '700001')!;
    const reply = parsed.tweets.find((t) => t.tweetId === '700002')!;

    expect(root.isThreadOp).toBe(true);
    expect(reply.isReply).toBe(true);
    expect(reply.isThreadOp).toBeUndefined();
    expect(reply.parentTweet?.tweetId).toBe('700001');
    expect(reply.parentTweet?.authorHandle).toBe('MakerDev');
    expect(reply.replyLatencySec).toBe(9);
  });

  it('parses live 2026 api.x.com HomeTimeline snake_case/modular schema (details, media_entities2, counts, quoted_tweet_results, entry_id, content.content)', () => {
    const live2026Payload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                __typename: 'TimelineAddEntries',
                entries: [
                  {
                    entry_id: 'tweet-2026001',
                    content: {
                      __typename: 'TimelineTimelineItem',
                      feedback_info: { feedback_metadata: 'fb_2026_meta' },
                      content: {
                        display_type: 'Tweet',
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2026001',
                            views: { count: '91234' },
                            core: {
                              user_results: {
                                result: {
                                  __typename: 'User',
                                  rest_id: '7777',
                                  is_blue_verified: true,
                                  is_following: true,
                                  core: {
                                    screen_name: 'MakerDev',
                                    name: 'Maker Dev',
                                    created_at: 'Mon Dec 14 12:00:00 +0000 2020',
                                  },
                                  relationship_counts: { followers: 92000, following: 400 },
                                },
                              },
                            },
                            details: {
                              full_text: 'Released FastTerm v1.8 with lower GPU memory footprint.',
                              created_at_ms: Date.parse('2026-12-14T11:15:00.000Z'),
                              lang: 'en',
                              hashtag_entities: [{ text: 'Rust' }, { tag: 'OpenSource' }],
                            },
                            media_entities2: [
                              {
                                id_str: 'm2026_1',
                                type: 'photo',
                                media_url_https: 'https://pbs.twimg.com/media/fastterm2026.webp',
                                original_info: { width: 1600, height: 900 },
                              },
                              {
                                id_str: 'm2026_2',
                                type: 'video',
                                media_url_https:
                                  'https://pbs.twimg.com/ext_tw_video_thumb/2026/img/demo.jpg',
                              },
                            ],
                            url_entities: [{ expanded_url: 'https://github.com/example/fastterm' }],
                            counts: {
                              reply_count: 18,
                              retweet_count: 64,
                              favorite_count: 520,
                              quote_count: 9,
                              bookmark_count: 210,
                            },
                            quoted_tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '2025999',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '3333',
                                      core: { screen_name: 'eng_lead', name: 'Alex' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: 'Benchmarks with reproducible harness > vibes.',
                                  created_at_ms: Date.parse('2026-12-14T10:00:00.000Z'),
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entry_id: 'tweet-2026002-rt',
                    content: {
                      __typename: 'TimelineTimelineItem',
                      content: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2026002',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '111',
                                  core: { screen_name: 'Retweeter', name: 'RT' },
                                },
                              },
                            },
                            retweeted_tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '2026003',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '222',
                                      core: { screen_name: 'InnerBuilder', name: 'Inner' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: 'Unwrapped 2026 retweet target.',
                                  created_at_ms: Date.parse('2026-12-14T09:00:00.000Z'),
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const parsed = parseGraphQLResponse('HomeTimeline', live2026Payload, FIXED_NOW_MS);
    expect(parsed.context).toBe('for_you');
    expect(parsed.tweets).toHaveLength(2);

    const first = parsed.tweets[0]!;
    expect(first.tweetId).toBe('2026001');
    expect(first.text).toContain('FastTerm v1.8');
    expect(first.createdAtMs).toBe(Date.parse('2026-12-14T11:15:00.000Z'));
    expect(first.createdAt).toBe('2026-12-14T11:15:00.000Z');
    expect(first.author.viewerFollowing).toBe(true);
    expect(first.feedbackMetadata).toBe('fb_2026_meta');
    expect(first.media).toHaveLength(2);
    expect(first.media[0]).toMatchObject({ kind: 'photo', mimeType: 'image/webp' });
    expect(first.media[1]).toMatchObject({ kind: 'video_poster' });
    expect(first.expandedUrls).toContain('https://github.com/example/fastterm');
    expect(first.hashtags).toEqual(['Rust', 'OpenSource']);
    expect(first.metrics).toMatchObject({
      replyCount: 18,
      retweetCount: 64,
      likeCount: 520,
      quoteCount: 9,
      bookmarkCount: 210,
      viewCount: 91234,
    });
    expect(first.isQuote).toBe(true);
    expect(first.quotedTweet?.tweetId).toBe('2025999');
    expect(first.quotedTweet?.authorHandle).toBe('eng_lead');
    expect(first.quotedTweet?.text).toContain('Benchmarks');

    const rt = parsed.tweets[1]!;
    expect(rt.tweetId).toBe('2026003');
    expect(rt.isRetweet).toBe(true);
    expect(rt.retweetedByHandle).toBe('Retweeter');
    expect(rt.author.handle).toBe('InnerBuilder');
    expect(rt.text).toBe('Unwrapped 2026 retweet target.');
  });

  it('decodes Snowflake timestamps for tweets and restores 100% accountAgeDays for post-2016 and pre-2016 users', () => {
    // Known Snowflake: ((ms - 1288834974657) << 22)
    const targetMs = Date.parse('2025-12-14T12:00:00.000Z');
    const snowflakeId = String((BigInt(targetMs) - 1288834974657n) << 22n);

    expect(decodeSnowflakeTimestampMs(snowflakeId)).toBe(targetMs);
    expect(decodeSnowflakeTimestampMs('12345')).toBeUndefined();

    // Post-2016 Snowflake user with NO created_at field (as stripped on live 2026 X)
    const snowflakeUser = normalizeUserResult(
      {
        __typename: 'User',
        rest_id: snowflakeId,
        is_blue_verified: true,
        core: { screen_name: 'SnowUser', name: 'Snow' },
      },
      FIXED_NOW_MS,
    );
    expect(snowflakeUser?.accountAgeDays).toBe(365);
    expect(snowflakeUser?.createdAt).toBe('2025-12-14T12:00:00.000Z');

    // Pre-2016 / early-2016 legacy numeric user IDs (< 10^12, incl. 10-digit IDs > 2^32) -> veteran 3650 days
    const veteranUser = normalizeUserResult(
      {
        __typename: 'User',
        rest_id: '12345678',
        is_blue_verified: false,
        core: { screen_name: 'OgDev', name: 'OG' },
      },
      FIXED_NOW_MS,
    );
    expect(veteranUser?.accountAgeDays).toBe(3650);

    const early2016User = normalizeUserResult(
      {
        __typename: 'User',
        rest_id: '4794778578',
        is_blue_verified: false,
        core: { screen_name: 'early_user_16', name: 'Early 2016' },
      },
      FIXED_NOW_MS,
    );
    expect(early2016User?.accountAgeDays).toBe(3650);
  });

  it('prevents paginated TweetDetail focalTweet hijack and never clamps negative reply latency to 0s', () => {
    const tNewer = Date.parse('2026-12-14T11:30:00.000Z');
    const tOlder = Date.parse('2026-12-14T10:00:00.000Z');
    const idNewer = String((BigInt(tNewer) - 1288834974657n) << 22n);
    const idOlder = String((BigInt(tOlder) - 1288834974657n) << 22n);

    // Page-2 paginated TweetDetail omits focal root tweet (only conversationthread modules)
    const page2Payload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  entry_id: 'conversationthread-1',
                  content: {
                    __typename: 'TimelineTimelineModule',
                    items: [
                      {
                        entry_id: `conversationthread-1-tweet-${idNewer}`,
                        item: {
                          content: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: idNewer,
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '5001',
                                      core: { screen_name: 'RandomStranger1', name: 'S1' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: 'Just a page-2 reply.',
                                  conversation_id_str: '999999999999999999',
                                  in_reply_to_status_id_str: '999999999999999999',
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
                {
                  entry_id: 'conversationthread-2',
                  content: {
                    __typename: 'TimelineTimelineModule',
                    items: [
                      {
                        entry_id: `conversationthread-2-tweet-${idOlder}`,
                        item: {
                          content: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: idOlder,
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '5002',
                                      core: { screen_name: 'NormalHuman2', name: 'H2' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: 'Earlier Flappy Bird joke reply!',
                                  conversation_id_str: '999999999999999999',
                                  // Even if linked to a newer tweet, negative delta MUST remain undefined (never 0s!)
                                  in_reply_to_status_id_str: idNewer,
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    };

    const parsed = parseGraphQLResponse('TweetDetail', page2Payload, FIXED_NOW_MS);
    expect(parsed.tweets).toHaveLength(2);

    const first = parsed.tweets[0]!;
    const second = parsed.tweets[1]!;
    // RandomStranger1 must NOT be hijacked as focalTweet / Thread OP
    expect(first.isThreadOp).toBeUndefined();
    expect(first.createdAtMs).toBe(tNewer);
    // Negative delta (tOlder - tNewer < 0) must NOT clamp to 0s!
    expect(second.replyLatencySec).toBeUndefined();
  });

  it('unwraps 2026 plural legacy.retweeted_status_results independently (never inheriting retweeter viewerFollowing) and flags promoted ads + repliedByOp', () => {
    const rtAndAdPayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                __typename: 'TimelineAddEntries',
                entries: [
                  {
                    entry_id: 'tweet-rt-plural',
                    content: {
                      __typename: 'TimelineTimelineItem',
                      content: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '888001',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '100',
                                  is_following: true,
                                  core: { screen_name: 'FollowedFriend', name: 'Friend' },
                                },
                              },
                            },
                            legacy: {
                              full_text: 'RT @UnfollowedHype: ...',
                              retweeted_status_results: {
                                result: {
                                  __typename: 'Tweet',
                                  rest_id: '888002',
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: '200',
                                        is_following: false,
                                        core: { screen_name: 'UnfollowedHype', name: 'Hype' },
                                      },
                                    },
                                  },
                                  details: {
                                    full_text: 'Original untranslated tweet text!',
                                    created_at_ms: Date.parse('2026-12-14T10:00:00.000Z'),
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entry_id: 'promoted-tweet-777001',
                    content: {
                      __typename: 'TimelineTimelineItem',
                      content: {
                        promoted_metadata: { impression_id: 'ad_xyz' },
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '777001',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '300',
                                  core: { screen_name: 'ExampleSponsor', name: 'Example Sponsor' },
                                },
                              },
                            },
                            details: {
                              full_text: 'Promoted newsletter ad',
                              created_at_ms: Date.parse('2026-12-14T11:00:00.000Z'),
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const parsedHome = parseGraphQLResponse('HomeTimeline', rtAndAdPayload, FIXED_NOW_MS);
    expect(parsedHome.tweets).toHaveLength(2);

    const unwrappedRt = parsedHome.tweets[0]!;
    expect(unwrappedRt.tweetId).toBe('888002');
    expect(unwrappedRt.isRetweet).toBe(true);
    expect(unwrappedRt.retweetedByHandle).toBe('FollowedFriend');
    expect(unwrappedRt.author.handle).toBe('UnfollowedHype');
    // Independent judgment: NEVER inherit FollowedFriend's viewerFollowing=true!
    expect(unwrappedRt.author.viewerFollowing).toBe(false);
    expect(unwrappedRt.text).toBe('Original untranslated tweet text!');

    const ad = parsedHome.tweets[1]!;
    expect(ad.tweetId).toBe('777001');
    expect(ad.isPromoted).toBe(true);

    // Module repliedByOp detection in TweetDetail
    const opReplyPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  entry_id: 'tweet-600001',
                  content: {
                    __typename: 'TimelineTimelineItem',
                    content: {
                      display_type: 'Tweet',
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '600001',
                          core: {
                            user_results: {
                              result: {
                                rest_id: '10',
                                core: { screen_name: 'MakerDev', name: 'Maker Dev' },
                              },
                            },
                          },
                          details: {
                            full_text: 'Launched NoteApp!',
                            created_at_ms: Date.parse('2026-12-14T10:00:00.000Z'),
                            conversation_id_str: '600001',
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entry_id: 'conversationthread-600002',
                  content: {
                    __typename: 'TimelineTimelineModule',
                    items: [
                      {
                        entry_id: 'conversationthread-600002-tweet-600002',
                        item: {
                          content: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '600002',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '20',
                                      core: { screen_name: 'happy_user', name: 'Customer' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: '买了，谢谢推荐！',
                                  created_at_ms: Date.parse('2026-12-14T10:05:00.000Z'),
                                  conversation_id_str: '600001',
                                  in_reply_to_status_id_str: '600001',
                                },
                              },
                            },
                          },
                        },
                      },
                      {
                        entry_id: 'conversationthread-600002-tweet-600003',
                        item: {
                          content: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '600003',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '10',
                                      core: { screen_name: 'MakerDev', name: 'Maker Dev' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: '感谢支持！',
                                  created_at_ms: Date.parse('2026-12-14T10:06:00.000Z'),
                                  conversation_id_str: '600001',
                                  in_reply_to_status_id_str: '600002',
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    };

    const parsedThread = parseGraphQLResponse('TweetDetail', opReplyPayload, FIXED_NOW_MS);
    const customer = parsedThread.tweets.find((t) => t.tweetId === '600002')!;
    const opReply = parsedThread.tweets.find((t) => t.tweetId === '600003')!;
    expect(customer.repliedByOp).toBe(true);
    expect(opReply.isThreadOp).toBe(true);
  });

  it('parses UserByScreenName payload', () => {
    const author = parseUserByScreenNameResponse(
      {
        data: {
          user: {
            result: {
              __typename: 'User',
              rest_id: '42',
              is_blue_verified: true,
              core: { screen_name: 'eng_lead', name: 'Alex' },
              relationship_perspectives: { following: true },
            },
          },
        },
      },
      FIXED_NOW_MS,
    );
    expect(author?.handleLower).toBe('eng_lead');
    expect(author?.viewerFollowing).toBe(true);
  });
});

describe('main-hook network interception & buffering', () => {
  let teardown: (() => void) | null = null;
  let originalFetch: typeof window.fetch;

  beforeEach(() => {
    originalFetch = window.fetch;
  });

  afterEach(() => {
    teardown?.();
    teardown = null;
    window.fetch = originalFetch;
  });

  it('buffers early HomeTimeline fetch responses and replays upon XP_BRIDGE_HELLO handshake, and emits 429 HTTP alerts', async () => {
    const sampleHome = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-888',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '888',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '77',
                                  core: { screen_name: 'early_user', name: 'Early' },
                                },
                              },
                            },
                            legacy: {
                              full_text: 'Captured before ISOLATED handshake!',
                              created_at: 'Mon Dec 14 11:30:00 +0000 2026',
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('blocks/create.json')) {
        return new Response(JSON.stringify({ errors: [{ code: 88, message: 'Rate limit' }] }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(sampleHome), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    window.fetch = mockFetch as unknown as typeof window.fetch;
    teardown = installMainHook(window);

    // 1. Trigger live 2026 api.x.com HomeTimeline BEFORE handshake -> should be buffered
    await window.fetch('https://api.x.com/graphql/hash123/HomeTimeline?variables={}');
    // 2. Trigger 429 on block endpoint -> should be buffered as HTTP alert
    await window.fetch('https://api.x.com/1.1/blocks/create.json', { method: 'POST' });

    // Wait for async clone().json() microtasks
    await new Promise((r) => setTimeout(r, 25));

    const received: MainWorldBridgeMessage[] = [];
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as MainWorldBridgeMessage | undefined;
      if (d?.channel === XP_BRIDGE_CHANNEL) {
        received.push(d);
      }
    };
    window.addEventListener('message', onMsg);

    // 3. Perform handshake from ISOLATED side (ack: false)
    const nonce = 'test-nonce-123';
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { channel: XP_BRIDGE_CHANNEL, nonce, type: 'XP_BRIDGE_HELLO', ack: false },
        source: window,
        origin: window.location.origin,
      }),
    );

    await new Promise((r) => setTimeout(r, 25));
    window.removeEventListener('message', onMsg);

    const ack = received.find(
      (m) => m.type === 'XP_BRIDGE_HELLO' && m.nonce === nonce && m.ack === true,
    );
    const gqlBatch = received.find((m) => m.type === 'XP_GQL_TWEETS' && m.nonce === nonce);
    const alert = received.find((m) => m.type === 'XP_X_HTTP_ALERT' && m.nonce === nonce);

    expect(ack).toBeDefined();
    expect(gqlBatch && gqlBatch.type === 'XP_GQL_TWEETS' ? gqlBatch.tweets[0]?.tweetId : null).toBe(
      '888',
    );
    expect(alert && alert.type === 'XP_X_HTTP_ALERT' ? alert.status : null).toBe(429);
  });

  it('intercepts XMLHttpRequest GraphQL responses and streams them after handshake', async () => {
    const origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function stubSend(this: XMLHttpRequest): void {
      // No-op underlying network call in jsdom
    };

    try {
      teardown = installMainHook(window);

      const received: MainWorldBridgeMessage[] = [];
      const onMsg = (e: MessageEvent): void => {
        const d = e.data as MainWorldBridgeMessage | undefined;
        if (d?.channel === XP_BRIDGE_CHANNEL) received.push(d);
      };
      window.addEventListener('message', onMsg);

      const nonce = 'xhr-nonce-456';
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { channel: XP_BRIDGE_CHANNEL, nonce, type: 'XP_BRIDGE_HELLO' },
          source: window,
          origin: window.location.origin,
        }),
      );

      const xhrPayload = {
        data: {
          threaded_conversation_with_injections_v2: {
            instructions: [
              {
                type: 'TimelineAddToModule',
                moduleItems: [
                  {
                    entryId: 'mod-tweet-444',
                    item: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '444',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '55',
                                  core: { screen_name: 'xhr_bot', name: 'XHR Bot' },
                                },
                              },
                            },
                            legacy: {
                              full_text: 'Great point! Spot on!',
                              created_at: 'Mon Dec 14 11:45:00 +0000 2026',
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'https://x.com/i/api/graphql/xyz789/TweetDetail?variables={}');
      Object.defineProperty(xhr, 'status', { value: 200, configurable: true });
      Object.defineProperty(xhr, 'responseType', { value: '', configurable: true });
      Object.defineProperty(xhr, 'responseText', {
        value: JSON.stringify(xhrPayload),
        configurable: true,
      });
      xhr.send();
      xhr.dispatchEvent(new Event('load'));

      await new Promise((r) => setTimeout(r, 25));
      window.removeEventListener('message', onMsg);

      const batch = received.find((m) => m.type === 'XP_GQL_TWEETS' && m.nonce === nonce);
      expect(batch && batch.type === 'XP_GQL_TWEETS' ? batch.operationName : null).toBe(
        'TweetDetail',
      );
      expect(batch && batch.type === 'XP_GQL_TWEETS' ? batch.tweets[0]?.tweetId : null).toBe('444');
    } finally {
      teardown?.();
      teardown = null;
      XMLHttpRequest.prototype.send = origXhrSend;
    }
  });

  it('drops non-allowlisted media_url_https and media_url values during GraphQL extraction', () => {
    const payload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-777001',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '777001',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '7001',
                                  core: { screen_name: 'tester', name: 'Tester' },
                                },
                              },
                            },
                            legacy: {
                              full_text: 'Testing media allowlist',
                              created_at: 'Mon Dec 14 11:00:00 +0000 2026',
                              extended_entities: {
                                media: [
                                  {
                                    id_str: 'bad1',
                                    type: 'photo',
                                    media_url_https: 'http://127.0.0.1:8080/healthz',
                                  },
                                  {
                                    id_str: 'bad2',
                                    type: 'photo',
                                    media_url_https: 'https://x.com/i/api/graphql/secret',
                                  },
                                  {
                                    id_str: 'bad3',
                                    type: 'photo',
                                    media_url_https:
                                      'https://example.com/?pbs.twimg.com/media/spoof.jpg',
                                  },
                                  {
                                    id_str: 'bad4',
                                    type: 'photo',
                                    media_url: 'http://pbs.twimg.com/media/insecure.jpg',
                                  },
                                  {
                                    id_str: 'good1',
                                    type: 'photo',
                                    media_url_https: 'https://pbs.twimg.com/media/valid.png',
                                  },
                                  {
                                    id_str: 'good2',
                                    type: 'video',
                                    media_url_https:
                                      'https://video.twimg.com/ext_tw_video_thumb/1/poster.jpg',
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const parsed = parseGraphQLResponse('HomeTimeline', payload, FIXED_NOW_MS);
    expect(parsed.tweets).toHaveLength(1);
    expect(parsed.tweets[0]?.media.map((m) => m.url)).toEqual([
      'https://pbs.twimg.com/media/valid.png',
      'https://video.twimg.com/ext_tw_video_thumb/1/poster.jpg',
    ]);
  });
});
