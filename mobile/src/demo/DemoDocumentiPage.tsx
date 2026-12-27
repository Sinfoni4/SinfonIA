import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleX, FileText } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

import {
  DOCUMENT_STATUS_LABEL,
  PRACTICE_COMPLETENESS_LABEL,
  countDocuments,
  filterPractices,
  findDocument,
  findPractice,
  practiceCompleteness,
} from './documentiQuery';

import type { DocumentFilter, DocumentStatus } from './documenti-types';

import { api } from '@/api/demo-client';
import { DOCUMENTI_FIXTURES } from '@/api/mock/documenti-fixtures';
import { ScreenHeader } from '@/design-system/ScreenHeader';

import '@/design-system/header.css';
import '@/features/documenti/documenti.css';

const FILTERS: Array<{ id: DocumentFilter; label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'present', label: 'Presenti' },
  { id: 'missing', label: 'Mancanti' },
  { id: 'review', label: 'Da verificare' },
];

function StatusMark({ status }: { status: DocumentStatus }) {
  const Icon = status === 'present' ? CircleCheck : status === 'missing' ? CircleX : CircleAlert;
  return (
    <span className={`documenti-status documenti-status--${status}`}>
      <Icon size={16} strokeWidth={1.8} aria-hidden />
      {DOCUMENT_STATUS_LABEL[status]}
    </span>
  );
}

export function DemoDocumentiPage() {
  const home = useQuery({
    queryKey: ['home'],
    queryFn: () => api.getHome(),
  });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<DocumentFilter>('all');
  const [practiceId, setPracticeId] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const pageRef = useRef<HTMLElement>(null);
  const listScrollRef = useRef(0);

  const totals = useMemo(() => countDocuments(DOCUMENTI_FIXTURES), []);
  const results = useMemo(
    () => filterPractices(DOCUMENTI_FIXTURES, query, filter),
    [filter, query],
  );
  const selectedPractice = practiceId ? findPractice(DOCUMENTI_FIXTURES, practiceId) : undefined;
  const selectedDocument = documentId ? findDocument(DOCUMENTI_FIXTURES, documentId) : undefined;
  const selectedCounts = selectedPractice ? countDocuments([selectedPractice]) : null;

  function currentScroll() {
    return window.scrollY || pageRef.current?.scrollTop || 0;
  }

  function restoreListScroll() {
    requestAnimationFrame(() => {
      window.scrollTo(0, listScrollRef.current);
      if (pageRef.current) pageRef.current.scrollTop = listScrollRef.current;
    });
  }

  function openPractice(id: string) {
    listScrollRef.current = currentScroll();
    setDocumentId(null);
    setPracticeId(id);
    window.scrollTo(0, 0);
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }

  function openDocument(id: string) {
    if (!practiceId) listScrollRef.current = currentScroll();
    setDocumentId(id);
    window.scrollTo(0, 0);
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }

  function backToList() {
    setDocumentId(null);
    setPracticeId(null);
    restoreListScroll();
  }

  function backFromDocument() {
    setDocumentId(null);
    if (!practiceId) restoreListScroll();
  }

  return (
    <main ref={pageRef} className="documenti">
      {home.isPending && <p className="documenti__status">Caricamento…</p>}
      {home.isError && (
        <p className="documenti__status" role="alert">
          I dati dimostrativi non sono disponibili.
        </p>
      )}
      {home.data && (
        <>
          <ScreenHeader organizationName={home.data.organization.name} />
          <h1 className="documenti__title">Documenti</h1>
          <p className="documenti__subtitle">Pratiche, checklist e documenti</p>

          {selectedDocument ? (
            <section className="documenti-panel" aria-label="Dettaglio documento dimostrativo">
              <p className="documenti-panel__meta">Consultazione dimostrativa</p>
              <h2 className="documenti-panel__title">{selectedDocument.document.title}</h2>
              <p className="documenti-panel__meta">
                Pratica collegata: {selectedDocument.practice.title} ·{' '}
                {selectedDocument.practice.reference}
              </p>
              <p className="documenti-panel__meta">
                Categoria: {selectedDocument.document.category}
              </p>
              <StatusMark status={selectedDocument.document.status} />
              {selectedDocument.document.dateLabel && (
                <p className="documenti-note">
                  Data dimostrativa: {selectedDocument.document.dateLabel}
                </p>
              )}
              {selectedDocument.document.description && (
                <p className="documenti-note">{selectedDocument.document.description}</p>
              )}
              <p className="documenti-note">
                Nessun file reale viene aperto. Caricamento e download non sono disponibili in
                questa fase.
              </p>
              <button type="button" className="documenti-back" onClick={backFromDocument}>
                {practiceId ? 'Torna alla pratica' : "Torna all'elenco"}
              </button>
            </section>
          ) : selectedPractice ? (
            <section className="documenti-panel" aria-label="Dettaglio pratica dimostrativa">
              <p className="documenti-panel__meta">{selectedPractice.reference}</p>
              <h2 className="documenti-panel__title">{selectedPractice.title}</h2>
              <p className="documenti-panel__meta">
                {home.data.organization.name} · {selectedPractice.sector}
              </p>
              <p className="documenti-panel__meta">
                {PRACTICE_COMPLETENESS_LABEL[practiceCompleteness(selectedPractice)]} ·{' '}
                {selectedPractice.documents.length} documenti
              </p>
              {selectedCounts && (
                <section className="documenti-summary" aria-label="Riepilogo documentale">
                  <div className="documenti-summary__item">
                    <span className="documenti-summary__value">{selectedCounts.present}</span>
                    <span className="documenti-summary__label">Presenti</span>
                  </div>
                  <div className="documenti-summary__item">
                    <span className="documenti-summary__value">{selectedCounts.missing}</span>
                    <span className="documenti-summary__label">Mancanti</span>
                  </div>
                  <div className="documenti-summary__item">
                    <span className="documenti-summary__value">{selectedCounts.review}</span>
                    <span className="documenti-summary__label">Da verificare</span>
                  </div>
                </section>
              )}
              {selectedPractice.note && <p className="documenti-note">{selectedPractice.note}</p>}

              <h3 className="documenti-panel__checklist-title">Checklist documentale</h3>
              <ul className="documenti-checklist">
                {selectedPractice.documents.map((document) => (
                  <li key={document.id}>
                    <button
                      type="button"
                      className="documenti-check"
                      onClick={() => openDocument(document.id)}
                    >
                      <FileText size={18} strokeWidth={1.7} aria-hidden />
                      <span>
                        <p className="documenti-check__name">{document.title}</p>
                        {document.description && (
                          <p className="documenti-check__note">{document.description}</p>
                        )}
                      </span>
                      <StatusMark status={document.status} />
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className="documenti-back" onClick={backToList}>
                Torna all'elenco
              </button>
            </section>
          ) : (
            <>
              <section className="documenti-summary" aria-label="Riepilogo documentale">
                <div className="documenti-summary__item">
                  <span className="documenti-summary__value">{totals.present}</span>
                  <span className="documenti-summary__label">Presenti</span>
                </div>
                <div className="documenti-summary__item">
                  <span className="documenti-summary__value">{totals.missing}</span>
                  <span className="documenti-summary__label">Mancanti</span>
                </div>
                <div className="documenti-summary__item">
                  <span className="documenti-summary__value">{totals.review}</span>
                  <span className="documenti-summary__label">Da verificare</span>
                </div>
              </section>

              <label className="documenti-search">
                <span className="documenti__sr-only">Cerca pratiche o documenti</span>
                <input
                  type="search"
                  value={query}
                  placeholder="Cerca pratiche o documenti"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>

              <div className="documenti-filters" role="group" aria-label="Filtri documentali">
                {FILTERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={filter === item.id}
                    onClick={() => setFilter(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {results.length === 0 ? (
                <p className="documenti-empty" role="status">
                  Nessuna pratica o documento corrisponde alla ricerca.
                </p>
              ) : (
                <ul className="documenti-list" aria-label="Elenco pratiche">
                  {results.map((practice) => {
                    const full = findPractice(DOCUMENTI_FIXTURES, practice.id) ?? practice;
                    return (
                      <li key={practice.id} className="documenti-card">
                        <h2 className="documenti-card__title">{practice.title}</h2>
                        <p className="documenti-card__meta">
                          {practice.reference} · {practice.sector}
                        </p>
                        <p className="documenti-card__meta">
                          {full.documents.length} documenti ·{' '}
                          {PRACTICE_COMPLETENESS_LABEL[practiceCompleteness(full)]}
                        </p>
                        <ul className="documenti-card__docs">
                          {practice.documents.map((document) => (
                            <li key={document.id}>
                              <button
                                type="button"
                                className="documenti-doc"
                                onClick={() => openDocument(document.id)}
                              >
                                <span>{document.title}</span>
                                <StatusMark status={document.status} />
                              </button>
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="documenti-open"
                          onClick={() => openPractice(practice.id)}
                        >
                          Apri dettaglio
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
