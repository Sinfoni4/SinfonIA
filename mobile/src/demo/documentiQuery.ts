import type {
  DocumentCounts,
  DocumentFilter,
  DocumentItem,
  DocumentStatus,
  PracticeCompleteness,
  PracticeDocumentSummary,
} from './documenti-types';

export const DOCUMENT_STATUS_LABEL: Record<DocumentStatus, string> = {
  present: 'Presente',
  missing: 'Mancante',
  review: 'Da verificare',
};

export const PRACTICE_COMPLETENESS_LABEL: Record<PracticeCompleteness, string> = {
  complete: 'Completa',
  incomplete: 'Incompleta',
  review: 'Da verificare',
};

export function normalizeQuery(value: string): string {
  return value.trim().toLocaleLowerCase('it-IT');
}

export function countDocuments(practices: PracticeDocumentSummary[]): DocumentCounts {
  return practices.reduce<DocumentCounts>(
    (counts, practice) => {
      for (const document of practice.documents) {
        counts[document.status] += 1;
        counts.total += 1;
      }
      return counts;
    },
    { present: 0, missing: 0, review: 0, total: 0 },
  );
}

export function practiceCompleteness(practice: PracticeDocumentSummary): PracticeCompleteness {
  if (practice.documents.some((document) => document.status === 'missing')) return 'incomplete';
  if (practice.documents.some((document) => document.status === 'review')) return 'review';
  return 'complete';
}

function practiceMatchesQuery(practice: PracticeDocumentSummary, query: string): boolean {
  if (!query) return true;
  return (
    normalizeQuery(practice.title).includes(query) ||
    normalizeQuery(practice.reference).includes(query) ||
    practice.documents.some((document) => normalizeQuery(document.title).includes(query))
  );
}

function visibleDocuments(
  practice: PracticeDocumentSummary,
  query: string,
  filter: DocumentFilter,
): DocumentItem[] {
  const practiceHit =
    !query ||
    normalizeQuery(practice.title).includes(query) ||
    normalizeQuery(practice.reference).includes(query);

  return practice.documents.filter((document) => {
    if (filter !== 'all' && document.status !== filter) return false;
    if (!query || practiceHit) return true;
    return normalizeQuery(document.title).includes(query);
  });
}

/** Filtra pratiche e documenti in modo locale. I conteggi generali restano sul dataset completo. */
export function filterPractices(
  practices: PracticeDocumentSummary[],
  rawQuery: string,
  filter: DocumentFilter,
): PracticeDocumentSummary[] {
  const query = normalizeQuery(rawQuery);

  return practices.flatMap((practice) => {
    if (!practiceMatchesQuery(practice, query)) return [];
    const documents = visibleDocuments(practice, query, filter);
    if (documents.length === 0) return [];
    return [{ ...practice, documents }];
  });
}

export function findPractice(
  practices: PracticeDocumentSummary[],
  practiceId: string,
): PracticeDocumentSummary | undefined {
  return practices.find((practice) => practice.id === practiceId);
}

export function findDocument(
  practices: PracticeDocumentSummary[],
  documentId: string,
): { practice: PracticeDocumentSummary; document: DocumentItem } | undefined {
  for (const practice of practices) {
    const document = practice.documents.find((item) => item.id === documentId);
    if (document) return { practice, document };
  }
  return undefined;
}
