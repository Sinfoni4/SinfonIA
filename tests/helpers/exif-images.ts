/** Fase 5F-1: small JPEG, PNG and WEBP files with hand-built EXIF metadata, for tests. */

/** A value of a TIFF entry: text (ASCII), rationals ([num, den] pairs), SHORT/LONG or BYTE. */
type Value =
  | { ascii: string }
  | { rational: Array<[number, number]> }
  | { short: number }
  | { long: number }
  | { byte: number };
export type Entries = Record<number, Value>;

/** A TIFF block with IFD0, an Exif directory and a GPS directory, in either byte order. */
export function buildTiff(
  ifd0: Entries,
  exif: Entries | null,
  gps: Entries | null,
  little = true,
): Buffer {
  const dirs: Entries[] = [ifd0, ...(exif ? [exif] : []), ...(gps ? [gps] : [])];
  const sizes = dirs.map((d) => 2 + 12 * (Object.keys(d).length + 2) + 4);
  const at: number[] = [];
  let next = 8;
  for (const size of sizes) {
    at.push(next);
    next += size;
  }
  const first = { ...ifd0 };
  if (exif) first[0x8769] = { long: at[1] };
  if (gps) first[0x8825] = { long: at[exif ? 2 : 1] };
  dirs[0] = first;

  const data: Buffer[] = [];
  let dataAt = next;
  const head = Buffer.alloc(next);
  const u16 = (b: Buffer, o: number, v: number) =>
    little ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o);
  const u32 = (b: Buffer, o: number, v: number) =>
    little ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o);
  head.write(little ? 'II' : 'MM', 0, 'latin1');
  u16(head, 2, 42);
  u32(head, 4, 8);
  dirs.forEach((dir, i) => {
    const tags = Object.keys(dir)
      .map(Number)
      .sort((a, b) => a - b);
    u16(head, at[i], tags.length);
    tags.forEach((tag, j) => {
      const e = at[i] + 2 + j * 12;
      const v = dir[tag];
      u16(head, e, tag);
      if ('ascii' in v) {
        const bytes = Buffer.from(`${v.ascii}\0`, 'latin1');
        u16(head, e + 2, 2);
        u32(head, e + 4, bytes.length);
        if (bytes.length <= 4) bytes.copy(head, e + 8);
        else {
          u32(head, e + 8, dataAt);
          data.push(bytes);
          dataAt += bytes.length;
        }
      } else if ('rational' in v) {
        const bytes = Buffer.alloc(8 * v.rational.length);
        v.rational.forEach(([n, d], k) => {
          u32(bytes, k * 8, n);
          u32(bytes, k * 8 + 4, d);
        });
        u16(head, e + 2, 5);
        u32(head, e + 4, v.rational.length);
        u32(head, e + 8, dataAt);
        data.push(bytes);
        dataAt += bytes.length;
      } else if ('short' in v) {
        u16(head, e + 2, 3);
        u32(head, e + 4, 1);
        u16(head, e + 8, v.short);
      } else if ('long' in v) {
        u16(head, e + 2, 4);
        u32(head, e + 4, 1);
        u32(head, e + 8, v.long);
      } else {
        u16(head, e + 2, 1);
        u32(head, e + 4, 1);
        head[e + 8] = v.byte;
      }
    });
  });
  return Buffer.concat([head, ...data]);
}

const EXIF = Buffer.from('Exif\0\0', 'latin1');

export function jpegWith(tiff: Buffer | null): Buffer {
  const parts = [Buffer.from([0xff, 0xd8])];
  // A JFIF segment first, as cameras and phones write.
  const jfif = Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1');
  const app0 = Buffer.alloc(4);
  app0.writeUInt16BE(0xffe0, 0);
  app0.writeUInt16BE(jfif.length + 2, 2);
  parts.push(app0, jfif);
  if (tiff) {
    const body = Buffer.concat([EXIF, tiff]);
    const app1 = Buffer.alloc(4);
    app1.writeUInt16BE(0xffe1, 0);
    app1.writeUInt16BE(body.length + 2, 2);
    parts.push(app1, body);
  }
  parts.push(Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]));
  return Buffer.concat(parts);
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

export function pngWith(tiff: Buffer | null): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.alloc(13)),
    ...(tiff ? [chunk('eXIf', tiff)] : []),
    chunk('IDAT', Buffer.alloc(3)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function riff(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

export function webpWith(tiff: Buffer | null, header = false): Buffer {
  const body = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    riff('VP8X', Buffer.alloc(10)),
    riff('VP8 ', Buffer.alloc(5)),
    ...(tiff ? [riff('EXIF', header ? Buffer.concat([EXIF, tiff]) : tiff)] : []),
  ]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** A phone photo near Cormons (45.95, 13.47), taken on 3 December 2026 at 10:15 (+01:00). */
export function phoneTiff(
  little = true,
  extra: Entries = {},
  taken = '2026:12:03 10:15:30',
): Buffer {
  return buildTiff(
    { 0x010f: { ascii: 'Samsung' }, 0x0110: { ascii: 'SM-A546B' }, ...extra },
    { 0x9003: { ascii: taken }, 0x9011: { ascii: '+01:00' } },
    {
      1: { ascii: 'N' },
      2: {
        rational: [
          [45, 1],
          [57, 1],
          [0, 1],
        ],
      },
      3: { ascii: 'E' },
      4: {
        rational: [
          [13, 1],
          [28, 1],
          [1200, 100],
        ],
      },
      5: { byte: 0 },
      6: { rational: [[612, 10]] },
      31: { rational: [[45, 10]] },
    },
    little,
  );
}
