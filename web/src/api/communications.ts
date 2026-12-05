/** Fase 2D: communications of a network to its member companies, and their answers. */

export type CommunicationKind = 'SERVICE' | 'INFO';

export const KIND_LABELS: Record<CommunicationKind, string> = {
  SERVICE: 'Di servizio',
  INFO: 'Informativa',
};

/** What each kind means for the companies; `sender` is who writes: the network or (Fase 6A-2) the CAA. */
export function kindHint(kind: CommunicationKind, sender: 'rete' | 'CAA'): string {
  return kind === 'SERVICE'
    ? 'arriva a tutte le aziende scelte, anche a chi ha rinunciato alle informative'
    : `non arriva alle aziende che hanno rinunciato alle informative ${sender === 'CAA' ? 'del CAA' : 'della rete'}`;
}

export const MAX_TITLE = 120;
export const MAX_BODY = 4000;
export const MAX_REPLY = 2000;

export type Target = {
  orgId: string;
  name: string;
  municipality: string | null;
  sector: string | null;
  infoCommunications: boolean;
};

export type SentSummary = {
  id: string;
  shortId: string;
  kind: CommunicationKind;
  title: string;
  confidential: boolean;
  createdAt: string;
  withdrawnAt: string | null;
  recipients: number;
  read: number;
  replies: number;
};

export type SentDetail = SentSummary & {
  body: string;
  companies: Array<{
    orgId: string;
    name: string;
    municipality: string | null;
    readAt: string | null;
  }>;
  answers: Array<{
    id: string;
    orgId: string;
    organization: string;
    body: string;
    createdAt: string;
  }>;
};

export type ReceivedSummary = {
  id: string;
  shortId: string;
  network: string;
  kind: CommunicationKind;
  title: string;
  confidential: boolean;
  createdAt: string;
  readAt: string | null;
  withdrawn: boolean;
};

export type ReceivedDetail = ReceivedSummary & {
  body: string;
  canReply: boolean;
  answers: Array<{ id: string; body: string; createdAt: string }>;
};

export type SendResult = { id: string; recipients: number; skipped: number };

/** The companies that pass the filters: words in the name, a municipality, a sector. */
export function filterTargets(
  targets: Target[],
  filter: { text: string; municipality: string; sector: string },
): Target[] {
  const text = filter.text.trim().toLowerCase();
  return targets.filter(
    (t) =>
      (!text || t.name.toLowerCase().includes(text)) &&
      (!filter.municipality || t.municipality === filter.municipality) &&
      (!filter.sector || t.sector === filter.sector),
  );
}

/** The distinct values of a field, sorted, for the filters. */
export function choicesOf(targets: Target[], field: 'municipality' | 'sector'): string[] {
  return [...new Set(targets.map((t) => t[field]).filter((v): v is string => !!v))].sort((a, b) =>
    a.localeCompare(b, 'it'),
  );
}
