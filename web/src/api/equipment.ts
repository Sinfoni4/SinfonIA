/** Fase 4A-2: equipment and operators of the field book. */

export type EquipmentKind = 'IRRORATRICE' | 'TRATTRICE' | 'SPANDICONCIME' | 'ALTRO';

export const EQUIPMENT_KIND_LABELS: Record<EquipmentKind, string> = {
  IRRORATRICE: 'Irroratrice o atomizzatore',
  TRATTRICE: 'Trattrice',
  SPANDICONCIME: 'Spandiconcime',
  ALTRO: 'Altro',
};

export type Equipment = {
  id: string;
  name: string;
  kind: EquipmentKind;
  identifier: string | null;
  functionalCheckDue: string | null;
  checkExpired: boolean;
  notes: string | null;
  archivedAt: string | null;
};

export type LicenseChoice = { id: string; title: string; expiresOn: string | null };

export type FieldOperator = {
  id: string;
  name: string;
  userId: string | null;
  license: (LicenseChoice & { state: 'VALID' | 'EXPIRED' }) | null;
  licenseState: 'VALID' | 'EXPIRED' | 'NONE';
  notes: string | null;
  archivedAt: string | null;
};

export type OperatorChoices = {
  licenses: LicenseChoice[];
  people: Array<{ id: string; label: string }>;
};

const italian = (iso: string) => iso.split('-').reverse().join('/');

/** «Valido fino al 10/11/2030», «Scaduto il …», «Valido (senza scadenza)», «Nessun patentino». */
export function licenseText(o: Pick<FieldOperator, 'license' | 'licenseState'>): string {
  if (!o.license || o.licenseState === 'NONE') return 'Nessun patentino';
  if (!o.license.expiresOn) return 'Valido (senza scadenza)';
  return o.licenseState === 'EXPIRED'
    ? `Scaduto il ${italian(o.license.expiresOn)}`
    : `Valido fino al ${italian(o.license.expiresOn)}`;
}

export const EMPTY_EQUIPMENT = {
  name: '',
  kind: 'IRRORATRICE' as EquipmentKind,
  identifier: '',
  functionalCheckDue: '',
  notes: '',
};
export type EquipmentForm = typeof EMPTY_EQUIPMENT;

export function equipmentForm(e: Equipment): EquipmentForm {
  return {
    name: e.name,
    kind: e.kind,
    identifier: e.identifier ?? '',
    functionalCheckDue: e.functionalCheckDue ?? '',
    notes: e.notes ?? '',
  };
}

export function equipmentBody(f: EquipmentForm) {
  return {
    name: f.name,
    kind: f.kind,
    identifier: f.identifier.trim() || null,
    functionalCheckDue: f.functionalCheckDue || null,
    notes: f.notes.trim() || null,
  };
}

export const EMPTY_OPERATOR = { name: '', userId: '', licenseRecordId: '', notes: '' };
export type OperatorForm = typeof EMPTY_OPERATOR;

export function operatorForm(o: FieldOperator): OperatorForm {
  return {
    name: o.name,
    userId: o.userId ?? '',
    licenseRecordId: o.license?.id ?? '',
    notes: o.notes ?? '',
  };
}

export function operatorBody(f: OperatorForm) {
  return {
    name: f.name,
    userId: f.userId || null,
    licenseRecordId: f.licenseRecordId || null,
    notes: f.notes.trim() || null,
  };
}
