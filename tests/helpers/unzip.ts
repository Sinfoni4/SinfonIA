/** Fase 5E-1: reads a ZIP back, entry by entry from its central directory, checking each CRC. */
import { crc32, inflateRawSync } from 'node:zlib';

import { expect } from 'vitest';

export function unzip(file: Buffer): Array<{ name: string; content: Buffer; method: number }> {
  const end = file.length - 22;
  expect(file.readUInt32LE(end)).toBe(0x06054b50);
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  const out: Array<{ name: string; content: Buffer; method: number }> = [];
  for (let i = 0; i < count; i++) {
    expect(file.readUInt32LE(at)).toBe(0x02014b50);
    const method = file.readUInt16LE(at + 10);
    const crc = file.readUInt32LE(at + 16);
    const packed = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const offset = file.readUInt32LE(at + 42);
    const name = file.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const localName = file.readUInt16LE(offset + 26);
    const start = offset + 30 + localName + file.readUInt16LE(offset + 28);
    const data = file.subarray(start, start + packed);
    const content = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    expect(crc32(content)).toBe(crc);
    out.push({ name, content, method });
    at += 46 + nameLength;
  }
  return out;
}
