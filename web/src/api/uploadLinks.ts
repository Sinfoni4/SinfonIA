/** Upload links: a link (and its QR) for one practice or entry, for people outside. */

export type LinkTarget =
  { kind: 'practice'; practiceId: string } | { kind: 'record'; feature: string; recordId: string };

export type UploadLinkState = 'active' | 'expired' | 'revoked' | 'used';

export type UploadLink = {
  id: string;
  label: string;
  message: string | null;
  target: LinkTarget & { title: string };
  expiresAt: string;
  maxFiles: number;
  filesReceived: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  state: UploadLinkState;
  createdBy: { id: string; label: string } | null;
  mine: boolean;
  createdAt: string;
};

/** What the page of the link shows to the external person. */
export type UploadLinkPublic = {
  organization: string;
  label: string;
  message: string | null;
  expiresAt: string;
  remaining: number;
};

export const LINK_STATE_LABELS: Record<UploadLinkState, string> = {
  active: 'attivo',
  expired: 'scaduto',
  revoked: 'revocato',
  used: 'file esauriti',
};

export const LINK_DAYS = [1, 3, 7, 14, 30] as const;
export const LINK_FILES = [1, 5, 10, 20] as const;

/** The list of the links of a target. */
export function uploadLinksQuery(target: LinkTarget): string {
  const params = new URLSearchParams(
    target.kind === 'practice'
      ? { practiceId: target.practiceId }
      : { feature: target.feature, recordId: target.recordId },
  );
  return `/upload-links?${params.toString()}`;
}

/** The address of the page of a link, on this same site; the token after `#` never reaches a log. */
export function uploadLinkAddress(origin: string, token: string): string {
  return `${origin}/app/carica#${token}`;
}

/** Where the page keeps the token for a reload of the same tab (never in the address bar). */
export const LINK_TOKEN_KEY = 'sinfonia.uploadLinkToken';
