/**
 * useSelection — multi-select batch state for operational lists (long-press or Select toggle).
 *
 * Pair with `<SelectionBar count={selectedCount} actions={[...]} onClear={clear} />` from `@/components`.
 */

import { useCallback, useMemo, useState } from 'react';

export interface UseSelectionReturn<T extends string = string> {
  selectedIds: T[];
  selectedCount: number;
  isSelecting: boolean;
  isSelected: (id: T) => boolean;
  toggle: (id: T) => void;
  selectAll: (ids: readonly T[]) => void;
  clear: () => void;
}

export function useSelection<T extends string = string>(): UseSelectionReturn<T> {
  const [selectedSet, setSelectedSet] = useState<ReadonlySet<T>>(() => new Set<T>());

  const toggle = useCallback((id: T) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAll = useCallback((ids: readonly T[]) => {
    setSelectedSet(new Set(ids));
  }, []);

  const clear = useCallback(() => {
    setSelectedSet((prev) => (prev.size === 0 ? prev : new Set<T>()));
  }, []);

  const isSelected = useCallback((id: T) => selectedSet.has(id), [selectedSet]);
  const selectedIds = useMemo(() => Array.from(selectedSet), [selectedSet]);

  return {
    selectedIds,
    selectedCount: selectedSet.size,
    isSelecting: selectedSet.size > 0,
    isSelected,
    toggle,
    selectAll,
    clear,
  };
}
