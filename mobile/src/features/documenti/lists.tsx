import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { Page } from '@/api/practices';

import { LoadProblem } from '@/design-system/LoadProblem';
import { useSession } from '@/session/session';

/** Il testo cercato, quando la persona smette di scrivere. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return settled.trim();
}

/** Le pagine già lette in un elenco solo: se intanto l'ordine cambia, una voce può ripetersi. */
export function useList<T extends { id: string }>(key: unknown[], path: string, enabled: boolean) {
  const { api } = useSession();
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => api<Page<T>>(`${path}&page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    enabled,
  });
  const items = [
    ...new Map((query.data?.pages ?? []).flatMap((p) => p.items).map((i) => [i.id, i])).values(),
  ];
  return { query, items };
}

export function ListState({
  list,
  empty,
}: {
  list: ReturnType<typeof useList<{ id: string }>>;
  empty: string;
}) {
  const { query, items } = list;
  if (query.isPending) return <p className="documenti__status">Caricamento…</p>;
  if (query.isError) {
    return (
      <LoadProblem
        error={query.error}
        onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
      />
    );
  }
  if (items.length === 0) {
    return (
      <p className="documenti-empty" role="status">
        {empty}
      </p>
    );
  }
  if (!query.hasNextPage) return null;
  return (
    <button
      type="button"
      className="documenti-back"
      disabled={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}
    >
      {query.isFetchingNextPage ? 'Caricamento…' : 'Mostra altri'}
    </button>
  );
}
