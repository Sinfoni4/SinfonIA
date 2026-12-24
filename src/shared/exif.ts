/**
 * Fase 5F-1 (PAC-08): reads the EXIF metadata of a photo — date taken, position, make, model and
 * software — from JPEG (APP1 «Exif»), PNG (chunk eXIf) and WEBP (chunk EXIF). It only reads: the
 * file is never changed. A damaged or unusual file gives «no metadata», never an error.
 */

export type ImageGps = {
  lat: number;
  lon: number;
  /** Metres above sea level; negative below. */
  altitude: number | null;
  /** Horizontal accuracy in metres (GPSHPositioningError), when the device wrote it. */
  accuracy: number | null;
};

export type ImageMeta = {
  /** Whether the file holds readable EXIF metadata at all. */
  hasExif: boolean;
  /** Date and time taken, as the camera wrote it (local time, YYYY-MM-DDTHH:mm:ss). */
  takenAt: string | null;
  /** The offset from UTC of `takenAt` (+02:00), when the camera wrote it. */
  takenOffset: string | null;
  gps: ImageGps | null;
  make: string | null;
  model: string | null;
  software: string | null;
};

const NONE: ImageMeta = {
  hasExif: false,
  takenAt: null,
  takenOffset: null,
  gps: null,
  make: null,
  model: null,
  software: null,
};

const MAX_ENTRIES = 512;

/** The TIFF block of the EXIF metadata in an image, or null. */
function tiffOf(buf: Buffer, mimeType: string): Buffer | null {
  if (mimeType === 'image/jpeg') return jpegTiff(buf);
  if (mimeType === 'image/png') return pngTiff(buf);
  if (mimeType === 'image/webp') return webpTiff(buf);
  return null;
}

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');

function withoutExifHeader(block: Buffer): Buffer {
  return block.subarray(0, 6).equals(EXIF_HEADER) ? block.subarray(6) : block;
}

function jpegTiff(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= buf.length) {
    if (buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    // Markers without a length; the scan (SOS) or the end (EOI) come after every APPn.
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    const length = buf.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > buf.length) return null;
    const body = buf.subarray(at + 4, at + 2 + length);
    if (marker === 0xe1 && body.subarray(0, 6).equals(EXIF_HEADER)) return body.subarray(6);
    at += 2 + length;
  }
  return null;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngTiff(buf: Buffer): Buffer | null {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let at = 8;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const end = at + 8 + length;
    if (end + 4 > buf.length) return null;
    if (type === 'eXIf') return withoutExifHeader(buf.subarray(at + 8, end));
    if (type === 'IEND') return null;
    at = end + 4; // CRC
  }
  return null;
}

function webpTiff(buf: Buffer): Buffer | null {
  if (
    buf.length < 12 ||
    buf.toString('latin1', 0, 4) !== 'RIFF' ||
    buf.toString('latin1', 8, 12) !== 'WEBP'
  ) {
    return null;
  }
  let at = 12;
  while (at + 8 <= buf.length) {
    const type = buf.toString('latin1', at, at + 4);
    const length = buf.readUInt32LE(at + 4);
    const end = at + 8 + length;
    if (end > buf.length) return null;
    if (type === 'EXIF') return withoutExifHeader(buf.subarray(at + 8, end));
    at = end + (length % 2); // chunks are padded to an even size
  }
  return null;
}

type Entry = { type: number; count: number; valueAt: number };

/** The entries of a TIFF directory by tag, read with bounds checks. */
class Tiff {
  private readonly little: boolean;

  constructor(private readonly buf: Buffer) {
    const order = buf.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') throw new Error('not TIFF');
    this.little = order === 'II';
    if (this.u16(2) !== 42) throw new Error('not TIFF');
  }

  u16(at: number): number {
    return this.little ? this.buf.readUInt16LE(at) : this.buf.readUInt16BE(at);
  }

  u32(at: number): number {
    return this.little ? this.buf.readUInt32LE(at) : this.buf.readUInt32BE(at);
  }

  firstIfd(): number {
    return this.u32(4);
  }

  ifd(offset: number): Map<number, Entry> {
    const entries = new Map<number, Entry>();
    if (offset < 8 || offset + 2 > this.buf.length) return entries;
    const count = Math.min(this.u16(offset), MAX_ENTRIES);
    for (let i = 0; i < count; i++) {
      const at = offset + 2 + i * 12;
      if (at + 12 > this.buf.length) break;
      const tag = this.u16(at);
      const type = this.u16(at + 2);
      const n = this.u32(at + 4);
      const size = SIZES[type];
      if (!size || n === 0) continue;
      const bytes = size * n;
      const valueAt = bytes <= 4 ? at + 8 : this.u32(at + 8);
      if (valueAt + bytes > this.buf.length) continue;
      if (!entries.has(tag)) entries.set(tag, { type, count: n, valueAt });
    }
    return entries;
  }

  text(e: Entry | undefined): string | null {
    if (!e || (e.type !== 2 && e.type !== 7)) return null;
    const raw = this.buf.toString('latin1', e.valueAt, e.valueAt + Math.min(e.count, 200));
    // Up to the first NUL, with control characters as spaces.
    const end = raw.indexOf('\0');
    const clean = [...(end >= 0 ? raw.slice(0, end) : raw)]
      .map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
      .join('')
      .trim();
    return clean ? clean.slice(0, 100) : null;
  }

  number(e: Entry | undefined, index = 0): number | null {
    if (!e || index >= e.count) return null;
    const at = e.valueAt + index * SIZES[e.type];
    switch (e.type) {
      case 1:
      case 7:
        return this.buf[at];
      case 3:
        return this.u16(at);
      case 4:
        return this.u32(at);
      case 9:
        return this.little ? this.buf.readInt32LE(at) : this.buf.readInt32BE(at);
      case 5: {
        const den = this.u32(at + 4);
        return den === 0 ? null : this.u32(at) / den;
      }
      case 10: {
        const num = this.little ? this.buf.readInt32LE(at) : this.buf.readInt32BE(at);
        const den = this.little ? this.buf.readInt32LE(at + 4) : this.buf.readInt32BE(at + 4);
        return den === 0 ? null : num / den;
      }
      default:
        return null;
    }
  }
}

/** Bytes of one value of each TIFF type (BYTE, ASCII, SHORT, LONG, RATIONAL, UNDEFINED, …). */
const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

const TAG = {
  make: 0x010f,
  model: 0x0110,
  software: 0x0131,
  exifIfd: 0x8769,
  gpsIfd: 0x8825,
  taken: 0x9003,
  digitized: 0x9004,
  takenOffset: 0x9011,
  latRef: 1,
  lat: 2,
  lonRef: 3,
  lon: 4,
  altRef: 5,
  alt: 6,
  accuracy: 31,
} as const;

function dateOf(value: string | null): string | null {
  const m = value?.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

function offsetOf(value: string | null): string | null {
  const m = value?.match(/^([+-])(\d{2}):(\d{2})$/);
  return m && Number(m[2]) <= 14 && Number(m[3]) < 60 ? value : null;
}

function degrees(tiff: Tiff, e: Entry | undefined, ref: string | null): number | null {
  if (!e || e.count < 3) return null;
  const [d, m, s] = [0, 1, 2].map((i) => tiff.number(e, i));
  if (d === null || m === null || s === null) return null;
  const value = d + m / 60 + s / 3600;
  return ref === 'S' || ref === 'W' ? -value : value;
}

function gpsOf(tiff: Tiff, gps: Map<number, Entry>): ImageGps | null {
  const lat = degrees(tiff, gps.get(TAG.lat), tiff.text(gps.get(TAG.latRef)));
  const lon = degrees(tiff, gps.get(TAG.lon), tiff.text(gps.get(TAG.lonRef)));
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // 0,0 is what some devices write when they had no fix.
  if (lat === 0 && lon === 0) return null;
  const alt = tiff.number(gps.get(TAG.alt));
  const below = tiff.number(gps.get(TAG.altRef)) === 1;
  const accuracy = tiff.number(gps.get(TAG.accuracy));
  return {
    lat: round(lat, 7),
    lon: round(lon, 7),
    altitude: alt === null || !Number.isFinite(alt) ? null : round(below ? -alt : alt, 1),
    accuracy: accuracy === null || !Number.isFinite(accuracy) ? null : round(accuracy, 1),
  };
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** The metadata of an image; `null` for files that are not JPEG, PNG or WEBP. */
export function readImageMeta(bytes: Uint8Array, mimeType: string): ImageMeta | null {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) return null;
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const block = tiffOf(buf, mimeType);
    if (!block || block.length < 8) return { ...NONE };
    const tiff = new Tiff(block);
    const ifd0 = tiff.ifd(tiff.firstIfd());
    if (ifd0.size === 0) return { ...NONE };
    const exifAt = tiff.number(ifd0.get(TAG.exifIfd));
    const gpsAt = tiff.number(ifd0.get(TAG.gpsIfd));
    const exif = exifAt ? tiff.ifd(exifAt) : new Map<number, Entry>();
    const gps = gpsAt ? tiff.ifd(gpsAt) : new Map<number, Entry>();
    const takenAt =
      dateOf(tiff.text(exif.get(TAG.taken))) ?? dateOf(tiff.text(exif.get(TAG.digitized)));
    return {
      hasExif: true,
      takenAt,
      takenOffset: takenAt ? offsetOf(tiff.text(exif.get(TAG.takenOffset))) : null,
      gps: gpsOf(tiff, gps),
      make: tiff.text(ifd0.get(TAG.make)),
      model: tiff.text(ifd0.get(TAG.model)),
      software: tiff.text(ifd0.get(TAG.software)),
    };
  } catch {
    return { ...NONE };
  }
}

/** How the photo must be turned to be upright (EXIF orientation, 1–8); 1 when it does not say. */
export function readOrientation(buf: Buffer, mimeType: string): number {
  try {
    const block = tiffOf(buf, mimeType);
    if (!block || block.length < 8) return 1;
    const tiff = new Tiff(block);
    const value = tiff.number(tiff.ifd(tiff.firstIfd()).get(0x0112));
    return value !== null && value >= 1 && value <= 8 ? value : 1;
  } catch {
    return 1;
  }
}

/** Programs that change a photo (not the firmware of a camera or a phone). */
const EDITORS = [
  'photoshop',
  'lightroom',
  'adobe',
  'gimp',
  'snapseed',
  'picsart',
  'affinity',
  'pixelmator',
  'paint.net',
  'canva',
  'facetune',
  'luminar',
  'capture one',
  'darktable',
  'rawtherapee',
  'acdsee',
  'photoscape',
  'fotor',
  'vsco',
  'polarr',
  'photopea',
  'paintshop',
  'corel',
  'inkscape',
  'krita',
];

/** Whether the software that wrote the file is a program that edits photos. */
export function isEditor(software: string | null): boolean {
  if (!software) return false;
  const s = software.toLowerCase();
  return EDITORS.some((name) => s.includes(name));
}

/** Distance in metres between two points (haversine). */
export function distanceMetres(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
