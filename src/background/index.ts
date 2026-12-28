import { GEMINI_API_CONFIG, XP_ALARMS, XP_STORAGE_KEYS } from '@shared/constants';
import {
  appendAuditEntry,
  clearAllData,
  clearFactChecks,
  clearTweetDecisions,
  getAuthorReputation,
  getDailyUsage,
  getRecentDailyUsage,
  getRecentEvaluations,
  getRecentHiddenEvaluations,
  getTopRepeatOffenders,
  getTweetDecision,
  getTweetDecisionsBatch,
  incrementDailyUsage,
  listRecentAuditEntries,
  listStagingQueue,
  pruneAuditLog,
  pruneExpiredDecisions,
  putAuthorReputation,
  putTweetDecision,
  recordAuthorTrust,
  removeStagingQueueItem,
  updateStagingQueueStatus,
  upsertStagingQueueItem,
} from '@shared/db';
import {
  addHandleToList,
  exportSettingsJson,
  getActionWindowCounts,
  getBatchExecutionState,
  getCircuitBreakerState,
  getSettings,
  importSettingsJson,
  isFilteringActive,
  isFilteringSnoozed,
  normalizeHandle,
  removeHandleFromList,
  saveSettings,
  toPublicSettings,
  updateSettings,
} from '@shared/storage';
import type {
  DashboardSnapshot,
  ExtensionSettings,
  NormalizedTweet,
  RuntimeMessage,
  RuntimeMessageResponseMap,
  RuntimeResponse,
  TweetEvaluationResult,
} from '@shared/types';
import {
  broadcastDashboardDirty,
  cancelBatchExecution,
  executeSingleAction,
  handleBatchTickAlarm,
  handleManagedTabRemoved,
  handleXHttpAlert,
  pauseBatchExecution,
  pushMessageToXTabs,
  refreshActionBadge,
  resetCircuitBreaker,
  resumeBatchExecution,
  startBatchExecution,
} from './block-queue';
import { testApiKey } from './decision-client';
import { runFactCheck } from './fact-check-client';
import { evaluateTweetsPipeline } from './scoring-engine';

// ============================================================================
// XPurify Manifest V3 Background Service Worker
// - Routes all 27 RuntimeMessage IPC contracts
// - Deduplicates in-flight tweet evaluations by tweetId
// - Enforces BYOK API key boundary (never leaks key to x.com content scripts)
// - Manages chrome.alarms (BATCH_NEXT_STEP + CACHE_PRUNE) & toolbar badge
// ============================================================================

const CACHE_PRUNE_PERIOD_MINUTES = 360; // Every 6 hours

/** In-flight single-flight deduplication map keyed by tweetId */
const inFlightEvaluations = new Map<string, Promise<TweetEvaluationResult | undefined>>();

export function resetInFlightEvaluationsForTests(): void {
  inFlightEvaluations.clear();
}

/**
 * Defense-in-depth security boundary:
 * Content scripts running on `https://x.com` / `https://twitter.com` must ONLY access
 * `GET_PUBLIC_SETTINGS` and NEVER read raw `geminiApiKey` or mutate privileged config.
 */
export function isTrustedExtensionSender(sender?: chrome.runtime.MessageSender): boolean {
  if (!sender) return true;
  if (typeof sender.url === 'string' && sender.url.length > 0) {
    return (
      sender.url.startsWith('chrome-extension://') ||
      sender.url.startsWith('moz-extension://')
    );
  }
  // No URL & no tab means extension service/popup context or test harness
  return !sender.tab;
}

async function evaluateTweetsDeduplicated(
  tweets: NormalizedTweet[],
  settings: ExtensionSettings,
): Promise<Record<string, TweetEvaluationResult>> {
  const results: Record<string, TweetEvaluationResult> = {};
  const waitPromises: Array<{ tweetId: string; promise: Promise<TweetEvaluationResult | undefined> }> = [];
  const freshTweets: NormalizedTweet[] = [];
  const seenFresh = new Set<string>();

  for (const tweet of tweets) {
    if (!tweet.tweetId) continue;
    const existing = inFlightEvaluations.get(tweet.tweetId);
    if (existing) {
      waitPromises.push({ tweetId: tweet.tweetId, promise: existing });
    } else if (!seenFresh.has(tweet.tweetId)) {
      seenFresh.add(tweet.tweetId);
      freshTweets.push(tweet);
    }
  }

  let freshPromise: Promise<Record<string, TweetEvaluationResult>> = Promise.resolve({});

  if (freshTweets.length > 0) {
    const resolvers = new Map<string, (res: TweetEvaluationResult | undefined) => void>();
    for (const t of freshTweets) {
      const p = new Promise<TweetEvaluationResult | undefined>((resolve) => {
        resolvers.set(t.tweetId, resolve);
      });
      inFlightEvaluations.set(t.tweetId, p);
    }

    freshPromise = evaluateTweetsPipeline(freshTweets, settings)
      .then(async (summary) => {
        for (const t of freshTweets) {
          resolvers.get(t.tweetId)?.(summary.results[t.tweetId]);
        }
        const dirtyAreas: Array<'stats' | 'evaluations' | 'queue' | 'reputation' | 'audit'> = [
          'stats',
          'evaluations',
        ];
        if (summary.newlyStagedHandles.length > 0) {
          dirtyAreas.push('queue', 'audit');
        }
        if (summary.escalatedHandles.length > 0) {
          dirtyAreas.push('reputation', 'audit');
        }
        broadcastDashboardDirty(dirtyAreas);
        await refreshActionBadge();
        return summary.results;
      })
      .catch((err) => {
        for (const t of freshTweets) {
          resolvers.get(t.tweetId)?.(undefined);
        }
        throw err;
      })
      .finally(() => {
        for (const t of freshTweets) {
          inFlightEvaluations.delete(t.tweetId);
        }
      });
  }

  const [freshResults, awaitedEntries] = await Promise.all([
    freshPromise,
    Promise.all(
      waitPromises.map(async ({ tweetId, promise }) => [tweetId, await promise] as const),
    ),
  ]);

  Object.assign(results, freshResults);
  for (const [tweetId, res] of awaitedEntries) {
    if (res) results[tweetId] = res;
  }

  return results;
}

async function buildDashboardSnapshot(recentLimit = 50): Promise<DashboardSnapshot> {
  const [
    settings,
    todayStats,
    recentStats,
    stagingQueue,
    recentEvaluations,
    recentHidden,
    repeatOffenders,
    auditLog,
    batchStateRaw,
    windowCounts,
    circuitBreaker,
  ] = await Promise.all([
    getSettings(),
    getDailyUsage(),
    getRecentDailyUsage(7),
    listStagingQueue(),
    getRecentEvaluations(recentLimit),
    getRecentHiddenEvaluations(recentLimit),
    getTopRepeatOffenders(30, 2),
    listRecentAuditEntries(recentLimit),
    getBatchExecutionState(),
    getActionWindowCounts(),
    getCircuitBreakerState(),
  ]);

  return {
    settings,
    todayStats,
    recentStats,
    stagingQueue,
    recentEvaluations,
    recentHidden,
    repeatOffenders,
    auditLog,
    batchState: {
      ...batchStateRaw,
      actionsLast15Min: windowCounts.actionsLast15Min,
      actionsToday: windowCounts.actionsToday,
    },
    circuitBreaker,
  };
}

function ok<K extends keyof RuntimeMessageResponseMap>(
  payload: RuntimeMessageResponseMap[K],
): RuntimeResponse<RuntimeMessageResponseMap[K]> {
  return { ok: true, ...payload };
}

function fail(error: string, code?: string): RuntimeResponse<never> {
  return { ok: false, error, code };
}

/**
 * Exhaustive typed router for all `RuntimeMessage` types in `src/shared/types.ts`.
 */
export async function handleRuntimeMessage(
  message: RuntimeMessage,
  sender?: chrome.runtime.MessageSender,
): Promise<RuntimeResponse<Record<string, unknown>>> {
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
    return fail('无效的消息格式', 'invalid_message');
  }

  try {
    switch (message.type) {
      case 'EVALUATE_TWEETS': {
        const settings = await getSettings();
        if (!isFilteringActive(settings)) {
          return ok<'EVALUATE_TWEETS'>({ results: {}, queuedIds: [] });
        }
        const results = await evaluateTweetsDeduplicated(message.tweets ?? [], settings);
        return ok<'EVALUATE_TWEETS'>({ results, queuedIds: [] });
      }

      case 'GET_CACHED_EVALUATIONS': {
        const results = await getTweetDecisionsBatch(message.tweetIds ?? []);
        return ok<'GET_CACHED_EVALUATIONS'>({ results });
      }

      case 'REQUEST_FACT_CHECK': {
        const settings = await getSettings();
        const result = await runFactCheck(message.tweet, settings, {
          forceRefresh: message.forceRefresh,
        });
        broadcastDashboardDirty(['stats']);
        return ok<'REQUEST_FACT_CHECK'>({ result });
      }

      case 'TRUST_AUTHOR': {
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');

        let settings = await addHandleToList('whitelistHandles', handleLower);
        settings = await removeHandleFromList('localMuteHandles', handleLower);
        settings = await removeHandleFromList('unprotectedFollowingHandles', handleLower);

        await recordAuthorTrust({
          handle: message.handle,
          displayName: message.displayName,
          userId: message.userId,
        });
        await updateStagingQueueStatus(handleLower, 'dismissed');
        await appendAuditEntry({
          action: 'trust_whitelist',
          handle: message.handle.replace(/^@+/, ''),
          handleLower,
          userId: message.userId,
          tweetId: message.tweetId,
          method: 'local_only',
          success: true,
          detail: '已加入信任白名单',
        });

        await pushMessageToXTabs({
          type: 'AUTHOR_STATE_CHANGED',
          handleLower,
          state: 'trusted',
        });
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(settings),
        });
        broadcastDashboardDirty(['settings', 'queue', 'reputation', 'audit']);
        await refreshActionBadge();
        if (!isTrustedExtensionSender(sender)) {
          return { ok: true, settings: toPublicSettings(settings) };
        }
        return ok<'TRUST_AUTHOR'>({ settings });
      }

      case 'UNTRUST_AUTHOR': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权移除白名单', 'forbidden');
        }
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');

        const settings = await removeHandleFromList('whitelistHandles', handleLower);
        await appendAuditEntry({
          action: 'untrust_whitelist',
          handle: message.handle.replace(/^@+/, ''),
          handleLower,
          method: 'local_only',
          success: true,
          detail: '已移出信任白名单',
        });

        await pushMessageToXTabs({
          type: 'AUTHOR_STATE_CHANGED',
          handleLower,
          state: 'normal',
        });
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(settings),
        });
        broadcastDashboardDirty(['settings', 'audit']);
        return ok<'UNTRUST_AUTHOR'>({ settings });
      }

      case 'LOCAL_MUTE_AUTHOR': {
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');

        let settings = await addHandleToList('localMuteHandles', handleLower);
        settings = await removeHandleFromList('whitelistHandles', handleLower);
        await updateStagingQueueStatus(handleLower, 'local_muted', { executedAt: Date.now() });
        await appendAuditEntry({
          action: 'local_mute',
          handle: message.handle.replace(/^@+/, ''),
          handleLower,
          userId: message.userId,
          tweetId: message.tweetId,
          method: 'local_only',
          success: true,
          detail: message.reason ?? '手动加入本地静音名单',
        });

        await pushMessageToXTabs({
          type: 'AUTHOR_STATE_CHANGED',
          handleLower,
          state: 'local_muted',
        });
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(settings),
        });
        broadcastDashboardDirty(['settings', 'queue', 'audit']);
        await refreshActionBadge();
        if (!isTrustedExtensionSender(sender)) {
          return { ok: true, settings: toPublicSettings(settings) };
        }
        return ok<'LOCAL_MUTE_AUTHOR'>({ settings });
      }

      case 'LOCAL_UNMUTE_AUTHOR': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权解除本地静音', 'forbidden');
        }
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');

        const settings = await removeHandleFromList('localMuteHandles', handleLower);
        // Also clear repeat-offender autoLocalMuted flag so unmuting takes full effect
        const rep = await getAuthorReputation(handleLower);
        if (rep && rep.autoLocalMuted) {
          await putAuthorReputation({ ...rep, autoLocalMuted: false });
        }

        await appendAuditEntry({
          action: 'local_unmute',
          handle: message.handle.replace(/^@+/, ''),
          handleLower,
          method: 'local_only',
          success: true,
          detail: '已解除本地静音',
        });

        await pushMessageToXTabs({
          type: 'AUTHOR_STATE_CHANGED',
          handleLower,
          state: 'normal',
        });
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(settings),
        });
        broadcastDashboardDirty(['settings', 'reputation', 'audit']);
        return ok<'LOCAL_UNMUTE_AUTHOR'>({ settings });
      }

      case 'STAGE_AUTHOR': {
        const item = await upsertStagingQueueItem(message.item);
        await incrementDailyUsage({ stagedAuthors: 1 });
        await appendAuditEntry({
          action: 'stage_enqueue',
          handle: item.handle,
          handleLower: item.handleLower,
          userId: item.userId,
          tweetId: item.sourceTweetId,
          method: 'local_only',
          success: true,
          detail: item.reason,
        });
        broadcastDashboardDirty(['queue', 'stats', 'audit']);
        await refreshActionBadge();
        return ok<'STAGE_AUTHOR'>({ item });
      }

      case 'DISMISS_STAGED_AUTHOR': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权忽略待拉黑项', 'forbidden');
        }
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');
        await updateStagingQueueStatus(handleLower, 'dismissed');
        await appendAuditEntry({
          action: 'stage_dismiss',
          handle: message.handle.replace(/^@+/, ''),
          handleLower,
          method: 'local_only',
          success: true,
          detail: '用户忽略待拉黑项',
        });
        broadcastDashboardDirty(['queue', 'audit']);
        await refreshActionBadge();
        return ok<'DISMISS_STAGED_AUTHOR'>({ handleLower });
      }

      case 'REMOVE_STAGED_AUTHOR': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权删除待拉黑项', 'forbidden');
        }
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');
        await removeStagingQueueItem(handleLower);
        broadcastDashboardDirty(['queue']);
        await refreshActionBadge();
        return ok<'REMOVE_STAGED_AUTHOR'>({ handleLower });
      }

      case 'EXECUTE_SINGLE_NATIVE_ACTION': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权直接触发原生拉黑/静音操作', 'forbidden');
        }
        const res = await executeSingleAction({
          handle: message.handle,
          actionType: message.actionType,
          sourceTweetId: message.sourceTweetId,
          tabId: message.tabId ?? sender?.tab?.id,
        });
        return ok<'EXECUTE_SINGLE_NATIVE_ACTION'>(res);
      }

      case 'START_BATCH_EXECUTION': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权启动批量拉黑任务', 'forbidden');
        }
        const state = await startBatchExecution({
          handles: message.handles,
          actionType: message.actionType,
        });
        return ok<'START_BATCH_EXECUTION'>({ state });
      }

      case 'PAUSE_BATCH_EXECUTION': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权暂停批量任务', 'forbidden');
        }
        const state = await pauseBatchExecution();
        return ok<'PAUSE_BATCH_EXECUTION'>({ state });
      }

      case 'RESUME_BATCH_EXECUTION': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权恢复批量任务', 'forbidden');
        }
        const state = await resumeBatchExecution();
        return ok<'RESUME_BATCH_EXECUTION'>({ state });
      }

      case 'CANCEL_BATCH_EXECUTION': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权取消批量任务', 'forbidden');
        }
        const state = await cancelBatchExecution();
        return ok<'CANCEL_BATCH_EXECUTION'>({ state });
      }

      case 'REPORT_X_HTTP_ALERT': {
        const circuitBreaker = await handleXHttpAlert({
          status: message.status,
          url: message.url,
          reason: message.reason,
        });
        return ok<'REPORT_X_HTTP_ALERT'>({ circuitBreaker });
      }

      case 'RESET_CIRCUIT_BREAKER': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权解除账号熔断保护', 'forbidden');
        }
        const circuitBreaker = await resetCircuitBreaker();
        return ok<'RESET_CIRCUIT_BREAKER'>({ circuitBreaker });
      }

      case 'GET_DASHBOARD_SNAPSHOT': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('拒绝跨上下文访问敏感控制台数据', 'forbidden');
        }
        const snapshot = await buildDashboardSnapshot(message.recentLimit ?? 50);
        return ok<'GET_DASHBOARD_SNAPSHOT'>({ snapshot });
      }

      case 'GET_SETTINGS': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本仅允许调用 GET_PUBLIC_SETTINGS', 'forbidden');
        }
        const settings = await getSettings();
        return ok<'GET_SETTINGS'>({ settings });
      }

      case 'GET_PUBLIC_SETTINGS': {
        const settings = await getSettings();
        return ok<'GET_PUBLIC_SETTINGS'>({ settings: toPublicSettings(settings) });
      }

      case 'UPDATE_SETTINGS': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权修改全局设置', 'forbidden');
        }
        const settings = await updateSettings(message.patch);
        await syncSnoozeAlarm(settings);
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(settings),
        });
        broadcastDashboardDirty(['settings']);
        await refreshActionBadge();
        return ok<'UPDATE_SETTINGS'>({ settings });
      }

      case 'TEST_API_KEY': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权执行 API Key 测试', 'forbidden');
        }
        const settings = await getSettings();
        const keyToTest =
          typeof message.apiKey === 'string' ? message.apiKey : settings.api.geminiApiKey;
        const modelToTest =
          message.decisionModel && message.decisionModel in GEMINI_API_CONFIG.DECISION_MODELS
            ? message.decisionModel
            : settings.api.decisionModel;
        const result = await testApiKey(keyToTest, {
          model: modelToTest,
          timeoutMs: Math.min(12000, settings.api.requestTimeoutMs),
        });
        return ok<'TEST_API_KEY'>(result);
      }

      case 'CLEAR_CACHE': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权清空缓存', 'forbidden');
        }
        if (message.target === 'decisions') {
          await clearTweetDecisions();
        } else if (message.target === 'fact_checks') {
          await clearFactChecks();
        } else {
          await clearAllData();
          await cancelBatchExecution();
        }
        await pushMessageToXTabs({
          type: 'CACHE_CLEARED_PUSH',
          target: message.target,
        });
        broadcastDashboardDirty(['evaluations', 'stats', 'queue', 'reputation', 'audit', 'batch']);
        await refreshActionBadge();
        return ok<'CLEAR_CACHE'>({ cleared: true });
      }

      case 'OPEN_SIDE_PANEL': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权打开侧边栏', 'forbidden');
        }
        let opened = false;
        if (typeof chrome !== 'undefined' && chrome.sidePanel?.open) {
          let targetTabId = message.tabId ?? sender?.tab?.id;
          if (targetTabId === undefined && chrome.tabs?.query) {
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            targetTabId = activeTab?.id;
          }
          if (typeof targetTabId === 'number') {
            await chrome.sidePanel.open({ tabId: targetTabId });
            opened = true;
          }
        }
        return ok<'OPEN_SIDE_PANEL'>({ opened });
      }

      case 'EXPORT_CONFIG': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权导出配置', 'forbidden');
        }
        const settings = await getSettings();
        const json = exportSettingsJson(settings, Boolean(message.includeApiKey));
        return ok<'EXPORT_CONFIG'>({ json });
      }

      case 'IMPORT_CONFIG': {
        if (!isTrustedExtensionSender(sender)) {
          return fail('内容脚本无权导入配置', 'forbidden');
        }
        const current = await getSettings();
        const imported = importSettingsJson(message.json, current);
        const saved = await saveSettings(imported);
        await syncSnoozeAlarm(saved);
        await pushMessageToXTabs({
          type: 'SETTINGS_UPDATED_PUSH',
          settings: toPublicSettings(saved),
        });
        broadcastDashboardDirty(['settings']);
        await refreshActionBadge();
        return ok<'IMPORT_CONFIG'>({ settings: saved });
      }

      case 'RECORD_TWEET_EXPAND': {
        const existing = await getTweetDecision(message.tweetId);
        if (existing) {
          await putTweetDecision({ ...existing, userExpanded: message.expanded });
          broadcastDashboardDirty(['evaluations']);
        }
        return ok<'RECORD_TWEET_EXPAND'>({
          tweetId: message.tweetId,
          expanded: message.expanded,
        });
      }

      case 'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE': {
        const handleLower = normalizeHandle(message.handle);
        if (!handleLower) return fail('无效的作者用户名', 'invalid_handle');

        const cleanHandle = message.handle.replace(/^@+/, '');
        let settings: ExtensionSettings;

        if (message.unprotect) {
          settings = await addHandleToList('unprotectedFollowingHandles', handleLower);
          settings = await removeHandleFromList('whitelistHandles', handleLower);
          await appendAuditEntry({
            action: 'untrust_whitelist',
            handle: cleanHandle,
            handleLower,
            tweetId: message.tweetId,
            method: 'local_only',
            success: true,
            detail: '已对该关注账号开启净化（移出自动关注保护）',
          });
          await pushMessageToXTabs({
            type: 'SETTINGS_UPDATED_PUSH',
            settings: toPublicSettings(settings),
          });
          await pushMessageToXTabs({
            type: 'AUTHOR_STATE_CHANGED',
            handleLower,
            state: 'normal',
          });
        } else {
          settings = await removeHandleFromList('unprotectedFollowingHandles', handleLower);
          await appendAuditEntry({
            action: 'trust_whitelist',
            handle: cleanHandle,
            handleLower,
            tweetId: message.tweetId,
            method: 'local_only',
            success: true,
            detail: '已恢复对该关注账号的自动保护',
          });
          await pushMessageToXTabs({
            type: 'SETTINGS_UPDATED_PUSH',
            settings: toPublicSettings(settings),
          });
          await pushMessageToXTabs({
            type: 'AUTHOR_STATE_CHANGED',
            handleLower,
            state: 'trusted',
          });
        }

        broadcastDashboardDirty(['settings', 'audit']);
        return ok<'TOGGLE_FOLLOWING_PROTECTION_OVERRIDE'>({
          settings: isTrustedExtensionSender(sender) ? settings : toPublicSettings(settings),
          unprotected: message.unprotect,
        });
      }

      default: {
        const exhaustive: never = message;
        return fail(`未知消息类型: ${String((exhaustive as { type?: unknown })?.type)}`, 'unknown');
      }
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), 'runtime_error');
  }
}

export async function syncSnoozeAlarm(
  settings: Pick<ExtensionSettings, 'enabled' | 'snoozeUntil'>,
  nowMs = Date.now(),
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms) return;
  try {
    if (isFilteringSnoozed(settings, nowMs) && typeof settings.snoozeUntil === 'number') {
      chrome.alarms.create(XP_ALARMS.SNOOZE_RESUME, { when: settings.snoozeUntil });
    } else if (chrome.alarms.clear) {
      await chrome.alarms.clear(XP_ALARMS.SNOOZE_RESUME);
    }
  } catch {
    // ignore alarm scheduling errors in restricted environments
  }
}

export async function handleSnoozeResumeAlarm(nowMs = Date.now()): Promise<ExtensionSettings> {
  const current = await getSettings(nowMs);
  if (
    isFilteringSnoozed(current, nowMs) &&
    typeof current.snoozeUntil === 'number' &&
    current.snoozeUntil - nowMs > 1000
  ) {
    // User extended snooze or alarm fired slightly early; reschedule instead of resuming.
    await syncSnoozeAlarm(current, nowMs);
    return current;
  }

  const next =
    current.snoozeUntil !== undefined
      ? await updateSettings({ snoozeUntil: 0 })
      : current;

  await syncSnoozeAlarm(next, nowMs);
  await pushMessageToXTabs({
    type: 'SETTINGS_UPDATED_PUSH',
    settings: toPublicSettings(next),
  });
  broadcastDashboardDirty(['settings']);
  await refreshActionBadge(nowMs);
  return next;
}

export async function reconcileSnoozeState(nowMs = Date.now()): Promise<ExtensionSettings> {
  let hadStoredSnooze = false;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const rawData = await chrome.storage.local.get(XP_STORAGE_KEYS.SETTINGS);
      const rawSettings = rawData[XP_STORAGE_KEYS.SETTINGS] as
        | { snoozeUntil?: unknown }
        | undefined;
      if (
        rawSettings &&
        typeof rawSettings.snoozeUntil === 'number' &&
        Number.isFinite(rawSettings.snoozeUntil) &&
        rawSettings.snoozeUntil > 0
      ) {
        hadStoredSnooze = true;
      }
    } catch {
      // ignore pre-check errors
    }
  }

  const settings = await getSettings(nowMs);
  await syncSnoozeAlarm(settings, nowMs);

  if (hadStoredSnooze && settings.snoozeUntil === undefined) {
    await pushMessageToXTabs({
      type: 'SETTINGS_UPDATED_PUSH',
      settings: toPublicSettings(settings),
    });
    broadcastDashboardDirty(['settings']);
  }

  return settings;
}

export async function runCacheMaintenance(): Promise<void> {
  const settings = await getSettings();
  const ttlMs = Math.max(1, settings.api.cacheTtlHours) * 3600 * 1000;
  await pruneExpiredDecisions(ttlMs);
  await pruneAuditLog(500);
}

async function ensureMaintenanceAlarm(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.create) return;
  try {
    chrome.alarms.create(XP_ALARMS.CACHE_PRUNE, {
      delayInMinutes: 15,
      periodInMinutes: CACHE_PRUNE_PERIOD_MINUTES,
    });
  } catch {
    // ignore
  }
}

export function registerServiceWorkerListeners(): void {
  if (typeof chrome === 'undefined') return;

  if (chrome.runtime?.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
      void reconcileSnoozeState()
        .then(() => ensureMaintenanceAlarm())
        .then(() => refreshActionBadge());

      if (chrome.sidePanel?.setPanelBehavior) {
        void chrome.sidePanel
          .setPanelBehavior({ openPanelOnActionClick: false })
          .catch(() => undefined);
      }
    });
  }

  if (chrome.runtime?.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      void reconcileSnoozeState()
        .then(() => ensureMaintenanceAlarm())
        .then(() => refreshActionBadge());
    });
  }

  if (chrome.alarms?.onAlarm) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === XP_ALARMS.BATCH_NEXT_STEP) {
        void handleBatchTickAlarm();
      } else if (alarm.name === XP_ALARMS.CACHE_PRUNE) {
        void runCacheMaintenance();
      } else if (alarm.name === XP_ALARMS.SNOOZE_RESUME) {
        void handleSnoozeResumeAlarm();
      }
    });
  }

  if (chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      handleManagedTabRemoved(tabId);
    });
  }

  if (chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(
      (message: RuntimeMessage, sender, sendResponse) => {
        void handleRuntimeMessage(message, sender).then(sendResponse);
        return true;
      },
    );
  }
}

// Auto-register listeners when loaded as the MV3 Service Worker
registerServiceWorkerListeners();
