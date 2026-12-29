/**
 * A list of challans or credit notes, a page at a time: the first page whenever a filter changes, the next on
 * "Load more". Asked only when the tab is open, never on a timer (the Neon compute budget).
 */
import { useEffect, useRef, useState } from "react";
import type { PaginatedResponse } from "@/types/api";

export function usePagedList<T>(load: (page: number) => Promise<PaginatedResponse<T>>, deps: unknown[]) {
  const [state, setState] = useState({ rows: [] as T[], count: 0, more: false, page: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  // Only the newest request's answer lands: a filter changed meanwhile drops an older one.
  const run = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const key = JSON.stringify(deps);

  const fetchPage = (page: number, append: boolean) => {
    const mine = append ? run.current : ++run.current;
    setLoading(true);
    loadRef.current(page)
      .then((data) => {
        if (mine !== run.current) return;
        const rows = data?.results ?? [];
        setState((s) => ({ rows: append ? [...s.rows, ...rows] : rows, count: data?.count ?? rows.length, more: !!data?.next, page }));
        setError(null);
      })
      .catch((e) => mine === run.current && setError(e))
      .finally(() => mine === run.current && setLoading(false));
  };

  // A new filter (its key) or a reload asks for the first page again.
  useEffect(() => fetchPage(1, false), [key, tick]);

  return {
    ...state,
    loading,
    error,
    loadMore: () => fetchPage(state.page + 1, true),
    reload: () => setTick((t) => t + 1),
  };
}
