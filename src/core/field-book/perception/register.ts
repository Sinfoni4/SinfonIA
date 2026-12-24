import {
  findSchema,
  registerSchema,
  type DocumentText,
  type LabelCopy,
} from '../../../ai/perception/schemas/index.js';
import { PermissionDeniedError, type Principal } from '../../authz/authorization.service.js';
import { todayInRome } from '../../compliance/compliance.dates.js';
import { plotChoices } from '../../land/field-book-link.js';
import { authorizeSector } from '../../sector/sector-records.service.js';
import { AUTHORIZATION_SELECT, authorizedWhere } from '../authorization.js';
import { registryChoices } from '../equipment-operators.js';
import { completeFromSentence } from '../field-values.js';
import { productChoices } from '../products.js';

import plantProtectionSchema from './agriculture.plant_protection.v1.json' with { type: 'json' };
import productLabelSchema from './agriculture.product_label.v1.json' with { type: 'json' };
import { extractProductLabel, labelPieces, type ProductLabelDomain } from './product-label.js';
import { digits, registrationOnLabel, type ProductFound } from './product-match.js';
import { extractTreatment, TREATMENT, type TreatmentDomain } from './treatment.js';

import type { CopiedValue, CopyField } from '../../../ai/perception/extract/copied-fields.js';
import type { PrismaClient } from '@prisma/client';

/**
 * SPE F5b and F6b: what the agricultural module gives the perception engine (ADR-002: the module calls SPE,
 * never the other way): the schemas of the treatment and of the label of a product, which fields a voice message and a label may
 * say, the plots, people, machines and products to match them with, and who may use it.
 */

export const PLANT_PROTECTION_SCHEMA_ID = 'agriculture.plant_protection.v1';
export const PRODUCT_LABEL_SCHEMA_ID = 'agriculture.product_label.v1';

const UNIT_FIELDS = new Set(Object.values(TREATMENT.units ?? {}));
const VOICE_FIELDS: CopyField[] = TREATMENT.fields
  .filter((f) => f.key !== 'notes' && !UNIT_FIELDS.has(f.key))
  .map((f) => ({ key: f.key, label: f.label, type: f.type }));

const LABEL_FIELDS: CopyField[] = [
  { key: 'product', label: 'Nome commerciale del prodotto', type: 'text' },
  { key: 'registrationNumber', label: 'Numero di registrazione del Ministero', type: 'text' },
];

/** Terms of the trade that a transcription often gets wrong; public words only (decision 5a). */
const TERMS = [
  'quaderno di campagna',
  'trattamento fitosanitario',
  'etti per ettaro',
  'litri per ettaro',
  'grammi per ettolitro',
  'peronospora',
  'oidio',
  'botrite',
  'flavescenza dorata',
  'tignoletta',
  'ticchiolatura',
  'cimice asiatica',
  'poltiglia bordolese',
  'zolfo bagnabile',
  'atomizzatore',
];
const MAX_HINTS = 100;

/** Decision 5a: the products of the platform catalog, never those a company added, nor plots. */
export async function transcriptionHints(db: unknown): Promise<string[]> {
  const products = await (db as PrismaClient).plantProduct.findMany({
    where: {
      orgId: null,
      archivedAt: null,
      kind: 'FITOSANITARIO',
      AND: [authorizedWhere(todayInRome())],
    },
    orderBy: { name: 'asc' },
    select: { name: true },
    take: MAX_HINTS - TERMS.length,
  });
  return [...new Set([...TERMS, ...products.map((p) => p.name)])];
}

/** The products of the catalog, and of the company, with one of these names or numbers. */
async function productsNamed(
  prisma: PrismaClient,
  orgId: string,
  values: ReadonlyArray<Pick<CopiedValue, 'field' | 'text'>>,
): Promise<ProductFound[]> {
  const queries = new Set<string>();
  for (const v of values) {
    if (v.field === 'product' && v.text.trim().length >= 2) queries.add(v.text.trim());
    if (v.field === 'registrationNumber' && digits(v.text)) queries.add(digits(v.text));
  }
  const kinds = [...(TREATMENT.productLink ?? [])];
  const ids = new Set<string>();
  for (const q of queries) {
    for (const p of await productChoices(prisma, orgId, { q, kinds })) ids.add(p.id);
  }
  const rows = await prisma.plantProduct.findMany({
    where: { id: { in: [...ids] } },
    select: {
      id: true,
      name: true,
      registrationNumber: true,
      holder: true,
      activeSubstances: true,
      ...AUTHORIZATION_SELECT,
    },
  });
  return rows.map(
    ({ authorization, authorizationState, authorizationExpiresOn, revokedOn, ...p }) => ({
      ...p,
      authorization: { authorization, authorizationState, authorizationExpiresOn, revokedOn },
    }),
  );
}

export async function loadProductLabel(
  db: unknown,
  input: { orgId: string; docs: readonly DocumentText[] },
): Promise<ProductLabelDomain> {
  return {
    products: await productsNamed(db as PrismaClient, input.orgId, labelPieces(input.docs)),
  };
}

export async function loadTreatment(
  db: unknown,
  input: { orgId: string; docs: readonly DocumentText[] },
): Promise<TreatmentDomain> {
  const prisma = db as PrismaClient;
  const [products, plots, registry] = await Promise.all([
    productsNamed(
      prisma,
      input.orgId,
      input.docs.flatMap((d) => d.copied?.values ?? []),
    ),
    plotChoices(prisma, input.orgId),
    registryChoices(prisma, input.orgId),
  ]);
  return { plots, ...registry, products };
}

/** Who writes in the field book of the organization, where the function is on. */
async function authorizeFieldBook(db: unknown, principal: unknown): Promise<void> {
  const person = principal as Principal | undefined;
  // Through a delegation the register must be checked by the route: none does it here yet.
  if (!person || person.delegation) throw new PermissionDeniedError('field_book.manage');
  await authorizeSector(db as PrismaClient, person, 'field_book', 'manage', 'dashboard');
}

const LABEL: LabelCopy = {
  fields: LABEL_FIELDS,
  what: "il testo letto con OCR dall'etichetta di un prodotto fitosanitario",
  rule: 'Dell’etichetta interessano solo nome commerciale e numero di registrazione: mai le dosi.',
  read: registrationOnLabel,
};

/** At the start of the server (and in the tests); calling it again changes nothing. */
export function registerFieldBookPerception(): void {
  if (findSchema(PLANT_PROTECTION_SCHEMA_ID)) return;
  registerSchema(plantProtectionSchema, extractTreatment, {
    voice: {
      fields: VOICE_FIELDS,
      what: 'la trascrizione di un messaggio vocale di un agricoltore su un trattamento fatto',
      complete: (values, sentence) => completeFromSentence(TREATMENT, values, sentence),
      hints: transcriptionHints,
    },
    label: LABEL,
    load: loadTreatment,
    authorize: authorizeFieldBook,
  });
  registerSchema(productLabelSchema, extractProductLabel, {
    label: LABEL,
    load: loadProductLabel,
    authorize: authorizeFieldBook,
  });
}
