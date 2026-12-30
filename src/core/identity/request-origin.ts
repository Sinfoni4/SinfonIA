import { isIPv6 } from 'node:net';

const IPV4_AS_IPV6 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * The network a request comes from, to count by origin: an IPv4 address as it is, the first 64
 * bits of an IPv6 one, because a single line has a whole /64 and changes address inside it.
 */
export function networkOf(address: string): string {
  const mapped = IPV4_AS_IPV6.exec(address);
  if (mapped) return mapped[1];
  const plain = address.split('%')[0];
  if (!isIPv6(plain)) return address;
  const [head, tail] = plain.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(':') : [];
    // A dotted end (::1.2.3.4) counts for two groups; it is never in the first four here.
    const length = last.length + (tail.includes('.') ? 1 : 0);
    while (groups.length + length < 8) groups.push('0');
    groups.push(...last);
  }
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':');
}
