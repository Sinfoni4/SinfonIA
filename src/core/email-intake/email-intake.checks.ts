/**
 * Upload by email: the checks on an email before anything of it is kept. Pure functions on the
 * headers, so they are tested without a mailbox.
 *
 * Only the verdict our provider wrote counts. Providers write it in one of two forms, and only the
 * one of ours is read (EMAIL_INTAKE_AUTH_SOURCE): in the other, whatever it says is the sender's.
 * - «Authentication-Results» (RFC 8601) with the authserv-id of our provider: the first one, the
 *   one it added last, on top of the others;
 * - the ARC chain (RFC 8617), which is what Register.it writes: one «ARC-Authentication-Results»
 *   per hop, numbered i=1, 2, …, each provider adding the next number above the ones it found. The
 *   email reaches the upload address through an alias, so its last two hops are ours: the receipt
 *   from the sender (the one before last, whose verdict counts) and the delivery from the alias to
 *   the mailbox (the last, whose envelope sender is rewritten with SRS at our domain and names the
 *   domain of the receipt). Sets written by the sender sit below them, with lower numbers; an email
 *   sent straight to the mailbox has no alias hop and is refused.
 *
 * The authserv-id is set in EMAIL_INTAKE_AUTHSERV_ID: a name, or a pattern where «*» stands for
 * letters and digits (Register.it signs with the name of each of its servers, e.g. «scott*»). A
 * header with another id may have been written by the sender and is ignored. No verdict: refused.
 * Refused too: a value with quotes, where an address made up for it could read as a verdict.
 */

export type AuthVerdict =
  | { pass: true; by: 'dmarc' | 'dkim' | 'spf'; via: 'authentication-results' | 'arc' }
  | { pass: false };

/** Where the verdict is read: the headers of the email, the most recent first. */
export type AuthHeaders = {
  authenticationResults: readonly string[];
  arcAuthenticationResults: readonly string[];
};

/** Where our provider writes its verdict. */
export type AuthSource = 'arc' | 'authentication-results';

/**
 * Who our provider is: its authserv-id (or pattern), where it writes the verdict and the domain of
 * the upload address.
 */
export type AuthSettings = { authservId: string; source: AuthSource; intakeDomain: string };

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

/** Whether an authserv-id is our provider's: the name, or the pattern with «*». */
export function isOurServer(id: string, authservId: string): boolean {
  const wanted = authservId.trim().toLowerCase();
  const got = id.trim().toLowerCase();
  if (!wanted || !got) return false;
  if (!wanted.includes('*')) return got === wanted;
  const pattern = wanted
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\-]/g, '\\$&'))
    .join('[a-z0-9-]*');
  return new RegExp(`^${pattern}$`).test(got);
}

type Result = { method: string; result: string; props: Map<string, string> };

/** The authserv-id and the results of one header value, comments removed. */
function splitResults(value: string): { id: string; results: Result[] } {
  // "a; dkim=pass header.d=…"@… is a valid envelope address: the provider copies it as it is.
  if (value.includes('"')) return { id: '', results: [] };
  // Comments in parentheses carry no meaning for the verdict.
  const clean = value.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ');
  const parts = clean.split(';').map((p) => p.trim());
  const id = (parts.shift() ?? '').split(' ')[0]?.toLowerCase() ?? '';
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
  return { id, results };
}

/** The results of one Authentication-Results header, or null when its authserv-id is not ours. */
export function parseAuthResults(value: string, authservId: string): Result[] | null {
  const { id, results } = splitResults(value);
  return isOurServer(id, authservId) ? results : null;
}

/** One ARC-Authentication-Results: its number, its authserv-id and its results. */
export function parseArcResults(
  value: string,
): { instance: number; id: string; results: Result[] } | null {
  const match = /^\s*i\s*=\s*(\d+)\s*;(.*)$/is.exec(value);
  if (!match) return null;
  const instance = Number(match[1]);
  if (!Number.isInteger(instance) || instance < 1 || instance > 50) return null;
  return { instance, ...splitResults(match[2]) };
}

/** The envelope domain of an SPF result: the domain of smtp.mailfrom (or the value itself). */
function envelopeDomain(results: Result[]): string {
  const spf = results.find((r) => r.method === 'spf');
  const envelope = spf?.props.get('smtp.mailfrom') ?? '';
  return envelope.includes('@') ? domainOf(envelope) : envelope;
}

/** DMARC passed, or DKIM or SPF passed for a domain aligned with the sender. */
function judge(results: Result[], fromDomain: string): 'dmarc' | 'dkim' | 'spf' | null {
  const dmarc = results.some(
    (r) =>
      r.method === 'dmarc' &&
      r.result === 'pass' &&
      // The domain it passed for, when the provider names it: the sender's, not another one.
      aligned(r.props.get('header.from') ?? fromDomain, fromDomain),
  );
  if (dmarc) return 'dmarc';
  const dkim = results.some(
    (r) =>
      r.method === 'dkim' &&
      r.result === 'pass' &&
      aligned(r.props.get('header.d') ?? '', fromDomain),
  );
  if (dkim) return 'dkim';
  const spf = results.some((r) => {
    if (r.method !== 'spf' || r.result !== 'pass') return false;
    const envelope = r.props.get('smtp.mailfrom') ?? '';
    return aligned(envelope.includes('@') ? domainOf(envelope) : envelope, fromDomain);
  });
  return spf ? 'spf' : null;
}

/**
 * The domain an SRS address (SRS0=hash=tt=domain=local@forwarder) names, when it is one of the
 * forwarder `atDomain`; null otherwise.
 */
export function srsOriginalDomain(envelope: string, atDomain: string): string | null {
  const at = envelope.lastIndexOf('@');
  if (at < 0 || domainOf(envelope) !== atDomain.toLowerCase()) return null;
  const parts = envelope.slice(0, at).toLowerCase().split('=');
  if (parts[0] !== 'srs0' || parts.length < 5) return null;
  return parts[3] || null;
}

/**
 * Whether the sender of `from` is verified by our provider: from Authentication-Results, or from
 * the last two sets of the ARC chain (receipt and alias delivery), as `source` says.
 */
export function authVerdict(
  headers: AuthHeaders,
  settings: AuthSettings,
  from: string,
): AuthVerdict {
  const fromDomain = domainOf(from);
  if (!fromDomain) return { pass: false };
  if (settings.source === 'authentication-results') {
    for (const header of headers.authenticationResults) {
      // It may be ours, and the ones below it are the sender's: never skipped.
      if (header.includes('"')) return { pass: false };
      const results = parseAuthResults(header, settings.authservId);
      if (!results) continue;
      const by = judge(results, fromDomain);
      return by ? { pass: true, by, via: 'authentication-results' } : { pass: false };
    }
    return { pass: false };
  }

  const sets = headers.arcAuthenticationResults.map(parseArcResults);
  if (sets.length === 0 || sets.some((s) => s === null)) return { pass: false };
  const byInstance = new Map<number, NonNullable<(typeof sets)[number]>>();
  for (const set of sets) {
    // Two sets with one number: a chain somebody tampered with.
    if (byInstance.has(set!.instance)) return { pass: false };
    byInstance.set(set!.instance, set!);
  }
  const last = Math.max(...byInstance.keys());
  const delivery = byInstance.get(last);
  const receipt = byInstance.get(last - 1);
  if (!delivery || !receipt) return { pass: false };
  if (!isOurServer(delivery.id, settings.authservId)) return { pass: false };
  if (!isOurServer(receipt.id, settings.authservId)) return { pass: false };
  // The alias hop: the envelope rewritten at our domain, naming the domain of the receipt. It must
  // come from a server of our domain, or the sender made it up and wrote the receipt too.
  const hop = delivery.results.find((r) => r.method === 'spf');
  if (hop?.result !== 'pass') return { pass: false };
  if (delivery.results.some((r) => r.method === 'arc' && r.result === 'fail')) {
    return { pass: false };
  }
  const named = srsOriginalDomain(hop.props.get('smtp.mailfrom') ?? '', settings.intakeDomain);
  const receiptDomain = envelopeDomain(receipt.results);
  if (!named || !receiptDomain || named !== receiptDomain) return { pass: false };
  const by = judge(receipt.results, fromDomain);
  return by ? { pass: true, by, via: 'arc' } : { pass: false };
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
