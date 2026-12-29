/**
 * useFormDraft — debounced local draft autosave for multi-field or multi-step mobile forms.
 *
 * Prevents users from losing partially filled forms after incoming calls, app backgrounding,
 * or OS memory eviction. Persists JSON to `@react-native-async-storage/async-storage` (native
 * SQLite/files on iOS/Android, localStorage on web) with automatic expiry and race-free clearing.
 *
 * Usage:
 *   const { draft, hasDraft, saveDraft, clearDraft } = useFormDraft<InspectionDraft>('inspection:new');
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_PREFIX = 'powerapps:draft:';
const DEFAULT_DEBOUNCE_MS = 400;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface StoredDraft<T> {
  savedAt: number;
  values: T;
}

export interface UseFormDraftOptions {
  /** Debounce interval before flushing edits to storage (default 400ms). */
  debounceMs?: number;
  /** Maximum draft age before it is automatically discarded (default 7 days). */
  maxAgeMs?: number;
}

export interface UseFormDraftReturn<T> {
  draft: T | null;
  hasDraft: boolean;
  savedAt: number | null;
  loading: boolean;
  saveDraft: (values: T) => void;
  clearDraft: () => Promise<void>;
}

export function useFormDraft<T extends Record<string, unknown>>(
  draftKey: string,
  options?: UseFormDraftOptions,
): UseFormDraftReturn<T> {
  const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const storageKey = `${STORAGE_PREFIX}${draftKey}`;

  const [draft, setDraft] = useState<T | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPayloadRef = useRef<StoredDraft<T> | null>(null);
  // Monotonic token so a clearDraft() cancels any in-flight load or debounced write.
  const versionRef = useRef(0);

  useEffect(() => {
    let active = true;
    const token = ++versionRef.current;
    setLoading(true);

    AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!active || token !== versionRef.current) return;
        if (!raw) {
          setDraft(null);
          setSavedAt(null);
          return;
        }
        try {
          const parsed = JSON.parse(raw) as Partial<StoredDraft<T>>;
          const ts = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
          const isExpired = maxAgeMs > 0 && Date.now() - ts > maxAgeMs;
          if (!parsed.values || typeof parsed.values !== 'object' || isExpired) {
            void AsyncStorage.removeItem(storageKey).catch(() => {});
            setDraft(null);
            setSavedAt(null);
            return;
          }
          setDraft(parsed.values);
          setSavedAt(ts);
        } catch {
          void AsyncStorage.removeItem(storageKey).catch(() => {});
          setDraft(null);
          setSavedAt(null);
        }
      })
      .catch(() => {
        if (!active || token !== versionRef.current) return;
        setDraft(null);
        setSavedAt(null);
      })
      .finally(() => {
        // Always clear `loading` while mounted, even if saveDraft/clearDraft bumped `versionRef`
        // while the initial read was in flight.
        if (active) setLoading(false);
      });

    const flushPending = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (pendingPayloadRef.current) {
        const pending = pendingPayloadRef.current;
        pendingPayloadRef.current = null;
        void AsyncStorage.setItem(storageKey, JSON.stringify(pending)).catch(() => {});
      }
    };

    // Backgrounding a native app does not unmount React trees; flush pending debounced edits
    // immediately on inactive/background transitions so OS eviction never loses keystrokes.
    const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'inactive' || nextState === 'background') {
        flushPending();
      }
    });

    return () => {
      active = false;
      appStateSub.remove();
      flushPending();
    };
  }, [maxAgeMs, storageKey]);

  const saveDraft = useCallback(
    (values: T) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      const token = ++versionRef.current;
      const now = Date.now();
      const payload: StoredDraft<T> = { savedAt: now, values };
      pendingPayloadRef.current = payload;
      setDraft(values);
      setSavedAt(now);
      setLoading(false);

      const persist = () => {
        timerRef.current = null;
        if (token !== versionRef.current) return;
        pendingPayloadRef.current = null;
        void AsyncStorage.setItem(storageKey, JSON.stringify(payload)).catch(() => {});
      };

      if (debounceMs <= 0) {
        persist();
      } else {
        timerRef.current = setTimeout(persist, debounceMs);
      }
    },
    [debounceMs, storageKey],
  );

  const clearDraft = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingPayloadRef.current = null;
    versionRef.current += 1;
    setDraft(null);
    setSavedAt(null);
    setLoading(false);
    try {
      await AsyncStorage.removeItem(storageKey);
    } catch {
      // Storage cleanup must never break form submission or discard.
    }
  }, [storageKey]);

  return {
    draft,
    hasDraft: draft !== null,
    savedAt,
    loading,
    saveDraft,
    clearDraft,
  };
}
