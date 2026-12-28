import { useCallback, useEffect, useRef, useState } from 'react';
import { XP_STORAGE_KEYS } from '@shared/constants';
import { mergeSettingsPatch, sanitizeSettings } from '@shared/storage';
import type {
  BatchExecutionState,
  CircuitBreakerState,
  DashboardSnapshot,
  DeepPartial,
  ExtensionSettings,
  FactCheckResult,
  NativeActionPreference,
  NormalizedTweet,
  StageAuthorInput,
} from '@shared/types';
import { sendRuntimeMessage, subscribeBroadcastEvents } from './runtime';

export interface MutationOutcome {
  ok: boolean;
  error?: string;
}

export interface UseDashboardOptions {
  recentLimit?: number;
}

export interface UseDashboardReturn {
  snapshot: DashboardSnapshot | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: (silent?: boolean) => Promise<void>;
  updateSettings: (patch: DeepPartial<ExtensionSettings>) => Promise<MutationOutcome>;
  toggleEnabled: () => Promise<MutationOutcome>;
  trustAuthor: (input: {
    handle: string;
    displayName?: string;
    userId?: string;
    tweetId?: string;
  }) => Promise<MutationOutcome>;
  untrustAuthor: (handle: string) => Promise<MutationOutcome>;
  localMuteAuthor: (input: {
    handle: string;
    displayName?: string;
    userId?: string;
    tweetId?: string;
    reason?: string;
  }) => Promise<MutationOutcome>;
  localUnmuteAuthor: (handle: string) => Promise<MutationOutcome>;
  stageAuthor: (item: StageAuthorInput) => Promise<MutationOutcome>;
  dismissStagedAuthor: (handle: string) => Promise<MutationOutcome>;
  removeStagedAuthor: (handle: string) => Promise<MutationOutcome>;
  executeSingleAction: (
    handle: string,
    actionType: NativeActionPreference,
    sourceTweetId?: string,
  ) => Promise<MutationOutcome>;
  startBatch: (
    actionType: NativeActionPreference,
    handles?: string[],
  ) => Promise<MutationOutcome>;
  pauseBatch: () => Promise<MutationOutcome>;
  resumeBatch: () => Promise<MutationOutcome>;
  cancelBatch: () => Promise<MutationOutcome>;
  resetCircuitBreaker: () => Promise<MutationOutcome>;
  requestFactCheck: (
    tweet: NormalizedTweet,
    forceRefresh?: boolean,
  ) => Promise<{ ok: true; result: FactCheckResult } | { ok: false; error: string }>;
}

export function useDashboard(options?: UseDashboardOptions): UseDashboardReturn {
  const recentLimit = options?.recentLimit;
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef<boolean>(true);
  const dirtyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) {
        setRefreshing(true);
      }
      const res = await sendRuntimeMessage({
        type: 'GET_DASHBOARD_SNAPSHOT',
        recentLimit,
      });
      if (!mountedRef.current) return;

      if (res.ok) {
        const sanitizedSnapshot: DashboardSnapshot = {
          ...res.data.snapshot,
          settings: sanitizeSettings(res.data.snapshot.settings),
        };
        setSnapshot(sanitizedSnapshot);
        setError(null);
      } else {
        setError(res.error);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [recentLimit],
  );

  useEffect(() => {
    mountedRef.current = true;
    void refresh(false);

    const scheduleRefresh = () => {
      if (dirtyTimerRef.current) clearTimeout(dirtyTimerRef.current);
      dirtyTimerRef.current = setTimeout(() => {
        void refresh(true);
      }, 120);
    };

    const unsubBroadcast = subscribeBroadcastEvents((event) => {
      if (!mountedRef.current) return;
      if (event.type === 'XP_BROADCAST_BATCH_STATE') {
        setSnapshot((prev) => (prev ? { ...prev, batchState: event.state } : prev));
        return;
      }
      if (event.type === 'XP_BROADCAST_CIRCUIT_BREAKER') {
        setSnapshot((prev) => (prev ? { ...prev, circuitBreaker: event.state } : prev));
        return;
      }
      if (event.type === 'XP_BROADCAST_DASHBOARD_DIRTY') {
        scheduleRefresh();
      }
    });

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (!mountedRef.current || areaName !== 'local') return;

      const settingsChange = changes[XP_STORAGE_KEYS.SETTINGS];
      if (settingsChange?.newValue !== undefined) {
        const nextSettings = sanitizeSettings(settingsChange.newValue);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
      }

      const cbChange = changes[XP_STORAGE_KEYS.CIRCUIT_BREAKER];
      if (cbChange?.newValue && typeof cbChange.newValue === 'object') {
        const nextCb = cbChange.newValue as CircuitBreakerState;
        setSnapshot((prev) => (prev ? { ...prev, circuitBreaker: nextCb } : prev));
      }

      const batchChange = changes[XP_STORAGE_KEYS.BATCH_STATE];
      if (batchChange?.newValue && typeof batchChange.newValue === 'object') {
        const nextBatch = batchChange.newValue as BatchExecutionState;
        setSnapshot((prev) => (prev ? { ...prev, batchState: nextBatch } : prev));
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      mountedRef.current = false;
      unsubBroadcast();
      if (dirtyTimerRef.current) {
        clearTimeout(dirtyTimerRef.current);
      }
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, [refresh]);

  const updateSettings = useCallback(
    async (patch: DeepPartial<ExtensionSettings>): Promise<MutationOutcome> => {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              settings: mergeSettingsPatch(prev.settings, patch),
            }
          : prev,
      );

      const res = await sendRuntimeMessage({ type: 'UPDATE_SETTINGS', patch });
      if (!mountedRef.current) return { ok: res.ok, error: res.ok ? undefined : res.error };

      if (res.ok) {
        const nextSettings = sanitizeSettings(res.data.settings);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
        return { ok: true };
      }
      void refresh(true);
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const toggleEnabled = useCallback(async (): Promise<MutationOutcome> => {
    const currentEnabled = snapshot?.settings.enabled ?? true;
    return updateSettings({ enabled: !currentEnabled, snoozeUntil: 0 });
  }, [snapshot?.settings.enabled, updateSettings]);

  const trustAuthor = useCallback(
    async (input: {
      handle: string;
      displayName?: string;
      userId?: string;
      tweetId?: string;
    }): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'TRUST_AUTHOR', ...input });
      if (res.ok) {
        const nextSettings = sanitizeSettings(res.data.settings);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const untrustAuthor = useCallback(
    async (handle: string): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'UNTRUST_AUTHOR', handle });
      if (res.ok) {
        const nextSettings = sanitizeSettings(res.data.settings);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const localMuteAuthor = useCallback(
    async (input: {
      handle: string;
      displayName?: string;
      userId?: string;
      tweetId?: string;
      reason?: string;
    }): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'LOCAL_MUTE_AUTHOR', ...input });
      if (res.ok) {
        const nextSettings = sanitizeSettings(res.data.settings);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const localUnmuteAuthor = useCallback(
    async (handle: string): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'LOCAL_UNMUTE_AUTHOR', handle });
      if (res.ok) {
        const nextSettings = sanitizeSettings(res.data.settings);
        setSnapshot((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const stageAuthor = useCallback(
    async (item: StageAuthorInput): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'STAGE_AUTHOR', item });
      if (res.ok) {
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const dismissStagedAuthor = useCallback(
    async (handle: string): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'DISMISS_STAGED_AUTHOR', handle });
      if (res.ok) {
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                stagingQueue: prev.stagingQueue.map((item) =>
                  item.handleLower === res.data.handleLower
                    ? { ...item, status: 'dismissed' as const }
                    : item,
                ),
              }
            : prev,
        );
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const removeStagedAuthor = useCallback(
    async (handle: string): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({ type: 'REMOVE_STAGED_AUTHOR', handle });
      if (res.ok) {
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                stagingQueue: prev.stagingQueue.filter(
                  (item) => item.handleLower !== res.data.handleLower,
                ),
              }
            : prev,
        );
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const executeSingleAction = useCallback(
    async (
      handle: string,
      actionType: NativeActionPreference,
      sourceTweetId?: string,
    ): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({
        type: 'EXECUTE_SINGLE_NATIVE_ACTION',
        handle,
        actionType,
        sourceTweetId,
      });
      if (res.ok) {
        void refresh(true);
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  const startBatch = useCallback(
    async (
      actionType: NativeActionPreference,
      handles?: string[],
    ): Promise<MutationOutcome> => {
      const res = await sendRuntimeMessage({
        type: 'START_BATCH_EXECUTION',
        actionType,
        handles,
      });
      if (res.ok) {
        setSnapshot((prev) => (prev ? { ...prev, batchState: res.data.state } : prev));
        return { ok: true };
      }
      return { ok: false, error: res.error };
    },
    [],
  );

  const pauseBatch = useCallback(async (): Promise<MutationOutcome> => {
    const res = await sendRuntimeMessage({ type: 'PAUSE_BATCH_EXECUTION' });
    if (res.ok) {
      setSnapshot((prev) => (prev ? { ...prev, batchState: res.data.state } : prev));
      return { ok: true };
    }
    return { ok: false, error: res.error };
  }, []);

  const resumeBatch = useCallback(async (): Promise<MutationOutcome> => {
    const res = await sendRuntimeMessage({ type: 'RESUME_BATCH_EXECUTION' });
    if (res.ok) {
      setSnapshot((prev) => (prev ? { ...prev, batchState: res.data.state } : prev));
      return { ok: true };
    }
    return { ok: false, error: res.error };
  }, []);

  const cancelBatch = useCallback(async (): Promise<MutationOutcome> => {
    const res = await sendRuntimeMessage({ type: 'CANCEL_BATCH_EXECUTION' });
    if (res.ok) {
      setSnapshot((prev) => (prev ? { ...prev, batchState: res.data.state } : prev));
      void refresh(true);
      return { ok: true };
    }
    return { ok: false, error: res.error };
  }, [refresh]);

  const resetCircuitBreaker = useCallback(async (): Promise<MutationOutcome> => {
    const res = await sendRuntimeMessage({ type: 'RESET_CIRCUIT_BREAKER' });
    if (res.ok) {
      setSnapshot((prev) =>
        prev ? { ...prev, circuitBreaker: res.data.circuitBreaker } : prev,
      );
      return { ok: true };
    }
    return { ok: false, error: res.error };
  }, []);

  const requestFactCheck = useCallback(
    async (
      tweet: NormalizedTweet,
      forceRefresh = false,
    ): Promise<{ ok: true; result: FactCheckResult } | { ok: false; error: string }> => {
      const res = await sendRuntimeMessage({
        type: 'REQUEST_FACT_CHECK',
        tweet,
        forceRefresh,
      });
      if (res.ok) {
        void refresh(true);
        return { ok: true, result: res.data.result };
      }
      return { ok: false, error: res.error };
    },
    [refresh],
  );

  return {
    snapshot,
    loading,
    refreshing,
    error,
    refresh,
    updateSettings,
    toggleEnabled,
    trustAuthor,
    untrustAuthor,
    localMuteAuthor,
    localUnmuteAuthor,
    stageAuthor,
    dismissStagedAuthor,
    removeStagedAuthor,
    executeSingleAction,
    startBatch,
    pauseBatch,
    resumeBatch,
    cancelBatch,
    resetCircuitBreaker,
    requestFactCheck,
  };
}
