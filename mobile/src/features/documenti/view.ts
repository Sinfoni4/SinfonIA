/** Che cosa mostra la pagina Documenti: si ricorda in memoria finché non si esce. */
export type PracticeFilter = 'all' | 'waiting' | 'completed';
export type DocumentsView = {
  tab: 'practices' | 'files';
  search: string;
  filter: PracticeFilter;
};

export const START_VIEW: DocumentsView = { tab: 'practices', search: '', filter: 'all' };

export const documentsViewKey = (orgId: string) => [orgId, 'documenti-vista'];
