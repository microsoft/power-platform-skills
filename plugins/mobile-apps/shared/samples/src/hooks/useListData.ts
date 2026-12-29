/**
 * useListData — eliminates the load/refresh/error boilerplate from every list screen.
 *
 * Usage:
 *   const { items, loading, refreshing, error, onRefresh, refetch } = useListData(
 *     () => CategoryService.getAll({ orderBy: ['name asc'], top: 50 }),
 *     { mockData: MOCK_CATEGORIES }
 *   );
 *
 * For unbounded Dataverse tables such as inspections, visits, work orders, or
 * tickets, use `useCursorListData` instead.
 */

import { useState, useCallback, useRef } from 'react';
import { useFocusEffect } from 'expo-router';

interface ServiceResult<T> {
  data?: T[] | null;
  error?: { message?: string } | unknown;
}

interface UseListDataOptions<T> {
  /** Fallback for an empty result or an error before any rows have loaded */
  mockData?: T[];
  /** Skip auto-fetch on focus (useful for dependent queries) */
  manual?: boolean;
}

interface UseListDataReturn<T> {
  items: T[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  onRefresh: () => void;
  refetch: () => void;
}

export function useListData<T>(
  fetchFn: () => Promise<ServiceResult<T>>,
  opts?: UseListDataOptions<T>,
): UseListDataReturn<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(!opts?.manual);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Latch caller-supplied values in refs so deps stay stable across renders.
  // Callers typically pass inline closures and fresh opts objects — without
  // refs the useCallback deps churn on every render causing an infinite loop.
  const fetchRef = useRef(fetchFn);
  fetchRef.current = fetchFn;
  const mockDataRef = useRef(opts?.mockData);
  mockDataRef.current = opts?.mockData;
  const manualRef = useRef(opts?.manual);
  manualRef.current = opts?.manual;
  const requestId = useRef(0);
  const focused = useRef(true);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!focused.current) return;
    const request = ++requestId.current;
    const useFallbackIfEmpty = () => {
      const fallback = mockDataRef.current;
      if (fallback) setItems(current => current.length > 0 ? current : fallback);
    };
    try {
      // Stale-while-revalidate: only show the full loading skeleton before the first load
      // succeeds, so returning from a detail screen never flashes a blank skeleton over visible rows.
      if (!isRefresh && !hasLoadedRef.current) setLoading(true);
      setError(null);

      const result = await fetchRef.current();
      if (request !== requestId.current || !focused.current) return;

      if (result.error) {
        const msg = typeof result.error === 'object' && result.error !== null && 'message' in result.error
          ? String((result.error as { message: string }).message)
          : 'Failed to load data';
        setError(msg);
        useFallbackIfEmpty();
      } else {
        const data = result.data ?? [];
        hasLoadedRef.current = true;
        setItems(data.length > 0 ? data : (mockDataRef.current ?? []));
      }
    } catch (e) {
      if (request !== requestId.current || !focused.current) return;
      setError(e instanceof Error ? e.message : 'Unexpected error');
      useFallbackIfEmpty();
    } finally {
      if (request === requestId.current && focused.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (!manualRef.current) {
        void load(false);
      }
      // Connector promises may not support AbortSignal; invalidate instead.
      // https://docs.expo.dev/versions/v55.0.0/sdk/router/#usefocuseffecteffect
      return () => {
        focused.current = false;
        requestId.current += 1;
        setLoading(false);
        setRefreshing(false);
      };
    }, [load]),
  );

  const onRefresh = useCallback(() => {
    if (!focused.current) return;
    setRefreshing(true);
    void load(true);
  }, [load]);

  const refetch = useCallback(() => {
    void load(false);
  }, [load]);

  return { items, loading, refreshing, error, onRefresh, refetch };
}
