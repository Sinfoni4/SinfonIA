import { crc32 } from 'node:zlib';

import { readOrientation } from '../../../shared/exif.js';

/**
 * SPE F6a: the copy of a photo that SPE keeps, without what it does not need: position, date,
 * device, comments, thumbnails and anything after the image (some phones append a short video).
 * The pixels are not touched and the photo is not compressed again; how to turn it upright stays,
 * alone. The archive of documents and the PAC photos do not pass from here: there the position is
 * evidence (Fase 5F).
 * Also the size in pixels, from the header, to refuse a huge image before decoding it.
 * A file whose structure is not understood gives null: it must not be kept as it is.
 */
export type PhotoFile = { width: number; height: number; clean: Buffer };

/** A TIFF block with the orientation only (big-endian, as the OCR engine looks for it). */
function orientationTiff(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  return tiff;
}

const startsWith = (buf: Buffer, text: string) =>
  buf.subarray(0, text.length).toString('latin1') === text;

/** Where the compressed data that start at `at` end: the next marker, or the end of the file. */
function scanEnd(buf: Buffer, at: number): number {
  let i = at;
  while (i + 1 < buf.length) {
    i = buf.indexOf(0xff, i);
    if (i < 0 || i + 1 >= buf.length) return buf.length;
    const next = buf[i + 1];
    if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return i;
    i += next === 0xff ? 1 : 2;
  }
  return buf.length;
}

function keepSegment(marker: number, body: Buffer): boolean {
  // JFIF without its thumbnail, colour profile, Adobe colour transform.
  if (marker === 0xe0) return startsWith(body, 'JFIF\0') && body.length === 14;
  if (marker === 0xe2) return startsWith(body, 'ICC_PROFILE\0');
  if (marker === 0xee) return startsWith(body, 'Adobe');
  if (marker >= 0xe0 && marker <= 0xef) return false;
  return marker !== 0xfe; // comments
}

function jpeg(buf: Buffer): PhotoFile | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const orientation = readOrientation(buf, 'image/jpeg');
  const parts = [buf.subarray(0, 2)];
  if (orientation !== 1) {
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), orientationTiff(orientation)]);
    const head = Buffer.from([0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    parts.push(head, body);
  }
  let size: { width: number; height: number } | null = null;
  let scans = 0;
  let at = 2;
  while (at + 1 < buf.length) {
    if (buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0xd9) break; // what follows the image is left out
    if (at + 4 > buf.length) return null;
    const length = buf.readUInt16BE(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > buf.length) return null;
    const body = buf.subarray(at + 4, end);
    // SOF0–SOF15, without DHT (c4), JPG (c8) and DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (body.length < 5) return null;
      size ??= { height: body.readUInt16BE(1), width: body.readUInt16BE(3) };
    }
    if (marker === 0xda) {
      const next = scanEnd(buf, end);
      parts.push(buf.subarray(at, next));
      scans += 1;
      at = next;
      continue;
    }
    if (keepSegment(marker, body)) parts.push(buf.subarray(at, end));
    at = end;
  }
  if (!size || scans === 0) return null;
  parts.push(Buffer.from([0xff, 0xd9]));
  return { ...size, clean: Buffer.concat(parts) };
}

/** What a PNG needs to be shown as it is; texts, dates and EXIF are left out. */
const PNG_KEEP = new Set(
  'IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP cICP sBIT bKGD pHYs acTL fcTL fdAT'.split(' '),
);

function pngChunk(type: string, body: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + body.length);
  chunk.writeUInt32BE(body.length, 0);
  chunk.write(type, 4, 'latin1');
  body.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + body.length)), 8 + body.length);
  return chunk;
}

function png(buf: Buffer): PhotoFile | null {
  const orientation = readOrientation(buf, 'image/png');
  const parts = [buf.subarray(0, 8)];
  let size: { width: number; height: number } | null = null;
  let data = 0;
  let at = 8;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (end > buf.length) return null;
    if (type === 'IHDR') {
      if (length !== 13) return null;
      size = { width: buf.readUInt32BE(at + 8), height: buf.readUInt32BE(at + 12) };
    }
    if (type === 'IDAT') data += length;
    if (PNG_KEEP.has(type)) parts.push(buf.subarray(at, end));
    if (type === 'IHDR' && orientation !== 1) {
      parts.push(pngChunk('eXIf', orientationTiff(orientation)));
    }
    if (type === 'IEND') return size && data > 0 ? { ...size, clean: Buffer.concat(parts) } : null;
    at = end;
  }
  return null;
}

const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ICCP', 'ANIM', 'ANMF']);

function webpSize(type: string, body: Buffer): { width: number; height: number } | null {
  if (type === 'VP8X' && body.length >= 10) {
    return { width: body.readUIntLE(4, 3) + 1, height: body.readUIntLE(7, 3) + 1 };
  }
  if (type === 'VP8 ' && body.length >= 10) {
    return { width: body.readUInt16LE(6) & 0x3fff, height: body.readUInt16LE(8) & 0x3fff };
  }
  if (type === 'VP8L' && body.length >= 5 && body[0] === 0x2f) {
    const bits = body.readUInt32LE(1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function webpChunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

function webp(buf: Buffer): PhotoFile | null {
  const orientation = readOrientation(buf, 'image/webp');
  const parts: Buffer[] = [];
  let size: { width: number; height: number } | null = null;
  let extended = false;
  const fileEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  let at = 12;
  while (at + 8 <= fileEnd) {
    const type = buf.toString('latin1', at, at + 4);
    const length = buf.readUInt32LE(at + 4);
    const end = at + 8 + length;
    if (end > buf.length) return null;
    const body = Buffer.from(buf.subarray(at + 8, end));
    size ??= webpSize(type, body);
    if (type === 'VP8X' && body.length > 0) {
      extended = true;
      // Which metadata follow: none of XMP, EXIF only for the orientation.
      body[0] = (body[0] & ~0x0c) | (orientation !== 1 ? 0x08 : 0);
    }
    if (WEBP_KEEP.has(type)) parts.push(webpChunk(type, body));
    at = end + (length % 2);
  }
  if (!size || parts.length === 0) return null;
  if (extended && orientation !== 1) parts.push(webpChunk('EXIF', orientationTiff(orientation)));
  const content = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...parts]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(content.length, 4);
  return { ...size, clean: Buffer.concat([head, content]) };
}

export function readPhotoFile(buf: Buffer, mimeType: string): PhotoFile | null {
  const read =
    mimeType === 'image/jpeg'
      ? jpeg(buf)
      : mimeType === 'image/png'
        ? png(buf)
        : mimeType === 'image/webp'
          ? webp(buf)
          : null;
  return read && read.width > 0 && read.height > 0 ? read : null;
}
