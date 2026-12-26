import {
  findSchema,
  registerSchema,
  type DocumentText,
  type FieldResult,
  type Given,
  type LabelCopy,
  type Settled,
} from '../../../ai/perception/schemas/index.js';
import { PermissionDeniedError, type Principal } from '../../authz/authorization.service.js';
import { todayInRome } from '../../compliance/compliance.dates.js';
import { plotChoices, sameText } from '../../land/field-book-link.js';
import { authorizeSector } from '../../sector/sector-records.service.js';
import { AUTHORIZATION_SELECT, authorizedWhere } from '../authorization.js';
import { registryChoices } from '../equipment-operators.js';
import { completeFromSentence } from '../field-values.js';
import { productChoices } from '../products.js';

import plantProtectionSchema from './agriculture.plant_protection.v1.json' with { type: 'json' };
import productLabelSchema from './agriculture.product_label.v1.json' with { type: 'json' };
import { extractProductLabel, labelPieces, type ProductLabelDomain } from './product-label.js';
import {
  authorizationCheck,
  digits,
  registrationOnLabel,
  type ProductFound,
} from './product-match.js';
import { PLANT_PROTECTION_SCHEMA_ID, PRODUCT_LABEL_SCHEMA_ID } from './schema-ids.js';
import { extractTreatment, TREATMENT, type TreatmentDomain } from './treatment.js';

import type { CopiedValue, CopyField } from '../../../ai/perception/extract/copied-fields.js';
import type { PerceptionChannel, PrismaClient } from '@prisma/client';

/**
 * SPE F5b and F6b: what the agricultural module gives the perception engine (ADR-002: the module calls SPE,
 * never the other way): the schemas of the treatment and of the label of a product, which fields a voice message and a label may
 * say, the plots, people, machines and products to match them with, and who may use it.
 */

export { PLANT_PROTECTION_SCHEMA_ID, PRODUCT_LABEL_SCHEMA_ID };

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
  return productsById(prisma, [...ids]);
}

async function productsById(prisma: PrismaClient, ids: string[]): Promise<ProductFound[]> {
  const rows = await prisma.plantProduct.findMany({
    where: { id: { in: ids } },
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

const PRODUCT_FIELDS = ['product', 'registrationNumber', 'holder', 'activeSubstances'] as const;
/** An option of a question: «Rame 35 (reg. 012345, autorizzazione …)» (product-match.ts). */
const OPTION_NUMBER = /\(reg\. ([^,)]+)[^()]*\)$/;

/**
 * SPE F8a: the product a person wrote or chose. A row of the list, a registration number or a name
 * that is one product only gives its data from the catalog; anything else stays as written, and
 * what the catalog had said of another product goes away.
 */
export async function settleProduct(
  db: unknown,
  input: {
    orgId: string;
    given: Given;
    data: Record<string, FieldResult>;
    capturedAt: Date;
  },
): Promise<Settled | null> {
  const { given, orgId, data } = input;
  if (given.field !== 'product' && given.field !== 'registrationNumber') return null;
  const prisma = db as PrismaClient;
  const number =
    given.field === 'registrationNumber' ? given.value : OPTION_NUMBER.exec(given.value)?.[1];
  const products = await productsNamed(prisma, orgId, [
    ...(number ? [{ field: 'registrationNumber', text: number }] : []),
    ...(number ? [] : [{ field: 'product', text: given.value }]),
  ]);
  // The row chosen must be one the organization sees: it is looked for by name, not only by id.
  const matching = given.ref
    ? products.filter((p) => p.id === given.ref)
    : products.filter((p) =>
        number
          ? p.registrationNumber !== null && digits(p.registrationNumber) === digits(number)
          : sameText(p.name, given.value),
      );
  const codes = ['PRODUCT_NOT_IN_CATALOG', 'PRODUCT_NOT_AUTHORIZED'];
  if (matching.length === 1) {
    const [p] = matching;
    const resolution = { status: 'matched' as const, ref: p.id };
    const day = data.date?.value ?? (data.date ? null : todayInRome(input.capturedAt));
    return {
      data: Object.fromEntries(
        PRODUCT_FIELDS.map((f) => [
          f,
          { value: (f === 'product' ? p.name : p[f]) ?? null, resolution },
        ]),
      ),
      codes,
      checks: day ? authorizationCheck(p, day) : [],
    };
  }
  const resolution = { status: 'not_found' as const };
  const others = PRODUCT_FIELDS.filter(
    (f) => f !== given.field && data[f]?.resolution?.status === 'matched',
  );
  return {
    data: {
      [given.field]: { value: given.value, resolution },
      ...Object.fromEntries(others.map((f) => [f, { value: null }])),
    },
    codes,
    checks: [
      {
        code: 'PRODUCT_NOT_IN_CATALOG',
        severity: 'WARNING',
        message: 'Il prodotto non è nel catalogo: controlla nome e numero di registrazione',
        ref: 'product',
        acceptable: true,
        accepted: null,
      },
    ],
  };
}

/** Who writes in the field book of the organization, where the function is on. */
async function authorizeFieldBook(
  db: unknown,
  principal: unknown,
  channel: PerceptionChannel,
): Promise<void> {
  const person = principal as Principal | undefined;
  // Through a delegation the register must be checked by the route: none does it here yet.
  if (!person || person.delegation) throw new PermissionDeniedError('field_book.manage');
  // SPE F8a: the Mini App has a switch of its own.
  const from = channel === 'TMA' ? 'miniapp' : 'dashboard';
  await authorizeSector(db as PrismaClient, person, 'field_book', 'manage', from);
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
    settle: settleProduct,
  });
  registerSchema(productLabelSchema, extractProductLabel, {
    label: LABEL,
    load: loadProductLabel,
    authorize: authorizeFieldBook,
    settle: settleProduct,
  });
}
