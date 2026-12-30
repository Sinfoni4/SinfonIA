import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';

const inflate = promisify(inflateRaw);

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 1000;

/**
 * V5: whether a ZIP (an Excel file is one) opens to at most `maxBytes`. The sizes written in the
 * file are what its author says, so every entry is unpacked, and it stops at the limit. False also
 * for what is not a plain ZIP: a library would read it its own way.
 */
export async function unpacksWithin(file: Buffer, maxBytes: number): Promise<boolean> {
  const mark = Buffer.alloc(4);
  mark.writeUInt32LE(END);
  const end = file.lastIndexOf(mark);
  if (end < 0 || end + 22 > file.length) return false;
  const entries = file.readUInt16LE(end + 10);
  const size = file.readUInt32LE(end + 12);
  let at = file.readUInt32LE(end + 16);
  // Nothing between the list and its end, nothing before the archive (nor ZIP64).
  if (entries === 0 || entries > MAX_ENTRIES || at + size !== end) return false;

  let left = maxBytes;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > end || file.readUInt32LE(at) !== CENTRAL) return false;
    const method = file.readUInt16LE(at + 10);
    const packed = file.readUInt32LE(at + 20);
    const local = file.readUInt32LE(at + 42);
    at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
    if (local + 30 > file.length || file.readUInt32LE(local) !== LOCAL) return false;
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    if (from + packed > file.length) return false;
    const data = file.subarray(from, from + packed);
    if (method === 0) left -= data.length;
    else if (method === 8) {
      if (left <= 0) return false;
      try {
        left -= (await inflate(data, { maxOutputLength: left })).length;
      } catch {
        return false; // over the limit, or damaged
      }
    } else return false;
    if (left < 0) return false;
  }
  return at === end;
}
