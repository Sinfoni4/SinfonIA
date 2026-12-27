import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { FileOpener } from './FileOpener';

import { featureOn } from '@/api/http';
import {
  allows,
  isClosed,
  momentLabel,
  PRACTICE_STATES,
  type FileItem,
  type Page,
  type Practice,
} from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

import './documenti.css';

type Filter = 'all' | 'waiting' | 'completed';
type View = { tab: 'practices' | 'files'; search: string; filter: Filter };

const START: View = { tab: 'practices', search: '', filter: 'all' };
const FILTERS: Array<{ id: Filter; label: string; query: Record<string, string> }> = [
  { id: 'all', label: 'Tutte', query: {} },
  { id: 'waiting', label: 'In attesa di documenti', query: { waiting: 'true' } },
  { id: 'completed', label: 'Completate', query: { status: 'COMPLETED' } },
];

/** Il testo cercato, quando la persona smette di scrivere. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return settled.trim();
}

/** Le pagine già lette in un elenco solo: se intanto l'ordine cambia, una voce può ripetersi. */
function useList<T extends { id: string }>(key: unknown[], path: string, enabled: boolean) {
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

function ListState({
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

/** Le pratiche della persona, anche chiuse, e tutti i file che può vedere. */
export function DocumentiPage() {
  const me = useMe();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const { orgId } = me.current;
  // Tornando da una pratica si ritrova la ricerca: in memoria, dimenticata all'uscita.
  const viewKey = [orgId, 'documenti-vista'];
  const [view, setView] = useState<View>(() => queryClient.getQueryData<View>(viewKey) ?? START);
  const change = (next: Partial<View>) => {
    const changed = { ...view, ...next };
    setView(changed);
    queryClient.setQueryData(viewKey, changed);
  };
  const documentsOn = featureOn(me, 'documents');
  const seesFiles = documentsOn && allows(me, 'document.read');
  // Con i documenti spenti restano le pratiche, senza ciò che aspetta un documento.
  const filters = FILTERS.filter((f) => documentsOn || f.id !== 'waiting');
  const filter = filters.some((f) => f.id === view.filter) ? view.filter : 'all';
  const tab = seesFiles ? view.tab : 'practices';
  const search = useSettled(view.search);

  const params = (more: Record<string, string>) =>
    new URLSearchParams({ limit: '20', ...(search ? { search } : {}), ...more }).toString();
  const practices = useList<Practice>(
    [orgId, 'practices', filter, search],
    `/practices?${params({
      sortBy: 'updatedAt',
      ...FILTERS.find((f) => f.id === filter)?.query,
    })}`,
    tab === 'practices',
  );
  const files = useList<FileItem>(
    [orgId, 'files', search],
    `/documents/overview?${params({})}`,
    tab === 'files',
  );

  const load = async (item: FileItem): Promise<Blob> => {
    const { practiceId, attachmentId, feature, recordId, documentId } = item.link;
    if (item.source === 'practice') {
      return download(`/practices/${practiceId}/attachments/${attachmentId}/download`);
    }
    if (item.source === 'register') {
      return download(
        `/sector/${feature}/records/${recordId}/attachments/${attachmentId}/download`,
      );
    }
    const document = await api<{ file: { version: number } | null }>(`/documents/${documentId}`);
    return download(`/documents/${documentId}/versions/${document.file?.version ?? 1}/download`);
  };

  return (
    <main className="documenti">
      <OrganizationHeader />
      <h1 className="documenti__title">{documentsOn ? 'Documenti' : 'Pratiche'}</h1>
      <p className="documenti__subtitle">
        {documentsOn
          ? 'Apri una pratica per vedere che cosa manca e mandarlo'
          : 'Apri una pratica per vedere a che punto è'}
      </p>

      {seesFiles && (
        <div className="documenti-filters" role="group" aria-label="Che cosa mostrare">
          <button
            type="button"
            aria-pressed={tab === 'practices'}
            onClick={() => change({ tab: 'practices' })}
          >
            Pratiche
          </button>
          <button
            type="button"
            aria-pressed={tab === 'files'}
            onClick={() => change({ tab: 'files' })}
          >
            File
          </button>
        </div>
      )}

      <label className="documenti-search">
        <span className="documenti__sr-only">
          {tab === 'files' ? 'Cerca un file' : 'Cerca una pratica'}
        </span>
        <input
          type="search"
          value={view.search}
          maxLength={200}
          autoComplete="off"
          placeholder={tab === 'files' ? 'Cerca un file' : 'Cerca una pratica'}
          onChange={(event) => change({ search: event.target.value })}
        />
      </label>

      {tab === 'practices' ? (
        <>
          <div className="documenti-filters" role="group" aria-label="Quali pratiche">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => change({ filter: f.id })}
              >
                {f.label}
              </button>
            ))}
          </div>
          <ul className="documenti-list" aria-label="Pratiche">
            {practices.items.map((p) => (
              <li key={p.id}>
                <Link to={`/pratiche/${p.id}`} className="documenti-check">
                  <Folder size={18} strokeWidth={1.7} aria-hidden />
                  <span className="documenti-check__body">
                    <span className="documenti-check__name">{p.name}</span>
                    <span className="documenti-check__note">
                      {PRACTICE_STATES[p.status]}
                      {documentsOn &&
                        p.waitingOnCompany &&
                        !isClosed(p.status) &&
                        ' · in attesa di documenti'}
                      {` · ${momentLabel(p.updatedAt)}`}
                    </span>
                  </span>
                  <span aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
          <ListState
            list={practices}
            empty={
              search || filter !== 'all'
                ? 'Nessuna pratica corrisponde.'
                : 'Non hai ancora pratiche.'
            }
          />
        </>
      ) : (
        <>
          <ul className="documenti-list" aria-label="File">
            {files.items.map((item) => (
              <li key={item.id}>
                <FileOpener name={item.fileName ?? item.title} load={() => load(item)}>
                  <span className="documenti-check__note">
                    {item.place} · {momentLabel(item.createdAt)}
                  </span>
                </FileOpener>
              </li>
            ))}
          </ul>
          <ListState
            list={files}
            empty={search ? 'Nessun file corrisponde.' : 'Non ci sono ancora file.'}
          />
        </>
      )}
    </main>
  );
}
