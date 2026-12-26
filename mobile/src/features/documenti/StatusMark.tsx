import { CircleAlert, CircleCheck, CircleX } from 'lucide-react';

import { DOCUMENT_STATES, type ChecklistState } from '@/api/practices';

const ICONS = {
  valid: CircleCheck,
  to_verify: CircleAlert,
  missing: CircleX,
  rejected: CircleX,
} as const;
const COLORS = {
  valid: 'present',
  to_verify: 'review',
  missing: 'missing',
  rejected: 'missing',
} as const;

export function StatusMark({ state }: { state: ChecklistState }) {
  const Icon = ICONS[state];
  return (
    <span className={`documenti-status documenti-status--${COLORS[state]}`}>
      <Icon size={16} strokeWidth={1.8} aria-hidden />
      {DOCUMENT_STATES[state]}
    </span>
  );
}
