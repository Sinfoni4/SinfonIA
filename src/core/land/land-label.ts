/** Fase 3A: how a parcel is named and told apart; no other import, so anyone can use it. */

type ParcelName = { municipality: string; sheet: string; number: string; sub: string | null };

/** The key that tells the same parcel: Comune, foglio, particella, subalterno. */
export function parcelKey(p: ParcelName): string {
  const town = p.municipality
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return [town, p.sheet, p.number, p.sub ?? ''].join('|');
}

/** «Cormons, foglio 12, particella 345 sub 2». */
export function parcelLabel(p: ParcelName): string {
  return `${p.municipality}, foglio ${p.sheet}, particella ${p.number}${p.sub ? ` sub ${p.sub}` : ''}`;
}
