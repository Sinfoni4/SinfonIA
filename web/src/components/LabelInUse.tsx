import { PRODUCT_KEY, type SectorRecordKind } from '../api/sector';

import type { ReadingDraft } from '../api/perception';

/** SPE F8b: only a treatment of the field book is filled in from the label of its product. */
export const readsLabel = (featureId: string, kind: SectorRecordKind) =>
  featureId === 'field_book' && kind.kind === 'treatment' && Boolean(kind.productLink);

/** The product read, in the form; day, plot, crop and quantity stay as the person wrote them. */
export function fromLabel(
  values: Record<string, string>,
  draft: ReadingDraft,
): Record<string, string> {
  const product = draft.data.product;
  if (!product?.value) return values;
  return { ...values, product: product.value, [PRODUCT_KEY]: product.resolution?.ref ?? '' };
}

/** The form comes from a label: what the save does with the photos, and how to go without. */
export function LabelInUse({
  onRemove,
  mini,
  attached = true,
}: {
  onRemove: () => void;
  mini?: boolean;
  /** The photos are kept with the entry (a treatment, not a product). */
  attached?: boolean;
}) {
  return (
    <p className={mini ? 'ma-message' : 'notice'} role="status">
      Compilato dall’etichetta: controlla e completa.
      {attached ? ' Al salvataggio le foto si allegano alla voce.' : ''}{' '}
      <button type="button" className={mini ? 'ma-link' : 'link'} onClick={onRemove}>
        Togli la lettura
      </button>
    </p>
  );
}
