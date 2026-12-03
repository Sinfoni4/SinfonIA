/**
 * Data: the regions of Italy, with the two autonomous provinces apart (each has its own paying
 * agency and its own rules). Used by the company profile (Fase 5B, «Regione della sede») and by
 * the territory of the CAP rules. The ids are stored: never rename one.
 */
export const ITALIAN_REGIONS = [
  { value: 'abruzzo', label: 'Abruzzo' },
  { value: 'basilicata', label: 'Basilicata' },
  { value: 'calabria', label: 'Calabria' },
  { value: 'campania', label: 'Campania' },
  { value: 'emilia_romagna', label: 'Emilia-Romagna' },
  { value: 'friuli_venezia_giulia', label: 'Friuli Venezia Giulia' },
  { value: 'lazio', label: 'Lazio' },
  { value: 'liguria', label: 'Liguria' },
  { value: 'lombardia', label: 'Lombardia' },
  { value: 'marche', label: 'Marche' },
  { value: 'molise', label: 'Molise' },
  { value: 'pa_bolzano', label: 'Provincia autonoma di Bolzano' },
  { value: 'pa_trento', label: 'Provincia autonoma di Trento' },
  { value: 'piemonte', label: 'Piemonte' },
  { value: 'puglia', label: 'Puglia' },
  { value: 'sardegna', label: 'Sardegna' },
  { value: 'sicilia', label: 'Sicilia' },
  { value: 'toscana', label: 'Toscana' },
  { value: 'umbria', label: 'Umbria' },
  { value: 'valle_d_aosta', label: 'Valle d’Aosta' },
  { value: 'veneto', label: 'Veneto' },
] as const;

export type ItalianRegion = (typeof ITALIAN_REGIONS)[number]['value'];

const LABELS = new Map<string, string>(ITALIAN_REGIONS.map((r) => [r.value, r.label]));

export function isItalianRegion(value: unknown): value is ItalianRegion {
  return typeof value === 'string' && LABELS.has(value);
}

export function regionLabel(value: string): string {
  return LABELS.get(value) ?? value;
}
