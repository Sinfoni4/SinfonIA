import { crc32, deflateRawSync } from 'node:zlib';

/**
 * Fase 5E-1: a ZIP archive written with Node's zlib only (no library): each file deflated, or
 * stored when deflating does not make it smaller (PDFs and images often are compressed already).
 * Names in UTF-8 (flag 11). No ZIP64: at most 65,535 entries and 4 GB, far beyond what is asked.
 */

export type ZipEntry = { name: string; content: Buffer };

const MAX_ENTRIES = 0xffff;
const MAX_SIZE = 0xffffffff;
const UTF8 = 0x0800;

/** Date and time in the MS-DOS format of ZIP (local time of Italy, two-second precision). */
function dosDateTime(d: Date): { time: number; date: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    time: (n('hour') << 11) | (n('minute') << 5) | Math.floor(n('second') / 2),
    date: ((n('year') - 1980) << 9) | (n('month') << 5) | n('day'),
  };
}

export function zip(entries: readonly ZipEntry[], at = new Date()): Buffer {
  if (entries.length > MAX_ENTRIES) throw new Error('Too many files for a ZIP');
  const { time, date } = dosDateTime(at);
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const deflated = deflateRawSync(entry.content);
    const stored = deflated.length >= entry.content.length;
    const data = stored ? entry.content : deflated;
    const crc = crc32(entry.content);
    if (entry.content.length > MAX_SIZE || offset > MAX_SIZE) {
      throw new Error('File too large for a ZIP');
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(UTF8, 8);
    head.writeUInt16LE(stored ? 0 : 8, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(date, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(entry.content.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}
