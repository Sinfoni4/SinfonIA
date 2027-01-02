import { useQuery } from '@tanstack/react-query';

import { ROLE_HINTS, ROLE_NAMES, ROLES, type CustomRole } from '../api/members';
import { useSession } from '../session/session';

import type { Me, Role } from '../api/client';

/** A4-3: what an invitation gives: a base role, or a role of the organization built on it. */
export type InviteRole = { role: Role; roleId: string | null };

/** The body of an invitation: a server before A4-3 does not know `roleId`, sent only when chosen. */
export function inviteRoleBody(value: InviteRole): { role: Role; roleId?: string } {
  return value.roleId ? { role: value.role, roleId: value.roleId } : { role: value.role };
}

/** One choice for the person invited: the custom roles are beside the base ones. */
export function InviteRoleSelect(props: {
  me: Me;
  id: string;
  value: InviteRole;
  onChange: (value: InviteRole) => void;
}) {
  const { api } = useSession();
  const orgId = props.me.current.orgId;
  const roles = useQuery({
    queryKey: ['members', orgId, 'roles'],
    queryFn: () => api<CustomRole[]>('/roles'),
  });
  const custom = roles.data ?? [];
  const pick = (value: string) => {
    const role = custom.find((r) => r.id === value);
    props.onChange(
      role ? { role: role.baseRole, roleId: role.id } : { role: value as Role, roleId: null },
    );
  };
  const base = ROLES.map((r) => (
    <option key={r} value={r}>
      {ROLE_NAMES[r]} — {ROLE_HINTS[r]}
    </option>
  ));
  return (
    <select
      id={props.id}
      value={props.value.roleId ?? props.value.role}
      onChange={(e) => pick(e.target.value)}
    >
      {custom.length === 0 ? (
        base
      ) : (
        <>
          <optgroup label="Ruoli di base">{base}</optgroup>
          <optgroup label="Ruoli personalizzati">
            {custom.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} — da {ROLE_NAMES[r.baseRole].toLowerCase()}
              </option>
            ))}
          </optgroup>
        </>
      )}
    </select>
  );
}
