import { describe, expect, it } from 'vitest';

import { networkOf } from '../src/core/identity/request-origin.js';

describe('the network an address belongs to (V2)', () => {
  it('keeps an IPv4 address as it is, also when written as IPv6', () => {
    expect(networkOf('203.0.113.9')).toBe('203.0.113.9');
    expect(networkOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(networkOf('::FFFF:203.0.113.9')).toBe('203.0.113.9');
  });

  it('keeps the first 64 bits of an IPv6 address', () => {
    expect(networkOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2');
    expect(networkOf('2001:0DB8:0001:0002::1')).toBe('2001:db8:1:2');
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0');
    expect(networkOf('fe80::1%eth0')).toBe('fe80:0:0:0');
    expect(networkOf('::1')).toBe('0:0:0:0');
  });
});
