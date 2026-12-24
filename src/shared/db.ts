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
      upgrade(db) {
        if (!db.objectStoreNames.contains(XP_DB_STORES.TWEET_DECISIONS)) {
          const store = db.createObjectStore(XP_DB_STORES.TWEET_DECISIONS, {
            keyPath: 'tweetId',
          });
          store.createIndex('by_evaluatedAt', 'evaluatedAt');
          store.createIndex('by_author', 'authorHandleLower');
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
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.TWEET_DECISIONS, 'readonly');
  const index = tx.store.index('by_evaluatedAt');
  const results: TweetEvaluationResult[] = [];
  let cursor = await index.openCursor(null, 'prev');
  while (cursor && results.length < limit) {
    if (cursor.value.action === 'collapse' || cursor.value.action === 'stage_block') {
      results.push(cursor.value);
    }
    cursor = await cursor.continue();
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

  await tx.store.put(updated);
  await tx.done;

  return {
    reputation: updated,
    crossedThreshold,
    justAutoLocalMuted,
  };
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
  const all = await db.getAll(XP_DB_STORES.STAGING_QUEUE);
  const filtered =
    statusFilter && statusFilter.length > 0
      ? all.filter((item) => statusFilter.includes(item.status))
      : all;
  return filtered.sort((a, b) => b.updatedAt - a.updatedAt);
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

  const isTerminal =
    existing && (existing.status === 'blocked' || existing.status === 'muted');
  const nextStatus: StagingQueueStatus =
    input.status ?? (isTerminal ? existing.status : 'pending');

  const item: StagingQueueItem = {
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
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.ACTION_AUDIT_LOG, 'readwrite');
  const index = tx.store.index('by_timestamp');
  let cursor = await index.openCursor(null, 'prev');
  let seen = 0;
  let deleted = 0;
  while (cursor) {
    seen++;
    if (seen > maxEntries) {
      await cursor.delete();
      deleted++;
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  return deleted;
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

export async function incrementDailyUsage(
  delta: Partial<Omit<DailyUsageStats, 'date'>>,
  dateKey = getLocalDateKey(),
): Promise<DailyUsageStats> {
  const db = await getDb();
  const tx = db.transaction(XP_DB_STORES.DAILY_USAGE, 'readwrite');
  const existing = (await tx.store.get(dateKey)) ?? createEmptyDailyUsage(dateKey);

  const updated: DailyUsageStats = {
    date: dateKey,
    textInputTokens: existing.textInputTokens + (delta.textInputTokens ?? 0),
    imageInputTokens: existing.imageInputTokens + (delta.imageInputTokens ?? 0),
    stage1Calls: existing.stage1Calls + (delta.stage1Calls ?? 0),
    stage2Calls: existing.stage2Calls + (delta.stage2Calls ?? 0),
    cacheHits: existing.cacheHits + (delta.cacheHits ?? 0),
    localMuteHits: existing.localMuteHits + (delta.localMuteHits ?? 0),
    hiddenTweets: existing.hiddenTweets + (delta.hiddenTweets ?? 0),
    aiBotsCaught: (existing.aiBotsCaught ?? 0) + (delta.aiBotsCaught ?? 0),
    stagedAuthors: existing.stagedAuthors + (delta.stagedAuthors ?? 0),
    nativeBlocksExecuted: existing.nativeBlocksExecuted + (delta.nativeBlocksExecuted ?? 0),
    nativeMutesExecuted: existing.nativeMutesExecuted + (delta.nativeMutesExecuted ?? 0),
    estimatedCostUsd: Number(
      (existing.estimatedCostUsd + (delta.estimatedCostUsd ?? 0)).toFixed(6),
    ),
  };

  await tx.store.put(updated);
  await tx.done;
  return updated;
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
