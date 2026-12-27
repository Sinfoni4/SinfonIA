/** The facts a rule asks about and its outcome: the same for the CAP, waste and the cellar. */

export type PacOutcome = 'APPLIES' | 'NOT_APPLICABLE' | 'TO_VERIFY';

export type FactType = 'number' | 'choice' | 'list' | 'boolean';
export type Option = { value: string; label: string };
export type FactDefinition = {
  id: string;
  label: string;
  group: string;
  type: FactType;
  unit?: string;
  options?: Option[];
};
export type FactValue = number | string | string[] | boolean | null;
export type Facts = Record<string, FactValue>;
