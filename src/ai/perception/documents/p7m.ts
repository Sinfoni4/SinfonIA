import { EInvoiceError } from './xml-tree.js';

/**
 * SPE F4 (decision 2a): the file inside a signed envelope (.p7m, CAdES: CMS SignedData), as it is or
 * in base64. Only the content is taken out: **the signature is not verified**, and nothing here may
 * say that it is. Enough of BER for that: definite and indefinite lengths, an octet string in pieces.
 */

const SIGNED_DATA = Buffer.from('06092a864886f70d010702', 'hex');
const MAX_DEPTH = 32;
/** A file signed again by someone else: an envelope in an envelope. */
const MAX_ENVELOPES = 3;

const corrupt = () => new EInvoiceError('p7m_corrupt');

type Tlv = { tag: number; constructed: boolean; start: number; end: number; next: number };

/** One element; for an indefinite length its end is found by walking its children. */
function element(buf: Buffer, at: number, limit: number, depth = 0): Tlv {
  if (depth > MAX_DEPTH || at + 2 > limit) throw corrupt();
  const tag = buf[at];
  // Tags of more than one byte are not in what we read.
  if ((tag & 0x1f) === 0x1f) throw corrupt();
  const constructed = (tag & 0x20) !== 0;
  const first = buf[at + 1];
  let start = at + 2;
  if (first === 0x80) {
    if (!constructed) throw corrupt();
    let pos = start;
    while (!(buf[pos] === 0 && buf[pos + 1] === 0)) {
      pos = element(buf, pos, limit, depth + 1).next;
      if (pos + 2 > limit) throw corrupt();
    }
    return { tag, constructed, start, end: pos, next: pos + 2 };
  }
  let length = first;
  if (first > 0x80) {
    const bytes = first & 0x7f;
    if (bytes > 4 || start + bytes > limit) throw corrupt();
    length = buf.readUIntBE(start, bytes);
    start += bytes;
  }
  const end = start + length;
  if (end > limit) throw corrupt();
  return { tag, constructed, start, end, next: end };
}

/** The bytes of an octet string, put together when it is in pieces. */
function octets(buf: Buffer, tlv: Tlv, depth = 0): Buffer {
  if ((tlv.tag & 0x1f) !== 0x04 || depth > MAX_DEPTH) throw corrupt();
  if (!tlv.constructed) return buf.subarray(tlv.start, tlv.end);
  const parts: Buffer[] = [];
  for (let pos = tlv.start; pos < tlv.end;) {
    const part = element(buf, pos, tlv.end);
    parts.push(octets(buf, part, depth + 1));
    pos = part.next;
  }
  return Buffer.concat(parts);
}

const isEnvelope = (buf: Buffer) => {
  if (buf[0] !== 0x30) return false;
  const at = buf.subarray(0, 24).indexOf(SIGNED_DATA);
  // After the sequence's own tag and length (2 to 6 bytes).
  return at >= 2 && at <= 6;
};

/** A base64 envelope (with or without the PEM lines) as bytes, or null. */
function fromBase64(buf: Buffer): Buffer | null {
  const head = buf.subarray(0, 512).toString('latin1');
  const pem = /^\s*-----BEGIN [A-Z0-9 ]+-----\s*/.exec(head);
  const sample = (pem ? head.slice(pem[0].length) : head).replace(/\s+/g, '').slice(0, 48);
  if (sample.length < 32 || !/^[A-Za-z0-9+/]+$/.test(sample)) return null;
  if (!isEnvelope(Buffer.from(sample, 'base64'))) return null;
  const body = buf.toString('latin1').slice(pem ? pem[0].length : 0);
  return Buffer.from(body.replace(/-----END [\s\S]*$/, ''), 'base64');
}

export function isP7m(content: Buffer): boolean {
  return isEnvelope(content) || fromBase64(content) !== null;
}

function contentOf(buf: Buffer): Buffer {
  const outer = element(buf, 0, buf.length);
  const oid = element(buf, outer.start, outer.end);
  const explicit = element(buf, oid.next, outer.end);
  const signed = element(buf, explicit.start, explicit.end);
  // version, digestAlgorithms, encapContentInfo
  const version = element(buf, signed.start, signed.end);
  const digests = element(buf, version.next, signed.end);
  const encap = element(buf, digests.next, signed.end);
  if (explicit.tag !== 0xa0 || signed.tag !== 0x30 || encap.tag !== 0x30) throw corrupt();
  const type = element(buf, encap.start, encap.end);
  // A signature kept apart from its file: there is nothing to read.
  if (type.next >= encap.end) throw new EInvoiceError('p7m_no_content');
  const content = element(buf, type.next, encap.end);
  if (content.tag !== 0xa0) throw corrupt();
  return octets(buf, element(buf, content.start, content.end));
}

/** The file in the envelope; the same content when it is not one. */
export function unwrapP7m(content: Buffer): Buffer {
  let current = content;
  for (let i = 0; i <= MAX_ENVELOPES; i++) {
    const envelope = isEnvelope(current) ? current : fromBase64(current);
    if (!envelope) return current;
    if (i === MAX_ENVELOPES) break;
    current = contentOf(envelope);
  }
  throw corrupt();
}
