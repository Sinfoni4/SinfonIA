import { useQueryClient } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { FileOpener } from './FileOpener';
import { ListState, useList, useSettled } from './lists';
import { documentsViewKey, START_VIEW, type DocumentsView, type PracticeFilter } from './view';

import { featureOn } from '@/api/http';
import {
  allows,
  isClosed,
  momentLabel,
  PRACTICE_STATES,
  type FileItem,
  type Practice,
} from '@/api/practices';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

import './documenti.css';

const FILTERS: Array<{ id: PracticeFilter; label: string; query: Record<string, string> }> = [
  { id: 'all', label: 'Tutte', query: {} },
  { id: 'waiting', label: 'In attesa di documenti', query: { waiting: 'true' } },
  { id: 'completed', label: 'Completate', query: { status: 'COMPLETED' } },
];

/** Le pratiche della persona, anche chiuse, e tutti i file che può vedere. */
export function DocumentiPage() {
  const me = useMe();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const { orgId } = me.current;
  // Tornando da una pratica si ritrova la ricerca: in memoria, dimenticata all'uscita.
  const viewKey = documentsViewKey(orgId);
  const [view, setView] = useState<DocumentsView>(
    () => queryClient.getQueryData<DocumentsView>(viewKey) ?? START_VIEW,
  );
  const change = (next: Partial<DocumentsView>) => {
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
        `/mobile/sector/${feature}/records/${recordId}/attachments/${attachmentId}/download`,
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
