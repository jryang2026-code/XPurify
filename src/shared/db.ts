import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import {
  XP_DB_NAME,
  XP_DB_STORES,
  XP_DB_VERSION,
  createEmptyDailyUsage,
} from './constants';
import { normalizeHandle } from './storage';
import type {
  ActionAuditEntry,
  AuthorReputation,
  DailyUsageStats,
  FactCheckResult,
  StageAuthorInput,
  StagingQueueItem,
  StagingQueueStatus,
  TweetEvaluationResult,
  VerdictAction,
} from './types';

// ----------------------------------------------------------------------------
// IndexedDB Schema Definition
// ----------------------------------------------------------------------------

export interface XPurifyDBSchema extends DBSchema {
  [XP_DB_STORES.TWEET_DECISIONS]: {
    key: string; // tweetId
    value: TweetEvaluationResult;
    indexes: {
      by_evaluatedAt: number;
      by_author: string;
      by_action_evaluatedAt: [VerdictAction, number];
    };
  };
  [XP_DB_STORES.FACT_CHECKS]: {
    key: string; // tweetId
    value: FactCheckResult;
    indexes: {
      by_checkedAt: number;
    };
  };
  [XP_DB_STORES.AUTHOR_REPUTATION]: {
    key: string; // handleLower
    value: AuthorReputation;
    indexes: {
      by_flaggedCount: number;
      by_lastSeenAt: number;
    };
  };
  [XP_DB_STORES.STAGING_QUEUE]: {
    key: string; // handleLower
    value: StagingQueueItem;
    indexes: {
      by_status: StagingQueueStatus;
      by_addedAt: number;
    };
  };
  [XP_DB_STORES.ACTION_AUDIT_LOG]: {
    key: number; // autoIncrement id
    value: ActionAuditEntry;
    indexes: {
      by_timestamp: number;
    };
  };
  [XP_DB_STORES.DAILY_USAGE]: {
    key: string; // YYYY-MM-DD
    value: DailyUsageStats;
  };
}

let dbPromise: Promise<IDBPDatabase<XPurifyDBSchema>> | null = null;

export function getDb(): Promise<IDBPDatabase<XPurifyDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<XPurifyDBSchema>(XP_DB_NAME, XP_DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, transaction) {
        const tweetDecisionsStore = db.objectStoreNames.contains(XP_DB_STORES.TWEET_DECISIONS)
          ? transaction.objectStore(XP_DB_STORES.TWEET_DECISIONS)
          : db.createObjectStore(XP_DB_STORES.TWEET_DECISIONS, {
              keyPath: 'tweetId',
            });
        if (!tweetDecisionsStore.indexNames.contains('by_evaluatedAt')) {
          tweetDecisionsStore.createIndex('by_evaluatedAt', 'evaluatedAt');
        }
        if (!tweetDecisionsStore.indexNames.contains('by_author')) {
          tweetDecisionsStore.createIndex('by_author', 'authorHandleLower');
        }
        if (!tweetDecisionsStore.indexNames.contains('by_action_evaluatedAt')) {
          tweetDecisionsStore.createIndex('by_action_evaluatedAt', ['action', 'evaluatedAt']);
        }

        if (!db.objectStoreNames.contains(XP_DB_STORES.FACT_CHECKS)) {
          const store = db.createObjectStore(XP_DB_STORES.FACT_CHECKS, {
            keyPath: 'tweetId',
          });
          store.createIndex('by_checkedAt', 'checkedAt');
        }

        if (!db.objectStoreNames.contains(XP_DB_STORES.AUTHOR_REPUTATION)) {
          const store = db.createObjectStore(XP_DB_STORES.AUTHOR_REPUTATION, {
            keyPath: 'handleLower',
          });
          store.createIndex('by_flaggedCount', 'flaggedCount');
          store.createIndex('by_lastSeenAt', 'lastSeenAt');
        }

        if (!db.objectStoreNames.contains(XP_DB_STORES.STAGING_QUEUE)) {
          const store = db.createObjectStore(XP_DB_STORES.STAGING_QUEUE, {
            keyPath: 'handleLower',
          });
          store.createIndex('by_status', 'status');
          store.createIndex('by_addedAt', 'addedAt');
        }

        if (!db.objectStoreNames.contains(XP_DB_STORES.ACTION_AUDIT_LOG)) {
          const store = db.createObjectStore(XP_DB_STORES.ACTION_AUDIT_LOG, {
            keyPath: 'id',
            autoIncrement: true,
          });
          store.createIndex('by_timestamp', 'timestamp');
        }

        if (!db.objectStoreNames.contains(XP_DB_STORES.DAILY_USAGE)) {
          db.createObjectStore(XP_DB_STORES.DAILY_USAGE, {
            keyPath: 'date',
          });
        }
      },
      terminated() {
        dbPromise = null;
      },
    }).then((db) => {
      db.addEventListener('versionchange', () => {
        db.close();
        dbPromise = null;
      });
      return db;
    });
  }
  return dbPromise;
}

export async function resetDbConnectionForTests(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // ignore close errors in test teardown
    }
    dbPromise = null;
  }
}

// ----------------------------------------------------------------------------
// 1. Tweet Decisions Cache (`tweet_decisions`)
// ----------------------------------------------------------------------------

export async function getTweetDecision(
  tweetId: string,
): Promise<TweetEvaluationResult | undefined> {
  const db = await getDb();
  return db.get(XP_DB_STORES.TWEET_DECISIONS, tweetId);
}

export async function getTweetDecisionsBatch(
  tweetIds: string[],
): Promise<Record<string, TweetEvaluationResult>> {
  const uniqueIds = Array.from(new Set(tweetIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};

  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readonly');
  const entries = await Promise.all(uniqueIds.map((id) => tx.store.get(id)));
  await tx.done;

  const out: Record<string, TweetEvaluationResult> = {};
  for (const item of entries) {
    if (item) {
      out[item.tweetId] = item;
    }
  }
  return out;
}

export async function putTweetDecision(result: TweetEvaluationResult): Promise<void> {
  const db = await getDb();
  await db.put(XP_DB_STORES.TWEET_DECISIONS, result);
}

export async function putTweetDecisionsBatch(results: TweetEvaluationResult[]): Promise<void> {
  if (results.length === 0) return;
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readwrite');
  await Promise.all(results.map((item) => tx.store.put(item)));
  await tx.done;
}

export async function getRecentEvaluations(limit = 50): Promise<TweetEvaluationResult[]> {
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readonly');
  const index = tx.store.index('by_evaluatedAt');
  const results: TweetEvaluationResult[] = [];
  let cursor = await index.openCursor(null, 'prev');
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return results;
}

export async function getRecentHiddenEvaluations(limit = 50): Promise<TweetEvaluationResult[]> {
  if (limit <= 0) return [];
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readonly');
  const index = tx.store.index('by_action_evaluatedAt');

  const collapseRange = IDBKeyRange.bound(['collapse', -Infinity], ['collapse', Infinity]);
  const stageBlockRange = IDBKeyRange.bound(['stage_block', -Infinity], ['stage_block', Infinity]);

  let [collapseCursor, stageBlockCursor] = await Promise.all([
    index.openCursor(collapseRange, 'prev'),
    index.openCursor(stageBlockRange, 'prev'),
  ]);

  const results: TweetEvaluationResult[] = [];
  while (results.length < limit && (collapseCursor || stageBlockCursor)) {
    let pickCollapse: boolean;
    if (!stageBlockCursor) {
      pickCollapse = true;
    } else if (!collapseCursor) {
      pickCollapse = false;
    } else {
      const a = collapseCursor.value;
      const b = stageBlockCursor.value;
      pickCollapse =
        a.evaluatedAt !== b.evaluatedAt
          ? a.evaluatedAt > b.evaluatedAt
          : a.tweetId > b.tweetId;
    }

    if (pickCollapse && collapseCursor) {
      results.push(collapseCursor.value);
      collapseCursor = results.length < limit ? await collapseCursor.continue() : null;
    } else if (stageBlockCursor) {
      results.push(stageBlockCursor.value);
      stageBlockCursor = results.length < limit ? await stageBlockCursor.continue() : null;
    }
  }

  await tx.done;
  return results;
}

export async function pruneExpiredDecisions(ttlMs: number, nowMs = Date.now()): Promise<number> {
  const cutoff = nowMs - Math.max(0, ttlMs);
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readwrite');
  const index = tx.store.index('by_evaluatedAt');
  let cursor = await index.openCursor(IDBKeyRange.upperBound(cutoff));
  let deleted = 0;
  while (cursor) {
    await cursor.delete();
    deleted++;
    cursor = await cursor.continue();
  }
  await tx.done;
  return deleted;
}

export async function clearTweetDecisions(): Promise<void> {
  const db = await getDb();
  await db.clear(XP_DB_STORES.TWEET_DECISIONS);
}

// ----------------------------------------------------------------------------
// 2. Stage-2 Fact-Check Cache (`fact_checks`)
// ----------------------------------------------------------------------------

export async function getFactCheck(tweetId: string): Promise<FactCheckResult | undefined> {
  const db = await getDb();
  return db.get(XP_DB_STORES.FACT_CHECKS, tweetId);
}

export async function putFactCheck(result: FactCheckResult): Promise<void> {
  const db = await getDb();
  await db.put(XP_DB_STORES.FACT_CHECKS, result);
}

export async function clearFactChecks(): Promise<void> {
  const db = await getDb();
  await db.clear(XP_DB_STORES.FACT_CHECKS);
}

// ----------------------------------------------------------------------------
// 3. Author Reputation & Repeat-Offender Tracking (`author_reputation`)
// ----------------------------------------------------------------------------

export async function getAuthorReputation(
  handle: string,
): Promise<AuthorReputation | undefined> {
  const key = normalizeHandle(handle);
  if (!key) return undefined;
  const db = await getDb();
  return db.get(XP_DB_STORES.AUTHOR_REPUTATION, key);
}

export async function getAuthorReputationsBatch(
  handles: string[],
): Promise<Record<string, AuthorReputation>> {
  const uniqueHandles = Array.from(new Set(handles.map(normalizeHandle).filter(Boolean)));
  if (uniqueHandles.length === 0) return {};

  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.AUTHOR_REPUTATION, 'readonly');
  const entries = await Promise.all(uniqueHandles.map((h) => tx.store.get(h)));
  await tx.done;

  const out: Record<string, AuthorReputation> = {};
  for (const rep of entries) {
    if (rep) {
      out[rep.handleLower] = rep;
    }
  }
  return out;
}

export interface EvaluationPreReadBatchResult {
  decisions: Record<string, TweetEvaluationResult>;
  reputations: Record<string, AuthorReputation>;
}

export async function getEvaluationPreReadBatch(
  tweetIds: string[],
  handles: string[],
): Promise<EvaluationPreReadBatchResult> {
  const uniqueIds = Array.from(new Set(tweetIds.filter(Boolean)));
  const uniqueHandles = Array.from(new Set(handles.map(normalizeHandle).filter(Boolean)));
  if (uniqueIds.length === 0 && uniqueHandles.length === 0) {
    return { decisions: {}, reputations: {} };
  }

  const db = await getDb();
  const tx = db.transaction(
    [XP_DB_STORES.TWEET_DECISIONS, XP_DB_STORES.AUTHOR_REPUTATION],
    'readonly',
  );
  const decisionsStore = tx.objectStore(XP_DB_STORES.TWEET_DECISIONS);
  const repStore = tx.objectStore(XP_DB_STORES.AUTHOR_REPUTATION);

  const [decisionEntries, repEntries] = await Promise.all([
    Promise.all(uniqueIds.map((id) => decisionsStore.get(id))),
    Promise.all(uniqueHandles.map((h) => repStore.get(h))),
  ]);
  await tx.done;

  const decisions: Record<string, TweetEvaluationResult> = {};
  for (const item of decisionEntries) {
    if (item) {
      decisions[item.tweetId] = item;
    }
  }

  const reputations: Record<string, AuthorReputation> = {};
  for (const rep of repEntries) {
    if (rep) {
      reputations[rep.handleLower] = rep;
    }
  }

  return { decisions, reputations };
}

export async function putAuthorReputation(rep: AuthorReputation): Promise<void> {
  const db = await getDb();
  await db.put(XP_DB_STORES.AUTHOR_REPUTATION, {
    ...rep,
    handleLower: normalizeHandle(rep.handleLower || rep.handle),
  });
}

export interface RecordAuthorFlagParams {
  handle: string;
  displayName: string;
  userId?: string;
  avatarUrl?: string;
  reason: string;
  isAiBot?: boolean;
  isHype?: boolean;
  tweetId?: string;
  repeatThreshold: number;
  autoLocalMute: boolean;
  nowMs?: number;
}

export interface RecordAuthorFlagResult {
  reputation: AuthorReputation;
  crossedThreshold: boolean;
  justAutoLocalMuted: boolean;
}

function computeNextAuthorReputation(
  existing: AuthorReputation | undefined,
  handleLower: string,
  params: RecordAuthorFlagParams,
  now: number,
): RecordAuthorFlagResult {
  const prevFlagged = existing?.flaggedCount ?? 0;
  const prevAutoMuted = existing?.autoLocalMuted ?? false;
  const nextFlagged = prevFlagged + 1;

  const crossedThreshold =
    prevFlagged < params.repeatThreshold && nextFlagged >= params.repeatThreshold;
  const nextAutoMuted =
    prevAutoMuted || (params.autoLocalMute && nextFlagged >= params.repeatThreshold);
  const justAutoLocalMuted = !prevAutoMuted && nextAutoMuted;

  const reasons = [params.reason, ...(existing?.sampleReasons ?? [])]
    .filter(Boolean)
    .slice(0, 5);

  const updated: AuthorReputation = {
    handleLower,
    handle: params.handle.replace(/^@+/, '') || existing?.handle || handleLower,
    userId: params.userId || existing?.userId,
    displayName: params.displayName || existing?.displayName || handleLower,
    avatarUrl: params.avatarUrl || existing?.avatarUrl,
    flaggedCount: nextFlagged,
    aiBotFlags: (existing?.aiBotFlags ?? 0) + (params.isAiBot ? 1 : 0),
    hypeFlags: (existing?.hypeFlags ?? 0) + (params.isHype ? 1 : 0),
    trustedCount: existing?.trustedCount ?? 0,
    autoLocalMuted: nextAutoMuted,
    firstSeenAt: existing?.firstSeenAt ?? now,
    lastSeenAt: now,
    sampleReasons: reasons,
    lastTweetId: params.tweetId ?? existing?.lastTweetId,
  };

  return {
    reputation: updated,
    crossedThreshold,
    justAutoLocalMuted,
  };
}

export async function recordAuthorFlag(
  params: RecordAuthorFlagParams,
): Promise<RecordAuthorFlagResult> {
  const handleLower = normalizeHandle(params.handle);
  if (!handleLower) {
    throw new Error('Cannot record author flag for empty handle');
  }

  const now = params.nowMs ?? Date.now();
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.AUTHOR_REPUTATION, 'readwrite');
  const existing = await tx.store.get(handleLower);
  const result = computeNextAuthorReputation(existing, handleLower, params, now);

  await tx.store.put(result.reputation);
  await tx.done;

  return result;
}

export async function recordAuthorTrust(params: {
  handle: string;
  displayName?: string;
  userId?: string;
  nowMs?: number;
}): Promise<AuthorReputation> {
  const handleLower = normalizeHandle(params.handle);
  if (!handleLower) {
    throw new Error('Cannot record author trust for empty handle');
  }

  const now = params.nowMs ?? Date.now();
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.AUTHOR_REPUTATION, 'readwrite');
  const existing = await tx.store.get(handleLower);

  const updated: AuthorReputation = {
    handleLower,
    handle: params.handle.replace(/^@+/, '') || existing?.handle || handleLower,
    userId: params.userId || existing?.userId,
    displayName: params.displayName || existing?.displayName || handleLower,
    avatarUrl: existing?.avatarUrl,
    flaggedCount: existing?.flaggedCount ?? 0,
    aiBotFlags: existing?.aiBotFlags ?? 0,
    hypeFlags: existing?.hypeFlags ?? 0,
    trustedCount: (existing?.trustedCount ?? 0) + 1,
    autoLocalMuted: false,
    firstSeenAt: existing?.firstSeenAt ?? now,
    lastSeenAt: now,
    sampleReasons: existing?.sampleReasons ?? [],
    lastTweetId: existing?.lastTweetId,
  };

  await tx.store.put(updated);
  await tx.done;
  return updated;
}

export async function getTopRepeatOffenders(
  limit = 30,
  minFlags = 2,
): Promise<AuthorReputation[]> {
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.AUTHOR_REPUTATION, 'readonly');
  const index = tx.store.index('by_flaggedCount');
  const results: AuthorReputation[] = [];
  let cursor = await index.openCursor(IDBKeyRange.lowerBound(minFlags), 'prev');
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return results;
}

// ----------------------------------------------------------------------------
// 4. Side Panel Staging Queue (`staging_queue`)
// ----------------------------------------------------------------------------

export async function getStagingQueueItem(
  handle: string,
): Promise<StagingQueueItem | undefined> {
  const key = normalizeHandle(handle);
  if (!key) return undefined;
  const db = await getDb();
  return db.get(XP_DB_STORES.STAGING_QUEUE, key);
}

export async function listStagingQueue(
  statusFilter?: StagingQueueStatus[],
): Promise<StagingQueueItem[]> {
  const db = await getDb();
  if (!statusFilter || statusFilter.length === 0) {
    const all = await db.getAll(XP_DB_STORES.STAGING_QUEUE);
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const uniqueStatuses = Array.from(new Set(statusFilter));
  const tx = db.transaction(XP_DB_STORES.STAGING_QUEUE, 'readonly');
  const index = tx.store.index('by_status');
  const groups = await Promise.all(uniqueStatuses.map((status) => index.getAll(status)));
  await tx.done;

  const merged: StagingQueueItem[] = [];
  for (const group of groups) {
    for (const item of group) {
      merged.push(item);
    }
  }
  return merged.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function countStagingQueueByStatus(
  statuses: StagingQueueStatus[],
): Promise<number> {
  const uniqueStatuses = Array.from(new Set(statuses));
  if (uniqueStatuses.length === 0) return 0;

  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.STAGING_QUEUE, 'readonly');
  const index = tx.store.index('by_status');
  const counts = await Promise.all(uniqueStatuses.map((status) => index.count(status)));
  await tx.done;

  let total = 0;
  for (const c of counts) {
    total += c;
  }
  return total;
}

function computeNextStagingQueueItem(
  existing: StagingQueueItem | undefined,
  handleLower: string,
  input: StageAuthorInput,
  nowMs: number,
): StagingQueueItem {
  const isTerminal =
    existing && (existing.status === 'blocked' || existing.status === 'muted');
  const nextStatus: StagingQueueStatus =
    input.status ?? (isTerminal ? existing.status : 'pending');

  return {
    handleLower,
    userId: input.userId || existing?.userId,
    handle: input.handle.replace(/^@+/, '') || existing?.handle || handleLower,
    displayName: input.displayName || existing?.displayName || handleLower,
    avatarUrl: input.avatarUrl || existing?.avatarUrl,
    reason: input.reason || existing?.reason || '疑似低质/Bot 账号',
    dimensionId: input.dimensionId ?? existing?.dimensionId,
    confidence: Math.max(input.confidence, existing?.confidence ?? 0),
    sourceTweetId: input.sourceTweetId || existing?.sourceTweetId || '',
    sourceTweetSnippet: input.sourceTweetSnippet || existing?.sourceTweetSnippet || '',
    flaggedCount: Math.max(input.flaggedCount, existing?.flaggedCount ?? 1),
    status: nextStatus,
    addedAt: existing?.addedAt ?? nowMs,
    updatedAt: nowMs,
    executedAt: existing?.executedAt,
    lastError: nextStatus === 'pending' ? undefined : existing?.lastError,
  };
}

export async function upsertStagingQueueItem(
  input: StageAuthorInput,
  nowMs = Date.now(),
): Promise<StagingQueueItem> {
  const handleLower = normalizeHandle(input.handle);
  if (!handleLower) {
    throw new Error('Cannot enqueue staging item with empty handle');
  }

  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.STAGING_QUEUE, 'readwrite');
  const existing = await tx.store.get(handleLower);
  const item = computeNextStagingQueueItem(existing, handleLower, input, nowMs);

  await tx.store.put(item);
  await tx.done;
  return item;
}

export async function updateStagingQueueStatus(
  handle: string,
  status: StagingQueueStatus,
  extra?: { lastError?: string; executedAt?: number; nowMs?: number },
): Promise<StagingQueueItem | undefined> {
  const handleLower = normalizeHandle(handle);
  if (!handleLower) return undefined;

  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.STAGING_QUEUE, 'readwrite');
  const existing = await tx.store.get(handleLower);
  if (!existing) {
    await tx.done;
    return undefined;
  }

  const updated: StagingQueueItem = {
    ...existing,
    status,
    updatedAt: extra?.nowMs ?? Date.now(),
    executedAt: extra?.executedAt ?? existing.executedAt,
    lastError: extra?.lastError,
  };
  await tx.store.put(updated);
  await tx.done;
  return updated;
}

export async function removeStagingQueueItem(handle: string): Promise<void> {
  const handleLower = normalizeHandle(handle);
  if (!handleLower) return;
  const db = await getDb();
  await db.delete(XP_DB_STORES.STAGING_QUEUE, handleLower);
}

// ----------------------------------------------------------------------------
// 5. Action Audit Log (`action_audit_log`)
// ----------------------------------------------------------------------------

export async function appendAuditEntry(
  entry: Omit<ActionAuditEntry, 'id' | 'timestamp'> & { timestamp?: number },
): Promise<number> {
  const db = await getDb();
  const record: ActionAuditEntry = {
    ...entry,
    handleLower: entry.handleLower
      ? normalizeHandle(entry.handleLower)
      : entry.handle
        ? normalizeHandle(entry.handle)
        : undefined,
    timestamp: entry.timestamp ?? Date.now(),
  };
  return db.add(XP_DB_STORES.ACTION_AUDIT_LOG, record);
}

export async function listRecentAuditEntries(limit = 50): Promise<ActionAuditEntry[]> {
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.ACTION_AUDIT_LOG, 'readonly');
  const index = tx.store.index('by_timestamp');
  const results: ActionAuditEntry[] = [];
  let cursor = await index.openCursor(null, 'prev');
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return results;
}

export async function pruneAuditLog(maxEntries = 500): Promise<number> {
  const keepCount = Math.max(0, Math.floor(maxEntries));
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.ACTION_AUDIT_LOG, 'readwrite');
  if (keepCount === 0) {
    const count = await tx.store.count();
    if (count > 0) {
      await tx.store.clear();
    }
    await tx.done;
    return count;
  }

  const index = tx.store.index('by_timestamp');
  let cursor = await index.openKeyCursor(null, 'prev');
  if (!cursor) {
    await tx.done;
    return 0;
  }

  cursor = await cursor.advance(keepCount);
  if (!cursor) {
    await tx.done;
    return 0;
  }

  const cutoffTimestamp = cursor.key;
  const keysToDelete: number[] = [];
  while (cursor && cursor.key === cutoffTimestamp) {
    keysToDelete.push(cursor.primaryKey);
    cursor = await cursor.continue();
  }

  if (cursor) {
    const olderKeys = await index.getAllKeys(IDBKeyRange.upperBound(cutoffTimestamp, true));
    for (const pk of olderKeys) {
      keysToDelete.push(pk);
    }
  }

  if (keysToDelete.length > 0) {
    keysToDelete.sort((a, b) => a - b);
    const deletePromises: Array<Promise<void>> = [];
    let rangeStart = keysToDelete[0]!;
    let rangeEnd = rangeStart;

    for (let i = 1; i < keysToDelete.length; i++) {
      const pk = keysToDelete[i]!;
      if (Number.isInteger(rangeEnd) && Number.isInteger(pk) && pk === rangeEnd + 1) {
        rangeEnd = pk;
      } else {
        deletePromises.push(
          rangeStart === rangeEnd
            ? tx.store.delete(rangeStart)
            : tx.store.delete(IDBKeyRange.bound(rangeStart, rangeEnd)),
        );
        rangeStart = pk;
        rangeEnd = pk;
      }
    }
    deletePromises.push(
      rangeStart === rangeEnd
        ? tx.store.delete(rangeStart)
        : tx.store.delete(IDBKeyRange.bound(rangeStart, rangeEnd)),
    );
    await Promise.all(deletePromises);
  }

  await tx.done;
  return keysToDelete.length;
}

// ----------------------------------------------------------------------------
// 6. Daily Usage & Token Accounting (`daily_usage`)
// ----------------------------------------------------------------------------

export function getLocalDateKey(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export async function getDailyUsage(dateKey = getLocalDateKey()): Promise<DailyUsageStats> {
  const db = await getDb();
  const existing = await db.get(XP_DB_STORES.DAILY_USAGE, dateKey);
  return existing
    ? { ...existing, aiBotsCaught: existing.aiBotsCaught ?? 0 }
    : createEmptyDailyUsage(dateKey);
}

function computeNextDailyUsage(
  existing: DailyUsageStats | undefined,
  delta: Partial<Omit<DailyUsageStats, 'date'>>,
  dateKey: string,
): DailyUsageStats {
  const base = existing ?? createEmptyDailyUsage(dateKey);
  return {
    date: dateKey,
    textInputTokens: base.textInputTokens + (delta.textInputTokens ?? 0),
    imageInputTokens: base.imageInputTokens + (delta.imageInputTokens ?? 0),
    stage1Calls: base.stage1Calls + (delta.stage1Calls ?? 0),
    stage2Calls: base.stage2Calls + (delta.stage2Calls ?? 0),
    cacheHits: base.cacheHits + (delta.cacheHits ?? 0),
    localMuteHits: base.localMuteHits + (delta.localMuteHits ?? 0),
    hiddenTweets: base.hiddenTweets + (delta.hiddenTweets ?? 0),
    aiBotsCaught: (base.aiBotsCaught ?? 0) + (delta.aiBotsCaught ?? 0),
    stagedAuthors: base.stagedAuthors + (delta.stagedAuthors ?? 0),
    nativeBlocksExecuted: base.nativeBlocksExecuted + (delta.nativeBlocksExecuted ?? 0),
    nativeMutesExecuted: base.nativeMutesExecuted + (delta.nativeMutesExecuted ?? 0),
    estimatedCostUsd: Number(
      (base.estimatedCostUsd + (delta.estimatedCostUsd ?? 0)).toFixed(6),
    ),
  };
}

export async function incrementDailyUsage(
  delta: Partial<Omit<DailyUsageStats, 'date'>>,
  dateKey = getLocalDateKey(),
): Promise<DailyUsageStats> {
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.DAILY_USAGE, 'readwrite');
  const existing = await tx.store.get(dateKey);
  const updated = computeNextDailyUsage(existing, delta, dateKey);

  await tx.store.put(updated);
  await tx.done;
  return updated;
}

// ----------------------------------------------------------------------------
// 7. Batched Post-Evaluation Commit
// ----------------------------------------------------------------------------

export interface EvaluationFlaggedEvent {
  result: TweetEvaluationResult;
  avatarUrl?: string;
  isAiBot?: boolean;
  isHype?: boolean;
}

export interface CommitEvaluationBatchParams {
  flaggedEvents: EvaluationFlaggedEvent[];
  escalation: {
    enabled: boolean;
    repeatOffenderThreshold: number;
    autoLocalMute: boolean;
    autoStageForBlock: boolean;
  };
  decisionsToPersist: TweetEvaluationResult[];
  usageDelta?: Partial<Omit<DailyUsageStats, 'date'>>;
  nowMs: number;
  dateKey?: string;
}

export interface CommitEvaluationBatchResult {
  newlyStagedHandles: string[];
  escalatedHandles: string[];
  stagedAuthorsDelta: number;
}

export async function commitEvaluationBatch(
  params: CommitEvaluationBatchParams,
): Promise<CommitEvaluationBatchResult> {
  const baseUsage = params.usageDelta;
  const hasBaseUsage = Boolean(
    baseUsage &&
      ((baseUsage.stage1Calls ?? 0) > 0 ||
        (baseUsage.cacheHits ?? 0) > 0 ||
        (baseUsage.localMuteHits ?? 0) > 0 ||
        (baseUsage.hiddenTweets ?? 0) > 0 ||
        (baseUsage.aiBotsCaught ?? 0) > 0 ||
        (baseUsage.stagedAuthors ?? 0) > 0),
  );

  if (
    params.flaggedEvents.length === 0 &&
    params.decisionsToPersist.length === 0 &&
    !hasBaseUsage
  ) {
    return { newlyStagedHandles: [], escalatedHandles: [], stagedAuthorsDelta: 0 };
  }

  const dateKey = params.dateKey ?? getLocalDateKey();
  const uniqueFlaggedHandles = Array.from(
    new Set(
      params.flaggedEvents
        .map((e) => normalizeHandle(e.result.authorHandleLower || e.result.authorHandle))
        .filter(Boolean),
    ),
  );

  const db = await getDb();
  const tx = db.transaction(
    [
      XP_DB_STORES.AUTHOR_REPUTATION,
      XP_DB_STORES.STAGING_QUEUE,
      XP_DB_STORES.ACTION_AUDIT_LOG,
      XP_DB_STORES.TWEET_DECISIONS,
      XP_DB_STORES.DAILY_USAGE,
    ],
    'readwrite',
  );

  const repStore = tx.objectStore(XP_DB_STORES.AUTHOR_REPUTATION);
  const stagingStore = tx.objectStore(XP_DB_STORES.STAGING_QUEUE);
  const auditStore = tx.objectStore(XP_DB_STORES.ACTION_AUDIT_LOG);
  const decisionsStore = tx.objectStore(XP_DB_STORES.TWEET_DECISIONS);
  const usageStore = tx.objectStore(XP_DB_STORES.DAILY_USAGE);

  const [existingReps, existingStaging, existingUsage] = await Promise.all([
    Promise.all(uniqueFlaggedHandles.map((h) => repStore.get(h))),
    Promise.all(uniqueFlaggedHandles.map((h) => stagingStore.get(h))),
    hasBaseUsage || uniqueFlaggedHandles.length > 0 ? usageStore.get(dateKey) : Promise.resolve(undefined),
  ]);

  const repCache = new Map<string, AuthorReputation | undefined>();
  const stagingCache = new Map<string, StagingQueueItem | undefined>();
  for (let i = 0; i < uniqueFlaggedHandles.length; i++) {
    const handle = uniqueFlaggedHandles[i]!;
    repCache.set(handle, existingReps[i]);
    stagingCache.set(handle, existingStaging[i]);
  }

  const dirtyReps = new Map<string, AuthorReputation>();
  const dirtyStaging = new Map<string, StagingQueueItem>();
  const auditEntriesToAdd: ActionAuditEntry[] = [];
  const newlyStagedHandles: string[] = [];
  const escalatedHandles: string[] = [];
  let stagedAuthorsDelta = 0;

  for (const event of params.flaggedEvents) {
    const res = event.result;
    const handleLower = normalizeHandle(res.authorHandleLower || res.authorHandle);
    if (!handleLower) continue;

    const flagRes = computeNextAuthorReputation(
      repCache.get(handleLower),
      handleLower,
      {
        handle: res.authorHandle,
        displayName: res.authorDisplayName,
        userId: res.authorUserId,
        avatarUrl: event.avatarUrl,
        reason: res.primaryReason ?? '低质/营销内容',
        isAiBot: event.isAiBot,
        isHype: event.isHype,
        tweetId: res.tweetId,
        repeatThreshold: params.escalation.repeatOffenderThreshold,
        autoLocalMute: params.escalation.enabled && params.escalation.autoLocalMute,
        nowMs: params.nowMs,
      },
      params.nowMs,
    );

    repCache.set(handleLower, flagRes.reputation);
    dirtyReps.set(handleLower, flagRes.reputation);

    if (flagRes.justAutoLocalMuted) {
      res.escalatedAuthor = true;
      escalatedHandles.push(handleLower);
      auditEntriesToAdd.push({
        timestamp: params.nowMs,
        action: 'local_mute',
        handle: res.authorHandle,
        handleLower,
        userId: res.authorUserId,
        tweetId: res.tweetId,
        method: 'system',
        success: true,
        detail: `累犯达到 ${flagRes.reputation.flaggedCount} 次，已自动启用本地屏蔽（$0 API 消耗）`,
      });
    }

    const shouldStage =
      res.action === 'stage_block' ||
      (params.escalation.enabled &&
        params.escalation.autoStageForBlock &&
        flagRes.crossedThreshold);

    if (shouldStage) {
      const reason =
        flagRes.crossedThreshold && res.action !== 'stage_block'
          ? `高频累犯（${flagRes.reputation.flaggedCount} 次）：${res.primaryReason ?? '低质内容'}`
          : (res.primaryReason ?? '疑似 AI 自动回复 Bot');

      const nextStaging = computeNextStagingQueueItem(
        stagingCache.get(handleLower),
        handleLower,
        {
          handle: res.authorHandle,
          userId: res.authorUserId,
          displayName: res.authorDisplayName,
          avatarUrl: event.avatarUrl,
          reason,
          dimensionId: res.primaryDimensionId,
          confidence: res.primaryProbability ?? 0.85,
          sourceTweetId: res.tweetId,
          sourceTweetSnippet: res.tweetSnippet,
          flaggedCount: flagRes.reputation.flaggedCount,
        },
        params.nowMs,
      );

      stagingCache.set(handleLower, nextStaging);
      dirtyStaging.set(handleLower, nextStaging);
      stagedAuthorsDelta++;
      newlyStagedHandles.push(handleLower);

      auditEntriesToAdd.push({
        timestamp: params.nowMs,
        action: 'stage_enqueue',
        handle: res.authorHandle,
        handleLower,
        userId: res.authorUserId,
        tweetId: res.tweetId,
        method: 'system',
        success: true,
        detail: reason,
      });
    }
  }

  const writePromises: Array<Promise<unknown>> = [];
  for (const rep of dirtyReps.values()) {
    writePromises.push(repStore.put(rep));
  }
  for (const item of dirtyStaging.values()) {
    writePromises.push(stagingStore.put(item));
  }
  for (const entry of auditEntriesToAdd) {
    writePromises.push(auditStore.add(entry));
  }
  for (const decision of params.decisionsToPersist) {
    writePromises.push(decisionsStore.put(decision));
  }

  if (hasBaseUsage || stagedAuthorsDelta > 0) {
    const mergedUsageDelta: Partial<Omit<DailyUsageStats, 'date'>> = {
      ...baseUsage,
      stagedAuthors: (baseUsage?.stagedAuthors ?? 0) + stagedAuthorsDelta,
    };
    const updatedUsage = computeNextDailyUsage(existingUsage, mergedUsageDelta, dateKey);
    writePromises.push(usageStore.put(updatedUsage));
  }

  await Promise.all(writePromises);
  await tx.done;

  return {
    newlyStagedHandles,
    escalatedHandles,
    stagedAuthorsDelta,
  };
}

export async function getRecentDailyUsage(days = 7, nowMs = Date.now()): Promise<DailyUsageStats[]> {
  const dateKeys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    dateKeys.push(getLocalDateKey(nowMs - i * 24 * 60 * 60 * 1000));
  }
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.DAILY_USAGE, 'readonly');
  const rows = await Promise.all(dateKeys.map((key) => tx.store.get(key)));
  await tx.done;

  return dateKeys.map((key, idx) => {
    const row = rows[idx];
    return row ? { ...row, aiBotsCaught: row.aiBotsCaught ?? 0 } : createEmptyDailyUsage(key);
  });
}

export async function clearAllData(): Promise<void> {
  const db = await getDb();
  const storeNames = [
    XP_DB_STORES.TWEET_DECISIONS,
    XP_DB_STORES.FACT_CHECKS,
    XP_DB_STORES.AUTHOR_REPUTATION,
    XP_DB_STORES.STAGING_QUEUE,
    XP_DB_STORES.ACTION_AUDIT_LOG,
    XP_DB_STORES.DAILY_USAGE,
  ] as const;
  const tx = db.transaction([...storeNames], 'readwrite');
  await Promise.all(storeNames.map((name) => tx.objectStore(name).clear()));
  await tx.done;
}
