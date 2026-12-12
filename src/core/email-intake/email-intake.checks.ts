/**
 * Upload by email: the checks on an email before anything of it is kept. Pure functions on the
 * headers, so they are tested without a mailbox.
 *
 * Only the verdict the receiving server wrote counts (RFC 8601): the «Authentication-Results»
 * headers with the authserv-id of our provider, set in EMAIL_INTAKE_AUTHSERV_ID. A header with
 * another id may have been written by the sender and is ignored. An email with no such header is
 * not verified, and is refused.
 */

export type AuthVerdict = { pass: true; by: 'dmarc' | 'dkim' | 'spf' } | { pass: false };

/** The domain of an address, lower case; '' when there is none. */
export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 0
    ? ''
    : address
        .slice(at + 1)
        .trim()
        .toLowerCase()
        .replace(/[>.\s]+$/, '');
}

/** Relaxed alignment: the same domain, or one a subdomain of the other. */
function aligned(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

type Result = { method: string; result: string; props: Map<string, string> };

/** The results of one Authentication-Results header, or null when its authserv-id is not ours. */
export function parseAuthResults(value: string, authservId: string): Result[] | null {
  // Comments in parentheses carry no meaning for the verdict.
  const clean = value.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ');
  const parts = clean.split(';').map((p) => p.trim());
  const id = (parts.shift() ?? '').split(' ')[0]?.toLowerCase() ?? '';
  if (!id || id !== authservId.trim().toLowerCase()) return null;
  const results: Result[] = [];
  for (const part of parts) {
    const tokens = part.split(' ').filter(Boolean);
    const head = /^([a-z0-9-]+)=([a-z]+)$/i.exec(tokens[0] ?? '');
    if (!head) continue;
    const props = new Map<string, string>();
    for (const token of tokens.slice(1)) {
      const kv = /^([a-z0-9.-]+)=(.+)$/i.exec(token);
      if (kv) props.set(kv[1].toLowerCase(), kv[2].replace(/^"|"$/g, '').toLowerCase());
    }
    results.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return results;
}

/**
 * Whether the sender of `from` is verified: DMARC passed, or DKIM passed for an aligned domain,
 * or SPF passed for an aligned envelope domain. Only the first header with our authserv-id is
 * read: the one our provider added last, on top of the others.
 */
export function authVerdict(
  headers: readonly string[],
  authservId: string,
  from: string,
): AuthVerdict {
  const fromDomain = domainOf(from);
  if (!fromDomain) return { pass: false };
  for (const header of headers) {
    const results = parseAuthResults(header, authservId);
    if (!results) continue;
    if (results.some((r) => r.method === 'dmarc' && r.result === 'pass')) {
      return { pass: true, by: 'dmarc' };
    }
    const dkim = results.some(
      (r) =>
        r.method === 'dkim' &&
        r.result === 'pass' &&
        aligned(r.props.get('header.d') ?? '', fromDomain),
    );
    if (dkim) return { pass: true, by: 'dkim' };
    const spf = results.some((r) => {
      if (r.method !== 'spf' || r.result !== 'pass') return false;
      const envelope = r.props.get('smtp.mailfrom') ?? '';
      return aligned(envelope.includes('@') ? domainOf(envelope) : envelope, fromDomain);
    });
    if (spf) return { pass: true, by: 'spf' };
    return { pass: false };
  }
  return { pass: false };
}

/**
 * An automatic email (auto-reply, list, bounce): never answered, so two robots never write to
 * each other forever.
 */
export function isAutomatic(header: (name: string) => string | undefined): boolean {
  const auto = header('auto-submitted');
  if (auto && auto.trim().toLowerCase() !== 'no') return true;
  const precedence = header('precedence')?.trim().toLowerCase();
  if (precedence && ['bulk', 'list', 'junk', 'auto_reply'].includes(precedence)) return true;
  if (header('x-autoreply') || header('x-autorespond') || header('list-id')) return true;
  const returnPath = header('return-path');
  if (returnPath !== undefined && /^\s*<?\s*>?\s*$/.test(returnPath)) return true;
  return false;
}

/** Whether the email was sent to the upload address (To, Cc, or the delivery headers). */
export function sentTo(addresses: readonly string[], intake: string): boolean {
  const wanted = intake.trim().toLowerCase();
  return addresses.some((a) => a.trim().toLowerCase() === wanted);
}

/** The subject kept: one line, at most 200 characters. */
export function shortSubject(subject: string | undefined): string | null {
  const one = (subject ?? '').replace(/\s+/g, ' ').trim();
  return one ? one.slice(0, 200) : null;
}
