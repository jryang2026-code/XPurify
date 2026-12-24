// ============================================================================
// XPurify ISOLATED-World Content Script Controller
// Coordinates MAIN <-> ISOLATED bridge handshake, GraphQL store, DOM tracker,
// debounced viewport batching to Background SW, non-destructive UI rendering,
// inline Fact-Check cards, and authentic DOM block/mute execution.
// ============================================================================

import { DEFAULT_SETTINGS } from '@shared/constants';
import { normalizeHandle, toPublicSettings } from '@shared/storage';
import {
  isAllowedXAlertUrl,
  sanitizeAlertReason,
  validateBridgedTweetBatch,
} from '@shared/validation';
import {
  XP_BRIDGE_CHANNEL,
  type BackgroundToContentMessage,
  type MainWorldBridgeMessage,
  type NormalizedTweet,
  type ParentTweetContext,
  type PublicExtensionSettings,
  type RuntimeMessage,
  type RuntimeMessageResponseMap,
  type RuntimeResponse,
  type TweetContext,
  type TweetEvaluationResult,
} from '@shared/types';
import { executeDomAction } from './dom-blocker';
import {
  TweetDomTracker,
  extractSsrFocalTweetContext,
  extractTweetFromDom,
  getFocalStatusId,
  getFocalStatusInfo,
  mergeGraphQLAndDom,
  type TrackedTweetCell,
} from './dom-extractor';
import {
  applyXThemeClass,
  clearAllUi,
  clearCellUi,
  renderTweetCell,
  type FactCheckCardState,
  type TweetUiCallbacks,
} from './ui-renderer';

const MAX_GQL_CACHE = 1500;
const MAX_DECISIONS_CACHE = 2000;
const BATCH_DEBOUNCE_MS = 150;
const MAX_HOME_BATCH_SIZE = 5;
const MAX_REPLY_BATCH_SIZE = 8;
const MAX_CONCURRENT_EVAL_BATCHES = 4;

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    } else {
      break;
    }
  }
}

function closeBridgePort(port: MessagePort | null | undefined): void {
  if (!port) return;
  port.onmessage = null;
  try {
    port.close();
  } catch {
    // ignore
  }
}

export function isContextScannable(
  context: TweetContext,
  settings: PublicExtensionSettings,
): boolean {
  if (!settings.enabled) return false;
  switch (context) {
    case 'for_you':
      return settings.filter.scope.scanForYou;
    case 'replies':
      return settings.filter.scope.scanReplies;
    case 'following':
      return settings.filter.scope.scanFollowing;
    case 'search':
      return settings.filter.scope.scanSearch;
    default:
      return false;
  }
}

async function sendRuntimeMessage<T extends RuntimeMessage['type']>(
  msg: Extract<RuntimeMessage, { type: T }>,
): Promise<RuntimeResponse<RuntimeMessageResponseMap[T]>> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return { ok: false, error: 'chrome.runtime unavailable' };
  }
  try {
    const resp = (await chrome.runtime.sendMessage(msg)) as
      | RuntimeResponse<RuntimeMessageResponseMap[T]>
      | undefined;
    if (!resp) {
      return { ok: false, error: 'Empty response from background service worker' };
    }
    return resp;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export class XPurifyContentController {
  private readonly doc: Document;
  private readonly win: Window;

  private settings: PublicExtensionSettings = toPublicSettings(DEFAULT_SETTINGS);
  private bridgeConnected = false;
  private bridgePort: MessagePort | null = null;
  private pendingBridgePorts: MessagePort[] = [];
  private handshakeTimers: number[] = [];
  private tracker: TweetDomTracker | null = null;
  private themeObserver: MutationObserver | null = null;

  private gqlTweets = new Map<string, NormalizedTweet>();
  private resolvedTweets = new Map<string, NormalizedTweet>();
  private decisions = new Map<string, TweetEvaluationResult>();
  private factChecks = new Map<string, FactCheckCardState>();
  private expandedTweets = new Set<string>();
  private stagedHandles = new Set<string>();
  private inFlightIds = new Set<string>();
  private pendingQueue = new Map<string, NormalizedTweet>();
  private focalTweetByStatusId = new Map<string, ParentTweetContext>();
  private batchTimer: number | null = null;
  private started = false;

  private readonly boundRuntimeMessage: (
    message: BackgroundToContentMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => boolean | void;

  constructor(doc: Document = document, win: Window = window) {
    this.doc = doc;
    this.win = win;

    this.boundRuntimeMessage = (message, _sender, sendResponse) =>
      this.handleRuntimeMessage(message, sendResponse);
  }

  public start(): void {
    if (this.started) return;
    this.started = true;

    // 1. Initiate one-time MessageChannel port handshake with MAIN-world hook
    this.initiateBridgeHandshake();

    // 2. Register Background SW push/command listener
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener(this.boundRuntimeMessage);
    }

    // 3. Apply X theme & watch body theme changes
    const initTheme = (): void => {
      applyXThemeClass(this.doc);
      if (this.doc.body) {
        this.themeObserver = new MutationObserver(() => {
          applyXThemeClass(this.doc);
        });
        this.themeObserver.observe(this.doc.body, {
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }
    };
    if (this.doc.body) {
      initTheme();
    } else {
      this.doc.addEventListener('DOMContentLoaded', initTheme, { once: true });
    }

    // 4. Start DOM virtualization tracker
    this.tracker = new TweetDomTracker(
      {
        onTweetMounted: (entry) => this.handleTweetMounted(entry),
        onCellRecycled: (cell, _article, _prevId, _nextId) => {
          clearCellUi(cell);
        },
        onTweetVisible: (entry) => this.handleTweetVisible(entry),
        onContextChange: (nextCtx) => this.handleContextChange(nextCtx),
      },
      this.doc,
      this.win,
    );
    this.tracker.start();

    // 5. Fetch initial sanitized public settings (strictly strips API key)
    void this.loadPublicSettings();
  }

  public stop(): void {
    if (!this.started) return;
    this.started = false;

    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.removeListener(this.boundRuntimeMessage);
    }
    for (const timer of this.handshakeTimers) {
      this.win.clearTimeout(timer);
    }
    this.handshakeTimers = [];

    closeBridgePort(this.bridgePort);
    this.bridgePort = null;
    for (const port of this.pendingBridgePorts) {
      closeBridgePort(port);
    }
    this.pendingBridgePorts = [];
    this.bridgeConnected = false;

    if (this.batchTimer !== null) {
      this.win.clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }

    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.tracker?.stop();
    this.tracker = null;
    clearAllUi(this.doc);
  }

  private initiateBridgeHandshake(): void {
    const MessageChannelCtor =
      (this.win as Window & { MessageChannel?: typeof MessageChannel }).MessageChannel ??
      globalThis.MessageChannel;
    if (typeof MessageChannelCtor !== 'function') return;

    const sendHello = (): void => {
      if (this.bridgeConnected || !this.started) return;
      const origin = this.win.location?.origin;
      const targetOrigin = origin && origin !== 'null' ? origin : '*';
      const channel = new MessageChannelCtor();
      const localPort = channel.port1;
      localPort.onmessage = (event: MessageEvent) => this.handleBridgePortMessage(localPort, event);
      localPort.start?.();
      this.pendingBridgePorts.push(localPort);

      const msg: MainWorldBridgeMessage = {
        channel: XP_BRIDGE_CHANNEL,
        type: 'XP_BRIDGE_HELLO',
        ack: false,
      };
      this.win.postMessage(msg, targetOrigin, [channel.port2]);
    };

    sendHello();
    for (const delay of [80, 300, 1000]) {
      const id = this.win.setTimeout(sendHello, delay);
      this.handshakeTimers.push(id);
    }
  }

  private async loadPublicSettings(): Promise<void> {
    const resp = await sendRuntimeMessage({ type: 'GET_PUBLIC_SETTINGS' });
    if (resp.ok && resp.settings) {
      this.applySettingsUpdate(resp.settings);
    }
  }

  private applySettingsUpdate(nextSettings: PublicExtensionSettings): void {
    const prevEnabled = this.settings.enabled;
    const prevHasApiKey = this.settings.api.hasApiKey;
    this.settings = nextSettings;

    const currentCtx = this.tracker?.getContext() ?? 'unknown';
    if (!nextSettings.enabled || !isContextScannable(currentCtx, nextSettings)) {
      clearAllUi(this.doc);
      this.pendingQueue.clear();
      return;
    }

    // Re-scan DOM in case tweets mounted while extension was paused or before settings arrived
    this.tracker?.scanNow();

    const becameEnabled = !prevEnabled && nextSettings.enabled;
    const keyBecameReady = !prevHasApiKey && nextSettings.api.hasApiKey;

    // Re-render all currently mounted cells (e.g. displayMode changed, re-enabled, or API key added)
    const mounted = this.tracker?.getMountedCells() ?? [];
    for (const entry of mounted) {
      this.renderMountedEntry(entry);
      if (becameEnabled || keyBecameReady || !this.decisions.has(entry.tweetId)) {
        if (entry.isVisible) {
          this.enqueueForEvaluation(entry);
        }
      }
    }
  }

  private handleBridgePortMessage(port: MessagePort, event: MessageEvent): void {
    if (this.bridgeConnected && port !== this.bridgePort) {
      closeBridgePort(port);
      return;
    }

    const data = event.data as Partial<MainWorldBridgeMessage> | null;
    if (!data || data.channel !== XP_BRIDGE_CHANNEL) return;

    if (data.type === 'XP_BRIDGE_HELLO') {
      // Only treat MAIN hook's explicit ack: true reply as handshake completion
      if (data.ack !== true) return;
      if (!this.bridgeConnected) {
        this.bridgeConnected = true;
        this.bridgePort = port;
        for (const t of this.handshakeTimers) {
          this.win.clearTimeout(t);
        }
        this.handshakeTimers = [];
        for (const pending of this.pendingBridgePorts) {
          if (pending !== port) {
            closeBridgePort(pending);
          }
        }
        this.pendingBridgePorts = [];
      }
      return;
    }

    if (data.type === 'XP_X_HTTP_ALERT') {
      if (
        typeof data.status !== 'number' ||
        !Number.isInteger(data.status) ||
        data.status < 100 ||
        data.status > 599
      ) {
        return;
      }
      if (!isAllowedXAlertUrl(data.url)) return;

      void sendRuntimeMessage({
        type: 'REPORT_X_HTTP_ALERT',
        status: data.status,
        url: data.url,
        reason: sanitizeAlertReason(data.reason || `X HTTP ${data.status}`),
      });
      return;
    }

    if (data.type === 'XP_GQL_TWEETS' && Array.isArray(data.tweets)) {
      const validTweets = validateBridgedTweetBatch(data.tweets);
      if (validTweets.length > 0) {
        this.ingestGraphQLTweets(validTweets);
      }
    }
  }

  private ingestGraphQLTweets(tweets: NormalizedTweet[]): void {
    const focalId = getFocalStatusId(this.win.location);

    for (const tweet of tweets) {
      setBoundedMap(this.gqlTweets, tweet.tweetId, tweet, MAX_GQL_CACHE);

      if (focalId && tweet.tweetId === focalId) {
        this.focalTweetByStatusId.set(focalId, {
          tweetId: tweet.tweetId,
          authorHandle: tweet.author.handle,
          authorDisplayName: tweet.author.displayName,
          authorUserId: tweet.author.userId || undefined,
          text: tweet.text,
          createdAt: tweet.createdAt,
          createdAtMs: tweet.createdAtMs,
          media: tweet.media.length > 0 ? tweet.media : undefined,
          expandedUrls: tweet.expandedUrls.length > 0 ? tweet.expandedUrls : undefined,
        });
      }

      // If this tweet is already mounted in DOM, refresh its merged model & evaluate if needed
      const mounted = this.tracker?.findMountedByTweetId(tweet.tweetId);
      if (mounted) {
        this.resolveTweetModel(mounted);
        this.renderMountedEntry(mounted);
        if (mounted.isVisible && !this.decisions.has(tweet.tweetId)) {
          this.enqueueForEvaluation(mounted);
        }
      }
    }
  }

  private handleContextChange(nextContext: TweetContext): void {
    this.pendingQueue.clear();
    if (!isContextScannable(nextContext, this.settings)) {
      clearAllUi(this.doc);
      return;
    }
    this.tracker?.scanNow();
  }

  private makeLocalPromotedAdEvaluation(tweet: NormalizedTweet): TweetEvaluationResult {
    return {
      tweetId: tweet.tweetId,
      authorHandle: tweet.author.handle,
      authorHandleLower: tweet.author.handleLower,
      authorDisplayName: tweet.author.displayName,
      authorUserId: tweet.author.userId || undefined,
      tweetSnippet: tweet.text.slice(0, 140),
      tweetText: tweet.text.slice(0, 500),
      context: tweet.context,
      action: 'collapse',
      source: 'promoted_ad',
      primaryReason: '推广广告',
      scores: [],
      evaluatedAt: Date.now(),
    };
  }

  private resolveTweetModel(entry: TrackedTweetCell): NormalizedTweet | null {
    const context = this.tracker?.getContext() ?? 'unknown';
    const focalInfo = getFocalStatusInfo(this.win.location);
    const focalId = focalInfo?.tweetId ?? null;
    const focalAuthorHandle = focalInfo?.authorHandle || null;
    const gqlTweet = this.gqlTweets.get(entry.tweetId);
    const domTweet = extractTweetFromDom(
      entry.cell,
      context,
      focalId,
      Date.now(),
      focalAuthorHandle,
    );

    // Populate SSR focal tweet context on TweetDetail immediately from <main> article + main h1
    // so 100% of Page-1 replies carry parentTweet and activate reply_batch!
    const existingFocal = focalId ? this.focalTweetByStatusId.get(focalId) : undefined;
    if (context === 'replies' && focalId && (!existingFocal || !existingFocal.text)) {
      const ssrFocal = extractSsrFocalTweetContext(this.doc, this.win.location);
      if (ssrFocal && (ssrFocal.text || !existingFocal)) {
        this.focalTweetByStatusId.set(focalId, ssrFocal);
      }
    }

    // Cache focal tweet from mounted cell if still absent
    if (focalId && entry.tweetId === focalId && !this.focalTweetByStatusId.has(focalId)) {
      const src = gqlTweet ?? domTweet;
      if (src) {
        this.focalTweetByStatusId.set(focalId, {
          tweetId: src.tweetId,
          authorHandle: src.author.handle,
          authorDisplayName: src.author.displayName,
          authorUserId: src.author.userId || undefined,
          text: src.text,
          createdAt: src.createdAt,
          createdAtMs: src.createdAtMs,
          media: src.media.length > 0 ? src.media : undefined,
          expandedUrls: src.expandedUrls.length > 0 ? src.expandedUrls : undefined,
        });
      }
    }

    const focalContext = focalId ? this.focalTweetByStatusId.get(focalId) : undefined;
    const merged = mergeGraphQLAndDom(
      gqlTweet,
      domTweet,
      context,
      focalContext,
      focalAuthorHandle,
    );
    if (merged) {
      setBoundedMap(this.resolvedTweets, entry.tweetId, merged, MAX_GQL_CACHE);
    }
    return merged;
  }

  private handleTweetMounted(entry: TrackedTweetCell): void {
    const context = this.tracker?.getContext() ?? 'unknown';
    if (!isContextScannable(context, this.settings)) {
      clearCellUi(entry.cell);
      return;
    }

    this.resolveTweetModel(entry);
    this.renderMountedEntry(entry);
  }

  private handleTweetVisible(entry: TrackedTweetCell): void {
    const context = this.tracker?.getContext() ?? 'unknown';
    if (!isContextScannable(context, this.settings)) return;

    this.resolveTweetModel(entry);
    if (this.decisions.has(entry.tweetId)) {
      this.renderMountedEntry(entry);
      return;
    }
    this.enqueueForEvaluation(entry);
  }

  private enqueueForEvaluation(entry: TrackedTweetCell): void {
    if (this.decisions.has(entry.tweetId) || this.inFlightIds.has(entry.tweetId)) return;

    const context = this.tracker?.getContext() ?? 'unknown';
    if (!isContextScannable(context, this.settings)) return;

    const tweet = this.resolvedTweets.get(entry.tweetId) ?? this.resolveTweetModel(entry);
    if (!tweet) return;

    // Promoted Ads: NEVER send to Gemini ($0 cost) and NEVER stage for Block!
    if (tweet.isPromoted) {
      this.renderMountedEntry(entry);
      return;
    }

    // On TweetDetail, never hide/evaluate the focal root tweet as a reply unless it's not protected
    const focalId = getFocalStatusId(this.win.location);
    if (context === 'replies' && focalId && tweet.tweetId === focalId && this.settings.filter.scope.protectThreadOp) {
      return;
    }

    this.pendingQueue.set(tweet.tweetId, tweet);
    this.scheduleBatchFlush();
  }

  private scheduleBatchFlush(): void {
    if (this.batchTimer !== null) return;
    this.batchTimer = this.win.setTimeout(() => {
      this.batchTimer = null;
      void this.flushPendingBatch();
    }, BATCH_DEBOUNCE_MS);
  }

  private async flushPendingBatch(): Promise<void> {
    if (this.pendingQueue.size === 0) return;

    const context = this.tracker?.getContext() ?? 'unknown';
    if (!isContextScannable(context, this.settings)) {
      this.pendingQueue.clear();
      return;
    }

    // Group replies vs non-replies cleanly so TweetDetail evaluates root + replies together
    const allQueued = Array.from(this.pendingQueue.values());
    this.pendingQueue.clear();

    const replies: NormalizedTweet[] = [];
    const others: NormalizedTweet[] = [];
    for (const t of allQueued) {
      if (this.decisions.has(t.tweetId) || this.inFlightIds.has(t.tweetId)) continue;
      if (t.context === 'replies') {
        replies.push(t);
      } else {
        others.push(t);
      }
    }

    const batches: NormalizedTweet[][] = [];
    for (let i = 0; i < replies.length; i += MAX_REPLY_BATCH_SIZE) {
      batches.push(replies.slice(i, i + MAX_REPLY_BATCH_SIZE));
    }
    const homeChunkSize = this.settings.api.apiTier === 'free' ? MAX_HOME_BATCH_SIZE : 4;
    for (let i = 0; i < others.length; i += homeChunkSize) {
      batches.push(others.slice(i, i + homeChunkSize));
    }

    if (batches.length === 0) return;

    // Mark all queued batch tweet IDs as in-flight before dispatching any IPC message
    // so overlapping scrolls cannot re-enqueue or duplicate batches waiting in the pool.
    for (const batch of batches) {
      for (const t of batch) this.inFlightIds.add(t.tweetId);
    }

    let nextBatchIndex = 0;
    const workerCount = Math.min(MAX_CONCURRENT_EVAL_BATCHES, batches.length);

    const runWorker = async (): Promise<void> => {
      while (nextBatchIndex < batches.length) {
        const batch = batches[nextBatchIndex++];
        if (!batch) continue;

        try {
          const resp = await sendRuntimeMessage({
            type: 'EVALUATE_TWEETS',
            tweets: batch,
            priority: 'viewport',
          });

          if (resp.ok && resp.results) {
            this.applyEvaluationResults(Object.values(resp.results));
          }
        } finally {
          for (const t of batch) this.inFlightIds.delete(t.tweetId);
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    } finally {
      for (const batch of batches) {
        for (const t of batch) this.inFlightIds.delete(t.tweetId);
      }
    }
  }

  private applyEvaluationResults(results: TweetEvaluationResult[]): void {
    for (const result of results) {
      // Never cache transient error_fallback results permanently so tweets retry cleanly
      // once the user adds an API key or a transient error clears.
      if (result.source !== 'error_fallback') {
        setBoundedMap(this.decisions, result.tweetId, result, MAX_DECISIONS_CACHE);
      }
      if (result.userExpanded) {
        this.expandedTweets.add(result.tweetId);
      }
      if (result.action === 'stage_block') {
        this.stagedHandles.add(result.authorHandleLower);
      }
      const mounted = this.tracker?.findMountedByTweetId(result.tweetId);
      if (mounted) {
        this.renderMountedEntry(mounted);
      }
    }
  }

  private createUiCallbacks(): TweetUiCallbacks {
    return {
      onToggleExpand: (tweetId, expanded) => {
        if (expanded) {
          this.expandedTweets.add(tweetId);
        } else {
          this.expandedTweets.delete(tweetId);
        }
        const mounted = this.tracker?.findMountedByTweetId(tweetId);
        if (mounted) this.renderMountedEntry(mounted);
        void sendRuntimeMessage({ type: 'RECORD_TWEET_EXPAND', tweetId, expanded });
      },

      onTrustAuthor: (tweet) => {
        this.applyAuthorStateChange(tweet.author.handleLower, 'trusted');
        void sendRuntimeMessage({
          type: 'TRUST_AUTHOR',
          handle: tweet.author.handle,
          displayName: tweet.author.displayName,
          userId: tweet.author.userId || undefined,
          tweetId: tweet.tweetId,
        });
      },

      onLocalMuteAuthor: (tweet) => {
        this.applyAuthorStateChange(tweet.author.handleLower, 'local_muted');
        void sendRuntimeMessage({
          type: 'LOCAL_MUTE_AUTHOR',
          handle: tweet.author.handle,
          displayName: tweet.author.displayName,
          userId: tweet.author.userId || undefined,
          tweetId: tweet.tweetId,
          reason: '手动本地屏蔽',
        });
      },

      onStageAuthor: (tweet, evaluation) => {
        this.stagedHandles.add(tweet.author.handleLower);
        const mounted = this.tracker?.findMountedByTweetId(tweet.tweetId);
        if (mounted) this.renderMountedEntry(mounted);

        void sendRuntimeMessage({
          type: 'STAGE_AUTHOR',
          item: {
            handle: tweet.author.handle,
            displayName: tweet.author.displayName,
            userId: tweet.author.userId || undefined,
            avatarUrl: tweet.author.avatarUrl,
            reason: evaluation?.primaryReason || '手动加入待拉黑队列',
            dimensionId: evaluation?.primaryDimensionId,
            confidence: evaluation?.primaryProbability ?? 0.9,
            sourceTweetId: tweet.tweetId,
            sourceTweetSnippet: tweet.text.slice(0, 180),
            flaggedCount: 1,
          },
        });
      },

      onFactCheck: (tweet, forceRefresh = false) => {
        void this.runFactCheck(tweet, forceRefresh);
      },

      onDismissFactCheck: (tweetId) => {
        this.factChecks.delete(tweetId);
        const mounted = this.tracker?.findMountedByTweetId(tweetId);
        if (mounted) this.renderMountedEntry(mounted);
      },

      onToggleFollowingOverride: (tweet, unprotect) => {
        const norm = tweet.author.handleLower;
        const currentList = this.settings.filter.unprotectedFollowingHandles;
        if (unprotect && !currentList.includes(norm)) {
          this.settings = {
            ...this.settings,
            filter: {
              ...this.settings.filter,
              unprotectedFollowingHandles: [...currentList, norm],
              whitelistHandles: this.settings.filter.whitelistHandles.filter((h) => h !== norm),
            },
          };
        } else if (!unprotect) {
          this.settings = {
            ...this.settings,
            filter: {
              ...this.settings.filter,
              unprotectedFollowingHandles: currentList.filter((h) => h !== norm),
            },
          };
        }

        // Await background storage persistence BEFORE triggering re-evaluation so
        // EVALUATE_TWEETS never races ahead of chrome.storage.local update.
        void (async () => {
          await sendRuntimeMessage({
            type: 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE',
            handle: tweet.author.handle,
            unprotect,
            tweetId: tweet.tweetId,
          });
          this.applyAuthorStateChange(norm, unprotect ? 'normal' : 'trusted');
        })();
      },
    };
  }

  private async runFactCheck(tweet: NormalizedTweet, forceRefresh: boolean): Promise<void> {
    this.factChecks.set(tweet.tweetId, { status: 'loading' });
    const mountedStart = this.tracker?.findMountedByTweetId(tweet.tweetId);
    if (mountedStart) this.renderMountedEntry(mountedStart);

    const resp = await sendRuntimeMessage({
      type: 'REQUEST_FACT_CHECK',
      tweet,
      forceRefresh,
    });

    if (resp.ok && resp.result) {
      if (resp.result.errorMessage) {
        this.factChecks.set(tweet.tweetId, {
          status: 'error',
          errorMessage: resp.result.summaryZh || resp.result.errorMessage,
        });
      } else {
        this.factChecks.set(tweet.tweetId, {
          status: 'loaded',
          result: resp.result,
        });
      }
    } else {
      this.factChecks.set(tweet.tweetId, {
        status: 'error',
        errorMessage: !resp.ok ? resp.error : '联网核查返回异常',
      });
    }

    const mountedEnd = this.tracker?.findMountedByTweetId(tweet.tweetId);
    if (mountedEnd) this.renderMountedEntry(mountedEnd);
  }

  private renderMountedEntry(entry: TrackedTweetCell): void {
    const context = this.tracker?.getContext() ?? 'unknown';
    if (!isContextScannable(context, this.settings)) {
      clearCellUi(entry.cell);
      return;
    }

    const tweet = this.resolvedTweets.get(entry.tweetId) ?? this.resolveTweetModel(entry);
    if (!tweet) return;

    // Promoted Ads: zero-cost local collapse when enabled, or leave untouched when disabled
    if (tweet.isPromoted) {
      if (!this.settings.filter.scope.hidePromotedAds) {
        clearCellUi(entry.cell);
        return;
      }
      const adEval = this.makeLocalPromotedAdEvaluation(tweet);
      const expanded = this.expandedTweets.has(entry.tweetId);
      renderTweetCell({
        cell: entry.cell,
        article: entry.article,
        tweet,
        evaluation: adEval,
        displayMode: this.settings.filter.displayMode,
        expanded,
        calmPillStyle: this.settings.filter.calmPillStyle,
        callbacks: this.createUiCallbacks(),
      });
      return;
    }

    const evaluation = this.decisions.get(entry.tweetId);
    const expanded = this.expandedTweets.has(entry.tweetId);
    const factCheckState = this.factChecks.get(entry.tweetId);
    const isAutoProtectedFollowing =
      tweet.author.viewerFollowing &&
      this.settings.filter.scope.protectFollowing &&
      !this.settings.filter.unprotectedFollowingHandles.includes(tweet.author.handleLower) &&
      !this.settings.filter.whitelistHandles.includes(tweet.author.handleLower);

    renderTweetCell({
      cell: entry.cell,
      article: entry.article,
      tweet,
      evaluation,
      displayMode: this.settings.filter.displayMode,
      expanded,
      calmPillStyle: this.settings.filter.calmPillStyle,
      isAutoProtectedFollowing,
      stagedHandles: this.stagedHandles,
      factCheckState,
      callbacks: this.createUiCallbacks(),
    });
  }

  private applyAuthorStateChange(
    handleLower: string,
    state: 'trusted' | 'local_muted' | 'blocked' | 'muted' | 'normal',
  ): void {
    const norm = normalizeHandle(handleLower);
    if (!norm) return;

    if (state === 'trusted' || state === 'normal') {
      this.stagedHandles.delete(norm);
    }

    // Update cached evaluations for this author
    for (const [tweetId, evalRes] of this.decisions) {
      if (evalRes.authorHandleLower !== norm) continue;
      if (state === 'trusted') {
        this.decisions.set(tweetId, {
          ...evalRes,
          action: 'keep',
          source: 'whitelist',
          primaryReason: undefined,
        });
      } else if (state === 'local_muted' || state === 'blocked' || state === 'muted') {
        this.decisions.set(tweetId, {
          ...evalRes,
          action: 'collapse',
          source: 'local_mute',
          primaryReason:
            state === 'blocked'
              ? '已拉黑作者'
              : state === 'muted'
                ? '已静音作者'
                : '本地屏蔽',
        });
      } else if (state === 'normal') {
        this.decisions.delete(tweetId);
      }
    }

    // Also update mounted cells whose author matches even if not yet evaluated
    for (const entry of this.tracker?.getMountedCells() ?? []) {
      const tweet = this.resolvedTweets.get(entry.tweetId);
      if (!tweet || tweet.author.handleLower !== norm) continue;

      if (
        (state === 'local_muted' || state === 'blocked' || state === 'muted') &&
        !this.decisions.has(entry.tweetId)
      ) {
        setBoundedMap(
          this.decisions,
          entry.tweetId,
          {
            tweetId: entry.tweetId,
            authorHandle: tweet.author.handle,
            authorHandleLower: norm,
            authorDisplayName: tweet.author.displayName,
            authorUserId: tweet.author.userId || undefined,
            tweetSnippet: tweet.text.slice(0, 140),
            context: tweet.context,
            action: 'collapse',
            source: 'local_mute',
            primaryReason:
              state === 'blocked'
                ? '已拉黑作者'
                : state === 'muted'
                  ? '已静音作者'
                  : '本地屏蔽',
            scores: [],
            evaluatedAt: Date.now(),
          },
          MAX_DECISIONS_CACHE,
        );
      }
      this.renderMountedEntry(entry);
      if (state === 'normal' && entry.isVisible) {
        this.enqueueForEvaluation(entry);
      }
    }
  }

  private handleCacheCleared(target: 'decisions' | 'fact_checks' | 'all'): void {
    const clearDecisions = target === 'decisions' || target === 'all';
    const clearFactChecks = target === 'fact_checks' || target === 'all';

    if (clearDecisions) {
      this.decisions.clear();
      this.expandedTweets.clear();
      this.pendingQueue.clear();
    }
    if (clearFactChecks) {
      this.factChecks.clear();
    }
    if (target === 'all') {
      this.stagedHandles.clear();
    }

    const currentCtx = this.tracker?.getContext() ?? 'unknown';
    const scannable = isContextScannable(currentCtx, this.settings);

    for (const entry of this.tracker?.getMountedCells() ?? []) {
      if (!scannable) {
        clearCellUi(entry.cell);
        continue;
      }
      this.renderMountedEntry(entry);
      if (clearDecisions && entry.isVisible) {
        this.enqueueForEvaluation(entry);
      }
    }
  }

  private scrollToTweet(tweetId: string): boolean {
    const mounted = this.tracker?.findMountedByTweetId(tweetId);
    let targetCell = mounted?.cell ?? null;

    if (!targetCell) {
      const link = this.doc.querySelector<HTMLAnchorElement>(`a[href*="/status/${tweetId}"]`);
      targetCell =
        link?.closest<HTMLElement>('div[data-testid="cellInnerDiv"], div[role="article"]') ?? null;
    }

    if (!targetCell) return false;

    try {
      targetCell.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      targetCell.scrollIntoView();
    }

    targetCell.classList.add('xp-scroll-highlight');
    const cellRef = targetCell;
    this.win.setTimeout(() => {
      cellRef.classList.remove('xp-scroll-highlight');
    }, 2200);
    return true;
  }

  private handleRuntimeMessage(
    message: BackgroundToContentMessage,
    sendResponse: (response?: unknown) => void,
  ): boolean | void {
    if (!message || typeof message !== 'object') return;

    switch (message.type) {
      case 'EVALUATION_RESULTS_PUSH':
        this.applyEvaluationResults(message.results);
        sendResponse({ ok: true });
        return;

      case 'SETTINGS_UPDATED_PUSH':
        this.applySettingsUpdate(message.settings);
        sendResponse({ ok: true });
        return;

      case 'AUTHOR_STATE_CHANGED':
        this.applyAuthorStateChange(message.handleLower, message.state);
        sendResponse({ ok: true });
        return;

      case 'CACHE_CLEARED_PUSH':
        this.handleCacheCleared(message.target);
        sendResponse({ ok: true });
        return;

      case 'SCROLL_TO_TWEET': {
        const found = this.scrollToTweet(message.tweetId);
        sendResponse({ ok: found });
        return;
      }

      case 'EXECUTE_DOM_ACTION':
        void executeDomAction(
          {
            action: message.action,
            handle: message.handle,
            tweetId: message.tweetId,
            mode: message.mode,
          },
          this.doc,
          this.win.location,
        )
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              executed: false,
              method: message.mode === 'visible_tweet' ? 'dom_visible' : 'dom_helper_tab',
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        return true; // Keep message channel open for async response
    }
  }
}

// Auto-boot in Chrome extension content script context unless disabled in unit tests
const globalFlags = globalThis as unknown as Record<string, unknown>;
const isVitestEnv =
  typeof process !== 'undefined' &&
  typeof process.env === 'object' &&
  process.env !== null &&
  Boolean(process.env.VITEST);
if (typeof window !== 'undefined' && !globalFlags.__XPURIFY_TEST_NO_AUTO_INSTALL__ && !isVitestEnv) {
  const controller = new XPurifyContentController(document, window);
  controller.start();
}
