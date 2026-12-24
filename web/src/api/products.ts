/** Fase 4A-1: the catalog of products of the field book. */

export type ProductKind = 'FITOSANITARIO' | 'CONCIME' | 'ALTRO';

export const PRODUCT_KIND_LABELS: Record<ProductKind, string> = {
  FITOSANITARIO: 'Fitosanitario',
  CONCIME: 'Concime',
  ALTRO: 'Altro',
};

export type ProductLabel = {
  version: number;
  validFrom: string | null;
  source: string;
  notes: string | null;
  createdAt: string;
};

export type Product = {
  id: string;
  scope: 'catalog' | 'company';
  registrationNumber: string | null;
  name: string;
  holder: string | null;
  formulation: string | null;
  activeSubstances: string | null;
  kind: ProductKind;
  source: string | null;
  verification: 'VERIFIED' | 'UNVERIFIED';
  verifiedAt: string | null;
  /** SPE F6b: as the Ministry of Health publishes it; null for any other product. */
  authorization?: {
    state: string;
    expiresOn: string | null;
    revokedOn: string | null;
    /** What is wrong with it today, in Italian. */
    problem: string | null;
  } | null;
  label: ProductLabel | null;
  archivedAt: string | null;
};

export type ProductDetail = Product & { labels: ProductLabel[] };

export type ProductPage = { items: Product[]; total: number; page: number; totalPages: number };

export type ProductImportPreview = {
  rows: Array<{
    line: number;
    name: string | null;
    registrationNumber: string | null;
    status: 'NEW' | 'UPDATE' | 'UNCHANGED' | 'REPEATED' | 'ERROR';
    label: boolean;
    errors: string[];
  }>;
  counts: Record<'NEW' | 'UPDATE' | 'UNCHANGED' | 'REPEATED' | 'ERROR', number>;
};

export const PRODUCT_IMPORT_STATUS: Record<ProductImportPreview['rows'][number]['status'], string> =
  {
    NEW: 'nuovo',
    UPDATE: 'da aggiornare',
    UNCHANGED: 'già uguale',
    REPEATED: 'ripetuto nel file',
    ERROR: 'da correggere',
  };

/** SPE F6b: what the file of the Ministry would change. */
export type OfficialImportPreview = {
  fileDate: string;
  newerImported: string | null;
  counts: Record<'NEW' | 'UPDATE' | 'UNCHANGED' | 'ERROR', number>;
  authorizations: Record<'AUTHORIZED' | 'EXPIRED' | 'REVOKED' | 'SUSPENDED', number>;
  missing: number | null;
  sample: Array<{
    line: number;
    registrationNumber: string | null;
    name: string | null;
    status: 'NEW' | 'UPDATE' | 'UNCHANGED' | 'ERROR';
    note: string | null;
  }>;
};

/** «Autorizzato, scade il 31/07/2027», «Revocato dal 14/07/1983». */
export function authorizationText(a: NonNullable<Product['authorization']>): string {
  const day = (iso: string) => iso.split('-').reverse().join('/');
  if (a.revokedOn) return `${a.state}, revoca dal ${day(a.revokedOn)}`;
  return a.expiresOn ? `${a.state}, scadenza ${day(a.expiresOn)}` : a.state;
}

/** «Verificato il 03/12/2026», «Non verificato», «Dell'azienda, non verificato». */
export function verificationText(p: Pick<Product, 'scope' | 'verification' | 'verifiedAt'>) {
  if (p.scope === 'company') return "Dell'azienda, non verificato";
  if (p.verification === 'VERIFIED' && p.verifiedAt) {
    return `Verificato il ${p.verifiedAt.slice(0, 10).split('-').reverse().join('/')}`;
  }
  return 'Non verificato';
}

/** The empty form of a product. */
export const EMPTY_PRODUCT = {
  registrationNumber: '',
  name: '',
  holder: '',
  formulation: '',
  activeSubstances: '',
  kind: 'FITOSANITARIO' as ProductKind,
  source: '',
};

export type ProductForm = typeof EMPTY_PRODUCT;

export function productForm(p: Product): ProductForm {
  return {
    registrationNumber: p.registrationNumber ?? '',
    name: p.name,
    holder: p.holder ?? '',
    formulation: p.formulation ?? '',
    activeSubstances: p.activeSubstances ?? '',
    kind: p.kind,
    source: p.source ?? '',
  };
}

export function productBody(f: ProductForm) {
  const orNull = (v: string) => v.trim() || null;
  return {
    registrationNumber: orNull(f.registrationNumber),
    name: f.name,
    holder: orNull(f.holder),
    formulation: orNull(f.formulation),
    activeSubstances: orNull(f.activeSubstances),
    kind: f.kind,
    source: orNull(f.source),
  };
}
