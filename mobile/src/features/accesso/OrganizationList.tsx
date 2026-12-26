import { useNavigate } from 'react-router';

import type { Organization, Role } from '@/api/http';

import { useSession } from '@/session/session';

import './accesso.css';

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Amministratore',
  OPERATOR: 'Operatore',
  MEMBER: 'Collaboratore',
};

export function OrganizationList({
  organizations,
  currentOrgId,
}: {
  organizations: Organization[];
  currentOrgId?: string;
}) {
  const { enter } = useSession();
  const navigate = useNavigate();
  return (
    <ul className="org-list">
      {organizations.map((org) => (
        <li key={org.orgId}>
          <button
            type="button"
            className="org-list__item"
            aria-current={org.orgId === currentOrgId ? 'true' : undefined}
            disabled={org.orgId === currentOrgId}
            onClick={() => {
              void navigate('/', { replace: true });
              void enter(org.orgId);
            }}
          >
            <span className="org-list__name">{org.name}</span>
            <span className="org-list__detail">
              {org.orgId === currentOrgId ? 'Attiva adesso' : ROLE_LABELS[org.role]}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
