import { z } from 'zod';

/**
 * SPE F2b: a layout says how the documents of a supplier, or of a print used by many, are read
 * (ADR-005: in JSON, checked with Zod when it is registered, so a wrong file stops the start and
 * never a job). The engine (engine.ts) applies it to the text of the pages; nothing in a layout runs
 * code. Regular expressions are written as strings and always used case-insensitively.
 */

/** A regular expression as a string: it must compile. */
const Pattern = z.string().refine(
  (source) => {
    try {
      new RegExp(source, 'i');
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Espressione regolare non valida' },
);

/**
 * A value of the header. On each line matching `label`: its first group if it has one; else
 * `value` after the label on the same line; else `value` on one of the next `within` lines.
 * `group` picks another group of `value`; `sum` adds every match of the document (VAT summary).
 * `table`: also the cell under the label in a Markdown table (as the excise reader of today).
 */
export const HeaderRule = z
  .object({
    label: Pattern,
    value: Pattern.optional(),
    group: z.number().int().min(1).max(9).default(1),
    within: z.number().int().min(0).max(12).default(0),
    sum: z.boolean().default(false),
    table: z.boolean().default(false),
    /** Only after a line matching this (e.g. «Cedente/prestatore» for the supplier's VAT). */
    after: Pattern.optional(),
  })
  .strict();
export type HeaderRule = z.infer<typeof HeaderRule>;

export const PRODUCTS = [
  'DIESEL',
  'HVO',
  'ADBLUE',
  'FUEL_CONTRIBUTION',
  'UREA_CONTRIBUTION',
  'OTHER',
] as const;
export type Product = (typeof PRODUCTS)[number];

const Rows = z.discriminatedUnion('shape', [
  /** One line of text per row: product, date, time, numbers (the excise reader of today). */
  z.object({ shape: z.literal('inline'), start: Pattern }).strict(),
  /**
   * A row spread over several lines of text (AssoSoftware): it opens at `start` and closes at the
   * line whose end matches `numbers`; `vatGroup` is the group of the VAT rate, left out.
   */
  z
    .object({
      shape: z.literal('split'),
      start: Pattern,
      numbers: Pattern,
      vatGroup: z.number().int().min(1).max(9).optional(),
      maxLines: z.number().int().min(1).max(12).default(8),
      /**
       * F3c: how a print writes the codes of an article («1 (Codifica Cedente Prestatore) 1 (ASW)»).
       * When the document has them, an article is everything from one `open` to the next, without
       * its codes: an article across two pages has code, words and numbers mixed. `start` is then
       * not used. `tag` closes the second code; `noise` are the words of the codes; `stop` ends the
       * articles.
       */
      article: z
        .object({ open: Pattern, tag: Pattern, noise: z.array(Pattern), stop: Pattern })
        .strict()
        .optional(),
    })
    .strict(),
  /** «Etichetta: valore» lines, one record per row opened by `start` (the SdI print). */
  z
    .object({
      shape: z.literal('keyvalue'),
      start: Pattern,
      stop: Pattern,
      description: Pattern,
      quantity: Pattern,
      price: Pattern,
      amount: Pattern,
    })
    .strict(),
]);

export const LayoutDefinition = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]*\.v\d+$/, 'Layout come «nome.v1»'),
    title: z.string().min(1),
    /** `supplier`: one supplier's rules; `print`: a print used by many; `generic`: the fallback. */
    kind: z.enum(['supplier', 'print', 'generic']),
    numberFormat: z.enum(['it', 'dot']),
    /** A print is recognized when at least `min` of these are in the text of a file. */
    recognize: z
      .object({ anchors: z.array(Pattern).min(1), min: z.number().int().min(1) })
      .strict()
      .optional(),
    /** A new document starts at each line matching it (several invoices in one PDF). */
    documentStart: Pattern.optional(),
    /** Lines joined to the next one before reading (a block header split over two lines). */
    joinNext: Pattern.optional(),
    rows: Rows,
    /**
     * `last_three`: litres, price and amount are the last three numbers (the excise reader of
     * today); `product`: the three numbers for which litres × price = amount, in any order.
     */
    values: z.enum(['last_three', 'product']),
    /** Opens a block (group 1) whose plate (after group 2) holds for the rows after it. */
    block: Pattern.optional(),
    /** `block`: the plate of the block wins (SAVO); `line`: the plate on the row wins. */
    plateFrom: z.enum(['block', 'line']),
    /** A line with only a plate («Targa AB123CD») holds for the rows after it. */
    plateHeader: z.boolean().default(false),
    /**
     * F3c: a row of its own, with no amount, that gives date and time to the next product
     * («AB - AB123CD Erogazione del 01/10/24 - Ore 11:02»). Group 1 is what comes before: with
     * something there a new group opens, with the plate after its last dash (none if it is not one);
     * with nothing the refuelling is of the same vehicle. A contribution closes the group.
     */
    refuelHeader: Pattern.optional(),
    /** `CONTRIBUTION`: of the fuel or of the urea, by the product of its group. */
    products: z
      .array(
        z
          .object({ match: Pattern, product: z.enum([...PRODUCTS, 'CONTRIBUTION'] as const) })
          .strict(),
      )
      .min(1),
    header: z
      .object({
        number: z.array(HeaderRule).min(1),
        date: z.array(HeaderRule).min(1),
        taxable: z.array(HeaderRule).min(1),
        vat: z.array(HeaderRule).min(1),
        total: z.array(HeaderRule).min(1),
        supplierVat: z.array(HeaderRule).default([]),
        creditNote: Pattern,
      })
      .strict(),
  })
  .strict()
  .refine((l) => l.kind !== 'print' || l.recognize !== undefined, {
    message: 'Una stampa deve dire come riconoscerla',
  });
export type LayoutDefinition = z.infer<typeof LayoutDefinition>;
