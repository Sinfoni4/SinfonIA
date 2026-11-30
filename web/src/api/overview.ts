/** Fase 2E-2: what the home adds for a company and for a network. */

export type CompanyOverview = {
  archive: { toVerify: number; expiring: number } | null;
  communicationsUnread: number | null;
  modules: Array<{ id: string; label: string }>;
};

export type NetworkOverview = {
  members: { active: number; pending: number };
  requests: { open: number; overdue: number; fulfilled30: number };
  grants: { active: number; expiring: number };
  communications: { sent: number; reached: number; read: number };
  workload: Array<{ userId: string; email: string; open: number }>;
};

/** The share read, as «40%», or «—» without communications. */
export function readShare(c: NetworkOverview['communications']): string {
  return c.reached === 0 ? '—' : `${Math.round((c.read * 100) / c.reached)}%`;
}
