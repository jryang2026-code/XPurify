import { DEFAULT_BATCH_EXECUTION_STATE, XP_ALARMS } from '@shared/constants';
import {
  appendAuditEntry,
  getStagingQueueItem,
  incrementDailyUsage,
  listStagingQueue,
  updateStagingQueueStatus,
} from '@shared/db';
import {
  addHandleToList,
  getActionWindowCounts,
  getBatchExecutionState,
  getCircuitBreakerState,
  getSettings,
  isCircuitBreakerActive,
  normalizeHandle,
  recordNativeActionTimestamp,
  removeHandleFromList,
  setBatchExecutionState,
  setCircuitBreakerState,
  toPublicSettings,
} from '@shared/storage';
import {
  isAllowedXAlertUrl,
  sanitizeAlertReason,
} from '@shared/validation';
import type {
  ActionExecutionMethod,
  BackgroundBroadcastEvent,
  BackgroundToContentMessage,
  BatchExecutionState,
  CircuitBreakerState,
  DashboardDirtyArea,
  DomActionResponse,
  NativeActionPreference,
  StagingQueueItem,
} from '@shared/types';

// ============================================================================
// Safe Paced Block/Mute Controller & Circuit Breaker
// - All authoritative state persists in chrome.storage.local + IndexedDB
// - Randomized 8–20s jitter via chrome.alarms (+ local wake timer while alive)
// - Enforces 15-min & 24h native action caps
// - Immediate circuit-breaker halt on any 429 / 403 / X verification challenge
// ============================================================================

const X_TAB_URL_PATTERNS = ['https://x.com/*', 'https://twitter.com/*'];
const HELPER_TAB_LOAD_TIMEOUT_MS = 15000;
const DEFAULT_HELPER_SETTLE_MS = 800;
const NATIVE_ACTION_ALERT_GRACE_MS = 5000;

let managedHelperTabId: number | null = null;
let localStepTimer: ReturnType<typeof setTimeout> | null = null;
let isBatchStepRunning = false;
const activeNativeActionTabs = new Map<number, { inFlightCount: number; lastActiveAt: number }>();

function markNativeActionStarted(tabId: number, nowMs: number): void {
  const existing = activeNativeActionTabs.get(tabId);
  activeNativeActionTabs.set(tabId, {
    inFlightCount: (existing?.inFlightCount ?? 0) + 1,
    lastActiveAt: nowMs,
  });
}

function markNativeActionFinished(tabId: number, nowMs: number): void {
  const existing = activeNativeActionTabs.get(tabId);
  if (!existing) return;
  activeNativeActionTabs.set(tabId, {
    inFlightCount: Math.max(0, existing.inFlightCount - 1),
    lastActiveAt: nowMs,
  });
}

export function hasCorroboratedNativeAction(
  tabId: number | undefined,
  nowMs = Date.now(),
): boolean {
  if (typeof tabId !== 'number') return false;
  const entry = activeNativeActionTabs.get(tabId);
  if (!entry) return false;
  if (entry.inFlightCount > 0) return true;
  if (nowMs - entry.lastActiveAt <= NATIVE_ACTION_ALERT_GRACE_MS) return true;
  activeNativeActionTabs.delete(tabId);
  return false;
}

export interface BlockQueueRuntimeDeps {
  nowFn?: () => number;
  randomFn?: () => number;
  settleMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ----------------------------------------------------------------------------
// Broadcast, Tab Push & Toolbar Badge Helpers
// ----------------------------------------------------------------------------

export function broadcastToExtensionUi(event: BackgroundBroadcastEvent): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    const maybePromise = chrome.runtime.sendMessage(event);
    if (maybePromise && typeof maybePromise.catch === 'function') {
      void maybePromise.catch(() => {
        // Ignore when no Popup / Side Panel is currently open
      });
    }
  } catch {
    // Ignore sync runtime errors in tests or closing contexts
  }
}

export function broadcastDashboardDirty(areas: DashboardDirtyArea[]): void {
  broadcastToExtensionUi({
    type: 'XP_BROADCAST_DASHBOARD_DIRTY',
    areas,
  });
}

export async function pushMessageToXTabs(message: BackgroundToContentMessage): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query || !chrome.tabs?.sendMessage) {
    return;
  }
  try {
    const tabs = await chrome.tabs.query({ url: X_TAB_URL_PATTERNS });
    await Promise.all(
      tabs.map(async (tab) => {
        if (typeof tab.id !== 'number') return;
        try {
          await chrome.tabs.sendMessage(tab.id, message);
        } catch {
          // Tab might not have content script ready yet
        }
      }),
    );
  } catch {
    // Ignore tab query errors
  }
}

export async function refreshActionBadge(nowMs = Date.now()): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.action?.setBadgeText) return;
  try {
    const cb = await getCircuitBreakerState();
    if (isCircuitBreakerActive(cb, nowMs)) {
      await chrome.action.setBadgeText({ text: '!' });
      if (chrome.action.setBadgeBackgroundColor) {
        await chrome.action.setBadgeBackgroundColor({ color: '#E11D48' });
      }
      return;
    }

    const settings = await getSettings();
    if (!settings.safety.showBadgeCount) {
      await chrome.action.setBadgeText({ text: '' });
      return;
    }

    const pending = await listStagingQueue(['pending', 'in_progress']);
    const count = pending.length;
    if (count > 0) {
      await chrome.action.setBadgeText({ text: count > 99 ? '99+' : String(count) });
      if (chrome.action.setBadgeBackgroundColor) {
        await chrome.action.setBadgeBackgroundColor({ color: '#F59E0B' });
      }
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore badge API errors
  }
}

// ----------------------------------------------------------------------------
// Helper Tab Management
// ----------------------------------------------------------------------------

export function handleManagedTabRemoved(tabId: number): void {
  if (managedHelperTabId === tabId) {
    managedHelperTabId = null;
  }
}

export async function closeHelperTab(): Promise<void> {
  const tabId = managedHelperTabId;
  managedHelperTabId = null;
  if (tabId === null || typeof chrome === 'undefined' || !chrome.tabs?.remove) return;
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // Tab was already closed by user
  }
}

function clearScheduledStepTimers(): void {
  if (localStepTimer !== null) {
    clearTimeout(localStepTimer);
    localStepTimer = null;
  }
  if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
    try {
      void chrome.alarms.clear(XP_ALARMS.BATCH_NEXT_STEP);
    } catch {
      // ignore
    }
  }
}

export function resetBlockQueueRuntimeForTests(): void {
  clearScheduledStepTimers();
  managedHelperTabId = null;
  isBatchStepRunning = false;
  activeNativeActionTabs.clear();
}

export function isProfileTabUrlReady(url: string | undefined, handleLower: string): boolean {
  if (!url || !handleLower) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      host !== 'x.com' &&
      host !== 'www.x.com' &&
      host !== 'twitter.com' &&
      host !== 'www.twitter.com'
    ) {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    if (pathname === `/${handleLower}` || pathname.startsWith(`/${handleLower}/`)) {
      return true;
    }
    // Also resolve immediately on X challenge / login walls so dom-blocker can trip circuit breaker
    if (
      pathname.startsWith('/account/') ||
      pathname.startsWith('/i/flow/') ||
      pathname === '/login' ||
      pathname.startsWith('/login/')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function openOrReuseProfileHelperTabAndWait(
  handle: string,
  timeoutMs = HELPER_TAB_LOAD_TIMEOUT_MS,
): Promise<{ tabId: number | null; loaded: boolean }> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.create) {
    return { tabId: null, loaded: false };
  }

  const handleLower = normalizeHandle(handle);
  const profileUrl = `https://x.com/${encodeURIComponent(handle)}`;

  let existingTabId: number | null = null;
  if (
    managedHelperTabId !== null &&
    typeof chrome.tabs.get === 'function' &&
    typeof chrome.tabs.update === 'function'
  ) {
    try {
      await chrome.tabs.get(managedHelperTabId);
      existingTabId = managedHelperTabId;
    } catch {
      managedHelperTabId = null;
    }
  }

  // Attach tabs.onUpdated / tabs.onRemoved listeners BEFORE calling tabs.update / tabs.create
  // so reusing an already-'complete' tab can NEVER falsely match the previous user's profile!
  let targetTabId: number | null = existingTabId;
  let resolveWait!: (loaded: boolean) => void;
  let settled = false;

  const waitPromise = new Promise<boolean>((resolve) => {
    resolveWait = resolve;
  });

  const cleanupAndResolve = (ok: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try {
      chrome.tabs.onUpdated?.removeListener(onUpdated);
    } catch {
      // ignore
    }
    try {
      chrome.tabs.onRemoved?.removeListener(onRemoved);
    } catch {
      // ignore
    }
    resolveWait(ok);
  };

  const checkCurrentTabState = async (tabId: number): Promise<void> => {
    if (settled || !chrome.tabs.get) return;
    try {
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete' && isProfileTabUrlReady(current.url, handleLower)) {
        cleanupAndResolve(true);
      }
    } catch {
      cleanupAndResolve(false);
    }
  };

  const onUpdated = (
    updatedTabId: number,
    changeInfo: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab,
  ) => {
    if (targetTabId === null || updatedTabId !== targetTabId) return;
    const isComplete = changeInfo.status === 'complete' || tab?.status === 'complete';
    if (!isComplete) return;
    const observedUrl = changeInfo.url ?? tab?.url;
    if (observedUrl) {
      if (isProfileTabUrlReady(observedUrl, handleLower)) {
        cleanupAndResolve(true);
      }
      return;
    }
    void checkCurrentTabState(updatedTabId);
  };

  const onRemoved = (removedTabId: number) => {
    if (targetTabId !== null && removedTabId === targetTabId) {
      cleanupAndResolve(false);
    }
  };

  const timer = setTimeout(() => cleanupAndResolve(false), timeoutMs);
  chrome.tabs.onUpdated?.addListener(onUpdated);
  chrome.tabs.onRemoved?.addListener(onRemoved);

  try {
    if (existingTabId !== null && typeof chrome.tabs.update === 'function') {
      await chrome.tabs.update(existingTabId, { url: profileUrl, active: false });
      targetTabId = existingTabId;
      // Only resolves immediately if tab.url ALREADY matches target handle (never stale previous handle)
      await checkCurrentTabState(existingTabId);
    } else {
      const created = await chrome.tabs.create({ url: profileUrl, active: false });
      if (typeof created.id !== 'number') {
        cleanupAndResolve(false);
        return { tabId: null, loaded: false };
      }
      managedHelperTabId = created.id;
      targetTabId = created.id;
      if (created.status === 'complete' && isProfileTabUrlReady(created.url, handleLower)) {
        cleanupAndResolve(true);
      } else {
        await checkCurrentTabState(created.id);
      }
    }
  } catch {
    cleanupAndResolve(false);
    return { tabId: targetTabId, loaded: false };
  }

  const loaded = await waitPromise;
  return { tabId: targetTabId, loaded };
}

async function sendDomActionToTab(
  tabId: number,
  payload: Extract<BackgroundToContentMessage, { type: 'EXECUTE_DOM_ACTION' }>,
): Promise<DomActionResponse | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return null;
  try {
    const resp = (await chrome.tabs.sendMessage(tabId, payload)) as DomActionResponse | undefined;
    if (resp && typeof resp === 'object' && typeof resp.ok === 'boolean') {
      return resp;
    }
    return null;
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------
// Circuit Breaker Control
// ----------------------------------------------------------------------------

export async function tripCircuitBreaker(params: {
  reason: string;
  httpStatus?: number;
  cooldownHours?: number;
  nowMs?: number;
}): Promise<CircuitBreakerState> {
  const nowMs = params.nowMs ?? Date.now();
  const safeReason = sanitizeAlertReason(params.reason);
  const settings = await getSettings();
  const cooldownHours = params.cooldownHours ?? settings.safety.circuitBreakerCooldownHours;
  const resumeAt = nowMs + Math.max(1, cooldownHours) * 3600 * 1000;

  const cbState: CircuitBreakerState = {
    tripped: true,
    trippedAt: nowMs,
    resumeAt,
    reason: safeReason,
    httpStatus: params.httpStatus,
  };
  await setCircuitBreakerState(cbState);

  // Immediately pause any running batch & clean up timers/helper tab
  clearScheduledStepTimers();
  await closeHelperTab();

  const batch = await getBatchExecutionState();
  if (batch.running && !batch.paused) {
    const pausedBatch: BatchExecutionState = {
      ...batch,
      paused: true,
      currentHandle: undefined,
      nextScheduledAt: undefined,
      lastError: `熔断触发：${safeReason}`,
    };
    await setBatchExecutionState(pausedBatch);
    broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: pausedBatch });
  }

  await appendAuditEntry({
    timestamp: nowMs,
    action: 'circuit_breaker_trip',
    method: 'system',
    success: true,
    detail: params.httpStatus ? `[HTTP ${params.httpStatus}] ${safeReason}` : safeReason,
  });

  broadcastToExtensionUi({ type: 'XP_BROADCAST_CIRCUIT_BREAKER', state: cbState });
  broadcastDashboardDirty(['circuit_breaker', 'batch', 'audit']);
  await refreshActionBadge(nowMs);
  return cbState;
}

export async function resetCircuitBreaker(nowMs = Date.now()): Promise<CircuitBreakerState> {
  const cleared: CircuitBreakerState = { tripped: false };
  await setCircuitBreakerState(cleared);

  await appendAuditEntry({
    timestamp: nowMs,
    action: 'circuit_breaker_reset',
    method: 'system',
    success: true,
    detail: '用户手动解除熔断保护',
  });

  broadcastToExtensionUi({ type: 'XP_BROADCAST_CIRCUIT_BREAKER', state: cleared });
  broadcastDashboardDirty(['circuit_breaker', 'audit']);
  await refreshActionBadge(nowMs);
  return cleared;
}

export async function handleXHttpAlert(params: {
  status: number;
  url: string;
  reason: string;
  corroborated?: boolean;
  nowMs?: number;
}): Promise<CircuitBreakerState> {
  if (!params.corroborated) {
    return getCircuitBreakerState();
  }
  if (
    typeof params.status !== 'number' ||
    !Number.isInteger(params.status) ||
    params.status < 100 ||
    params.status > 599
  ) {
    return getCircuitBreakerState();
  }
  if (!isAllowedXAlertUrl(params.url)) {
    return getCircuitBreakerState();
  }

  const safeReason = sanitizeAlertReason(params.reason);
  const shouldTrip =
    params.status === 429 ||
    params.status === 403 ||
    /challenge|lock|suspend|captcha|arkose|rate.?limit/i.test(safeReason);

  if (shouldTrip) {
    return tripCircuitBreaker({
      reason: `检测到 X 平台风控告警（HTTP ${params.status}）：${safeReason}`,
      httpStatus: params.status,
      nowMs: params.nowMs,
    });
  }

  return getCircuitBreakerState();
}

// ----------------------------------------------------------------------------
// Single Action Execution (Local Mute or Authentic X DOM Block/Mute)
// ----------------------------------------------------------------------------

export interface ExecuteSingleActionParams {
  handle: string;
  actionType: NativeActionPreference;
  sourceTweetId?: string;
  tabId?: number;
  keepHelperTabOpen?: boolean;
  deps?: BlockQueueRuntimeDeps;
}

export interface ExecuteSingleActionResult {
  item?: StagingQueueItem;
  method: ActionExecutionMethod;
}

export async function executeSingleAction(
  params: ExecuteSingleActionParams,
): Promise<ExecuteSingleActionResult> {
  const nowMs = params.deps?.nowFn ? params.deps.nowFn() : Date.now();
  const sleepImpl = params.deps?.sleepImpl ?? defaultSleep;
  const settleMs = params.deps?.settleMs ?? DEFAULT_HELPER_SETTLE_MS;

  const cleanHandle = params.handle.trim().replace(/^@+/, '');
  const handleLower = normalizeHandle(cleanHandle);
  if (!handleLower) {
    throw new Error('无效的作者用户名（handle 为空）');
  }

  // 1. Instant Local Mute (0 X API calls, 0 ban risk, bypasses circuit breaker)
  if (params.actionType === 'local_mute') {
    let updatedSettings = await addHandleToList('localMuteHandles', handleLower);
    updatedSettings = await removeHandleFromList('whitelistHandles', handleLower);

    const updatedItem = await updateStagingQueueStatus(handleLower, 'local_muted', {
      executedAt: nowMs,
      nowMs,
    });

    await appendAuditEntry({
      timestamp: nowMs,
      action: 'local_mute',
      handle: cleanHandle,
      handleLower,
      tweetId: params.sourceTweetId,
      method: 'local_only',
      success: true,
      detail: '已加入本地屏蔽名单（0 X 接口调用）',
    });

    await pushMessageToXTabs({
      type: 'AUTHOR_STATE_CHANGED',
      handleLower,
      state: 'local_muted',
    });
    await pushMessageToXTabs({
      type: 'SETTINGS_UPDATED_PUSH',
      settings: toPublicSettings(updatedSettings),
    });

    broadcastDashboardDirty(['queue', 'settings', 'audit']);
    await refreshActionBadge(nowMs);
    return { item: updatedItem, method: 'local_only' };
  }

  // 2. Native X Block / Mute — enforce Circuit Breaker + Rolling Quotas
  const settings = await getSettings();
  const cb = await getCircuitBreakerState();
  if (isCircuitBreakerActive(cb, nowMs)) {
    const resumeStr = cb.resumeAt ? new Date(cb.resumeAt).toLocaleTimeString('zh-CN') : '';
    throw new Error(
      `账号安全熔断生效中（${cb.reason ?? '检测到风控信号'}），预计 ${resumeStr || '冷却后'} 恢复，可先使用“仅本地屏蔽”或手动解除熔断。`,
    );
  }

  const windowCounts = await getActionWindowCounts(nowMs);
  if (windowCounts.actionsToday >= settings.safety.dailyBlockLimit) {
    throw new Error(
      `已达今日原生操作上限（${windowCounts.actionsToday}/${settings.safety.dailyBlockLimit}），为保护账号安全已暂停执行。`,
    );
  }
  if (windowCounts.actionsLast15Min >= settings.safety.window15MinLimit) {
    throw new Error(
      `已达 15 分钟原生操作上限（${windowCounts.actionsLast15Min}/${settings.safety.window15MinLimit}），请稍候再试。`,
    );
  }

  await updateStagingQueueStatus(handleLower, 'in_progress', { nowMs });

  let domResp: DomActionResponse | null = null;
  let usedHelperTab = false;

  // Step A: Try visible mounted tweet inside open x.com tabs
  if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
    try {
      const openTabs = await chrome.tabs.query({ url: X_TAB_URL_PATTERNS });
      const candidates = openTabs
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
        .filter((t) => t.id !== managedHelperTabId)
        .sort((a, b) => {
          if (params.tabId !== undefined) {
            if (a.id === params.tabId) return -1;
            if (b.id === params.tabId) return 1;
          }
          return Number(Boolean(b.active)) - Number(Boolean(a.active));
        });

      for (const tab of candidates) {
        markNativeActionStarted(tab.id, nowMs);
        let res: DomActionResponse | null = null;
        try {
          res = await sendDomActionToTab(tab.id, {
            type: 'EXECUTE_DOM_ACTION',
            action: params.actionType,
            handle: cleanHandle,
            tweetId: params.sourceTweetId,
            mode: 'visible_tweet',
          });
        } finally {
          markNativeActionFinished(tab.id, params.deps?.nowFn ? params.deps.nowFn() : Date.now());
        }
        if (!res) continue;

        if (
          res.executed ||
          res.alreadyApplied ||
          res.challengeDetected ||
          res.httpStatus === 429 ||
          res.httpStatus === 403
        ) {
          domResp = res;
          break;
        }
      }
    } catch {
      // proceed to helper tab fallback
    }
  }

  // Step B: Fallback to managed inactive profile helper tab if tweet is not currently mounted
  if (!domResp && settings.safety.allowOffscreenHelperTab) {
    const { tabId: helperTabId, loaded } = await openOrReuseProfileHelperTabAndWait(cleanHandle);
    if (helperTabId !== null) {
      usedHelperTab = true;
      try {
        if (loaded) {
          if (settleMs > 0) await sleepImpl(settleMs);
          // Retry messaging up to 3 times while isolated content script boots
          for (let attempt = 0; attempt < 3; attempt++) {
            markNativeActionStarted(
              helperTabId,
              params.deps?.nowFn ? params.deps.nowFn() : Date.now(),
            );
            let res: DomActionResponse | null = null;
            try {
              res = await sendDomActionToTab(helperTabId, {
                type: 'EXECUTE_DOM_ACTION',
                action: params.actionType,
                handle: cleanHandle,
                mode: 'profile_page',
              });
            } finally {
              markNativeActionFinished(
                helperTabId,
                params.deps?.nowFn ? params.deps.nowFn() : Date.now(),
              );
            }
            if (res) {
              domResp = { ...res, method: 'dom_helper_tab' };
              break;
            }
            if (attempt < 2) {
              await sleepImpl(Math.min(500, Math.max(50, settleMs)));
            }
          }
        } else {
          domResp = {
            ok: false,
            executed: false,
            method: 'dom_helper_tab',
            error: '后台主页标签页加载超时',
          };
        }
      } finally {
        if (!params.keepHelperTabOpen) {
          await closeHelperTab();
        }
      }
    }
  }

  // Step C: Evaluate DOM outcome & enforce Circuit Breaker on any risk indicator
  const isRiskSignal = Boolean(
    domResp?.challengeDetected ||
      domResp?.httpStatus === 429 ||
      domResp?.httpStatus === 403 ||
      (domResp?.error && /429|403|challenge|rate.?limit|locked|verify/i.test(domResp.error)),
  );

  if (isRiskSignal) {
    const reason =
      domResp?.error ||
      `执行原生 ${params.actionType} 时触发 X 风控/限流（HTTP ${domResp?.httpStatus ?? 'challenge'}）`;
    await updateStagingQueueStatus(handleLower, 'failed', {
      lastError: reason,
      nowMs,
    });
    await appendAuditEntry({
      timestamp: nowMs,
      action: params.actionType === 'block' ? 'native_block' : 'native_mute',
      handle: cleanHandle,
      handleLower,
      tweetId: params.sourceTweetId,
      method: domResp?.method ?? (usedHelperTab ? 'dom_helper_tab' : 'dom_visible'),
      success: false,
      detail: reason,
    });
    await tripCircuitBreaker({
      reason,
      httpStatus: domResp?.httpStatus,
      nowMs,
    });
    throw new Error(reason);
  }

  if (domResp?.ok && (domResp.executed || domResp.alreadyApplied)) {
    const method: ActionExecutionMethod =
      domResp.method ?? (usedHelperTab ? 'dom_helper_tab' : 'dom_visible');
    const targetStatus = params.actionType === 'block' ? 'blocked' : 'muted';

    await recordNativeActionTimestamp(nowMs);
    const updatedItem = await updateStagingQueueStatus(handleLower, targetStatus, {
      executedAt: nowMs,
      nowMs,
    });
    await incrementDailyUsage(
      params.actionType === 'block'
        ? { nativeBlocksExecuted: 1 }
        : { nativeMutesExecuted: 1 },
    );
    await appendAuditEntry({
      timestamp: nowMs,
      action: params.actionType === 'block' ? 'native_block' : 'native_mute',
      handle: cleanHandle,
      handleLower,
      tweetId: params.sourceTweetId,
      method,
      success: true,
      detail: domResp.alreadyApplied
        ? `目标账号已处于 ${targetStatus} 状态`
        : `通过 ${method === 'dom_visible' ? '页面菜单' : '主页标签页'} 成功执行`,
    });

    await pushMessageToXTabs({
      type: 'AUTHOR_STATE_CHANGED',
      handleLower,
      state: targetStatus,
    });

    broadcastDashboardDirty(['queue', 'stats', 'audit']);
    await refreshActionBadge(nowMs);
    return { item: updatedItem, method };
  }

  // Non-risk failure (not mounted with helper disabled, user deleted/suspended, or UI changed)
  const errDetail =
    domResp?.error ||
    (settings.safety.allowOffscreenHelperTab
      ? '未能完成页面操作（可能账号不存在、未登录或 X 界面结构更新）'
      : '目标推文当前不在可见视图中，且已禁用后台主页辅助标签页');
  await updateStagingQueueStatus(handleLower, 'failed', {
    lastError: errDetail,
    nowMs,
  });
  await appendAuditEntry({
    timestamp: nowMs,
    action: params.actionType === 'block' ? 'native_block' : 'native_mute',
    handle: cleanHandle,
    handleLower,
    tweetId: params.sourceTweetId,
    method: domResp?.method ?? (usedHelperTab ? 'dom_helper_tab' : 'dom_visible'),
    success: false,
    detail: errDetail,
  });
  broadcastDashboardDirty(['queue', 'audit']);
  await refreshActionBadge(nowMs);
  throw new Error(errDetail);
}

// ----------------------------------------------------------------------------
// Paced Batch Execution Controller
// ----------------------------------------------------------------------------

function computeRandomJitterMs(
  minDelaySec: number,
  maxDelaySec: number,
  randomFn: () => number,
): number {
  const minMs = Math.max(5, minDelaySec) * 1000;
  const maxMs = Math.max(minMs, maxDelaySec * 1000);
  const ratio = Math.max(0, Math.min(1, randomFn()));
  return Math.round(minMs + ratio * (maxMs - minMs));
}

function scheduleNextBatchWake(nextScheduledAt: number, deps?: BlockQueueRuntimeDeps): void {
  clearScheduledStepTimers();

  const nowMs = deps?.nowFn ? deps.nowFn() : Date.now();
  const delayMs = Math.max(50, nextScheduledAt - nowMs);

  // Primary persistent alarm (survives MV3 SW 30s idle shutdown)
  if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
    try {
      chrome.alarms.create(XP_ALARMS.BATCH_NEXT_STEP, { when: nextScheduledAt });
    } catch {
      // ignore
    }
  }

  // Secondary in-process wake timer for precise 8–20s pacing while SW stays awake
  localStepTimer = setTimeout(() => {
    localStepTimer = null;
    void runNextBatchStep(deps);
  }, delayMs);
}

export async function startBatchExecution(params: {
  handles?: string[];
  actionType: NativeActionPreference;
  autoRunFirstStep?: boolean;
  deps?: BlockQueueRuntimeDeps;
}): Promise<BatchExecutionState> {
  const nowMs = params.deps?.nowFn ? params.deps.nowFn() : Date.now();

  let targetHandles: string[];
  if (params.handles && params.handles.length > 0) {
    const seen = new Set<string>();
    targetHandles = [];
    for (const h of params.handles) {
      const norm = normalizeHandle(h);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        targetHandles.push(norm);
      }
    }
  } else {
    const pendingItems = await listStagingQueue(['pending']);
    targetHandles = pendingItems.map((i) => i.handleLower);
  }

  const windowCounts = await getActionWindowCounts(nowMs);

  if (targetHandles.length === 0) {
    const idle: BatchExecutionState = {
      ...DEFAULT_BATCH_EXECUTION_STATE,
      actionType: params.actionType,
      actionsLast15Min: windowCounts.actionsLast15Min,
      actionsToday: windowCounts.actionsToday,
    };
    await setBatchExecutionState(idle);
    broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: idle });
    return idle;
  }

  // Local mute batch runs instantly with 0 ban risk & 0 delay
  if (params.actionType === 'local_mute') {
    let completed = 0;
    let failed = 0;
    for (const handle of targetHandles) {
      try {
        await executeSingleAction({
          handle,
          actionType: 'local_mute',
          deps: params.deps,
        });
        completed++;
      } catch {
        failed++;
      }
    }
    const doneState: BatchExecutionState = {
      running: false,
      paused: false,
      actionType: 'local_mute',
      pendingHandles: [],
      totalCount: targetHandles.length,
      completedCount: completed,
      failedCount: failed,
      actionsLast15Min: windowCounts.actionsLast15Min,
      actionsToday: windowCounts.actionsToday,
      startedAt: nowMs,
    };
    await setBatchExecutionState(doneState);
    broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: doneState });
    broadcastDashboardDirty(['batch', 'queue', 'settings', 'audit']);
    return doneState;
  }

  // Native block/mute batch — preflight safety checks
  const settings = await getSettings();
  const cb = await getCircuitBreakerState();
  if (isCircuitBreakerActive(cb, nowMs)) {
    throw new Error(`账号安全熔断生效中（${cb.reason ?? '风控告警'}），无法启动批量原生操作。`);
  }
  if (windowCounts.actionsToday >= settings.safety.dailyBlockLimit) {
    throw new Error(
      `已达今日原生操作上限（${windowCounts.actionsToday}/${settings.safety.dailyBlockLimit}），无法启动批量操作。`,
    );
  }
  if (windowCounts.actionsLast15Min >= settings.safety.window15MinLimit) {
    throw new Error(
      `已达 15 分钟原生操作上限（${windowCounts.actionsLast15Min}/${settings.safety.window15MinLimit}），请稍后再启动。`,
    );
  }

  clearScheduledStepTimers();

  const initialState: BatchExecutionState = {
    running: true,
    paused: false,
    actionType: params.actionType,
    pendingHandles: targetHandles,
    totalCount: targetHandles.length,
    completedCount: 0,
    failedCount: 0,
    nextScheduledAt: nowMs,
    actionsLast15Min: windowCounts.actionsLast15Min,
    actionsToday: windowCounts.actionsToday,
    startedAt: nowMs,
  };

  await setBatchExecutionState(initialState);
  broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: initialState });
  broadcastDashboardDirty(['batch']);

  if (params.autoRunFirstStep !== false) {
    // Trigger step 1 asynchronously so IPC caller receives immediate `running: true` state
    scheduleNextBatchWake(nowMs, params.deps);
  }

  return initialState;
}

export async function runNextBatchStep(
  deps?: BlockQueueRuntimeDeps,
): Promise<BatchExecutionState> {
  if (isBatchStepRunning) {
    return getBatchExecutionState();
  }

  isBatchStepRunning = true;
  try {
    const nowMs = deps?.nowFn ? deps.nowFn() : Date.now();
    const randomFn = deps?.randomFn ?? Math.random;
    const state = await getBatchExecutionState();

    if (!state.running || state.paused) {
      return state;
    }

    // Guard against premature wakeups when both setTimeout & chrome.alarm exist
    if (typeof state.nextScheduledAt === 'number' && nowMs + 250 < state.nextScheduledAt) {
      scheduleNextBatchWake(state.nextScheduledAt, deps);
      return state;
    }

    const cb = await getCircuitBreakerState();
    if (isCircuitBreakerActive(cb, nowMs)) {
      const paused: BatchExecutionState = {
        ...state,
        paused: true,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        lastError: `账号安全熔断生效中：${cb.reason ?? '检测到风控信号'}`,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(paused);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: paused });
      return paused;
    }

    const nextHandle = state.pendingHandles[0];
    if (!nextHandle) {
      const finished: BatchExecutionState = {
        ...state,
        running: false,
        paused: false,
        currentHandle: undefined,
        nextScheduledAt: undefined,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(finished);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: finished });
      broadcastDashboardDirty(['batch', 'queue']);
      return finished;
    }

    const settings = await getSettings();
    const windowCounts = await getActionWindowCounts(nowMs);

    if (windowCounts.actionsToday >= settings.safety.dailyBlockLimit) {
      const paused: BatchExecutionState = {
        ...state,
        paused: true,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        actionsLast15Min: windowCounts.actionsLast15Min,
        actionsToday: windowCounts.actionsToday,
        lastError: `已达今日安全上限（${windowCounts.actionsToday}/${settings.safety.dailyBlockLimit}），批量任务已自动暂停。`,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(paused);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: paused });
      return paused;
    }

    if (windowCounts.actionsLast15Min >= settings.safety.window15MinLimit) {
      const paused: BatchExecutionState = {
        ...state,
        paused: true,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        actionsLast15Min: windowCounts.actionsLast15Min,
        actionsToday: windowCounts.actionsToday,
        lastError: `已达 15 分钟安全上限（${windowCounts.actionsLast15Min}/${settings.safety.window15MinLimit}），批量任务已自动暂停。`,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(paused);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: paused });
      return paused;
    }

    // Mark current handle active
    const inProgressState: BatchExecutionState = {
      ...state,
      currentHandle: nextHandle,
      nextScheduledAt: undefined,
      actionsLast15Min: windowCounts.actionsLast15Min,
      actionsToday: windowCounts.actionsToday,
    };
    await setBatchExecutionState(inProgressState);
    broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: inProgressState });

    const queueItem = await getStagingQueueItem(nextHandle);
    let stepOk = false;
    let stepErr: string | undefined;

    try {
      await executeSingleAction({
        handle: nextHandle,
        actionType: state.actionType,
        sourceTweetId: queueItem?.sourceTweetId,
        keepHelperTabOpen: true,
        deps,
      });
      stepOk = true;
    } catch (err: unknown) {
      stepOk = false;
      stepErr = err instanceof Error ? err.message : String(err);
    }

    // Re-read authoritative states after step execution (circuit breaker or user cancel may have intervened)
    const afterNow = deps?.nowFn ? deps.nowFn() : Date.now();
    const afterCb = await getCircuitBreakerState();
    const afterState = await getBatchExecutionState();
    const afterCounts = await getActionWindowCounts(afterNow);

    if (isCircuitBreakerActive(afterCb, afterNow)) {
      const halted: BatchExecutionState = {
        ...afterState,
        paused: true,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        failedCount: afterState.failedCount + (stepOk ? 0 : 1),
        actionsLast15Min: afterCounts.actionsLast15Min,
        actionsToday: afterCounts.actionsToday,
        lastError: afterCb.reason ?? stepErr,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(halted);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: halted });
      return halted;
    }

    if (!afterState.running) {
      // User cancelled while step was running
      await closeHelperTab();
      return afterState;
    }

    const remaining = afterState.pendingHandles.filter((h) => h !== nextHandle);
    const completedCount = afterState.completedCount + (stepOk ? 1 : 0);
    const failedCount = afterState.failedCount + (stepOk ? 0 : 1);

    if (remaining.length === 0) {
      const done: BatchExecutionState = {
        ...afterState,
        running: false,
        paused: false,
        pendingHandles: [],
        completedCount,
        failedCount,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        actionsLast15Min: afterCounts.actionsLast15Min,
        actionsToday: afterCounts.actionsToday,
        lastError: stepErr,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(done);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: done });
      broadcastDashboardDirty(['batch', 'queue', 'stats']);
      return done;
    }

    if (afterState.paused) {
      const paused: BatchExecutionState = {
        ...afterState,
        pendingHandles: remaining,
        completedCount,
        failedCount,
        currentHandle: undefined,
        nextScheduledAt: undefined,
        actionsLast15Min: afterCounts.actionsLast15Min,
        actionsToday: afterCounts.actionsToday,
        lastError: stepErr,
      };
      clearScheduledStepTimers();
      await closeHelperTab();
      await setBatchExecutionState(paused);
      broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: paused });
      return paused;
    }

    // Schedule next item with randomized 8–20s jitter
    const jitterMs = computeRandomJitterMs(
      settings.safety.minDelaySec,
      settings.safety.maxDelaySec,
      randomFn,
    );
    const nextScheduledAt = afterNow + jitterMs;

    const scheduled: BatchExecutionState = {
      ...afterState,
      pendingHandles: remaining,
      completedCount,
      failedCount,
      currentHandle: undefined,
      nextScheduledAt,
      actionsLast15Min: afterCounts.actionsLast15Min,
      actionsToday: afterCounts.actionsToday,
      lastError: stepErr,
    };
    await setBatchExecutionState(scheduled);
    scheduleNextBatchWake(nextScheduledAt, deps);
    broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: scheduled });
    broadcastDashboardDirty(['batch', 'queue', 'stats']);
    return scheduled;
  } finally {
    isBatchStepRunning = false;
  }
}

export async function pauseBatchExecution(): Promise<BatchExecutionState> {
  clearScheduledStepTimers();
  await closeHelperTab();
  const state = await getBatchExecutionState();
  const next: BatchExecutionState = {
    ...state,
    paused: state.running ? true : false,
    currentHandle: undefined,
    nextScheduledAt: undefined,
  };
  await setBatchExecutionState(next);
  broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: next });
  broadcastDashboardDirty(['batch']);
  return next;
}

export async function resumeBatchExecution(
  deps?: BlockQueueRuntimeDeps,
): Promise<BatchExecutionState> {
  const nowMs = deps?.nowFn ? deps.nowFn() : Date.now();
  const cb = await getCircuitBreakerState();
  if (isCircuitBreakerActive(cb, nowMs)) {
    throw new Error(`账号安全熔断生效中（${cb.reason ?? '风控告警'}），无法恢复批量执行。`);
  }

  const state = await getBatchExecutionState();
  if (!state.running || state.pendingHandles.length === 0) {
    return state;
  }

  const windowCounts = await getActionWindowCounts(nowMs);
  const next: BatchExecutionState = {
    ...state,
    paused: false,
    lastError: undefined,
    nextScheduledAt: nowMs,
    actionsLast15Min: windowCounts.actionsLast15Min,
    actionsToday: windowCounts.actionsToday,
  };
  await setBatchExecutionState(next);
  scheduleNextBatchWake(nowMs, deps);
  broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: next });
  broadcastDashboardDirty(['batch']);
  return next;
}

export async function cancelBatchExecution(): Promise<BatchExecutionState> {
  clearScheduledStepTimers();
  await closeHelperTab();
  const windowCounts = await getActionWindowCounts();
  const cancelled: BatchExecutionState = {
    ...DEFAULT_BATCH_EXECUTION_STATE,
    actionsLast15Min: windowCounts.actionsLast15Min,
    actionsToday: windowCounts.actionsToday,
  };
  await setBatchExecutionState(cancelled);
  broadcastToExtensionUi({ type: 'XP_BROADCAST_BATCH_STATE', state: cancelled });
  broadcastDashboardDirty(['batch']);
  return cancelled;
}

export async function handleBatchTickAlarm(
  deps?: BlockQueueRuntimeDeps,
): Promise<BatchExecutionState> {
  return runNextBatchStep(deps);
}
