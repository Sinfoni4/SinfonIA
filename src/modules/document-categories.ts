/**
 * Data, like the modules: the Core reaches it through registry.ts.
 *
 * Fase 2A: the categories of the documents of a company's archive. A category says what a
 * document is, not what it obliges to: none of them makes a deadline or a rule certain. The list
 * is to be confirmed with TerreFVG; it is data, so it changes without a migration (a document of
 * a category later removed keeps it and is shown with its code).
 */

export type DocumentCategory = {
  id: string;
  label: string;
  /** The sector modules that offer it; all of them when missing. */
  modules?: readonly string[];
};

export const DOCUMENT_CATEGORIES: readonly DocumentCategory[] = [
  { id: 'identity', label: 'Identità, visure e statuto' },
  { id: 'certifications', label: 'Certificazioni e attestati' },
  { id: 'contracts', label: 'Contratti, affitti e accordi' },
  { id: 'invoices', label: 'Fatture, DDT e ricevute' },
  { id: 'cap', label: 'PAC e fascicolo aziendale', modules: ['agri'] },
  { id: 'safety', label: 'Sicurezza, lavoro e formazione' },
  { id: 'environment', label: 'Ambiente, rifiuti e acqua' },
  { id: 'lab', label: 'Analisi e laboratorio', modules: ['agri'] },
  { id: 'authorizations', label: 'Autorizzazioni e licenze' },
  { id: 'other', label: 'Altro' },
];

export const DEFAULT_DOCUMENT_CATEGORY = 'other';

/** The categories offered to an organization of this sector module. */
export function documentCategoriesOf(moduleId: string): DocumentCategory[] {
  return DOCUMENT_CATEGORIES.filter((c) => !c.modules || c.modules.includes(moduleId));
}

export function documentCategoryLabel(id: string): string {
  return DOCUMENT_CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

/**
 * The category the reader suggests from what it recognised: a proposal a person confirms or
 * changes, never a classification on its own.
 */
export function suggestDocumentCategory(
  read: { documentType?: unknown; category?: unknown } | null | undefined,
  moduleId: string,
): string {
  const offered = new Set(documentCategoriesOf(moduleId).map((c) => c.id));
  const pick = (id: string) => (offered.has(id) ? id : DEFAULT_DOCUMENT_CATEGORY);
  switch (read?.documentType) {
    case 'invoice':
    case 'delivery_note':
    case 'receipt':
      return pick('invoices');
    case 'certificate':
      switch (read.category) {
        case 'SICUREZZA_LAVORO':
        case 'VISITA_MEDICA':
        case 'PATENTINO':
          return pick('safety');
        default:
          return pick('certifications');
      }
    default:
      return DEFAULT_DOCUMENT_CATEGORY;
  }
}
