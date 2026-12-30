/**
 * V5: the size in pixels of a JPEG, PNG or WEBP, from its header and without decoding it. A few
 * kilobytes can hold an image of billions of pixels, and decoding it takes all the memory of the
 * server: whoever decodes an image looks here first.
 */
export type ImageSize = { width: number; height: number };

/** Above it an image is not decoded; the largest photos of today's phones are below. */
export const MAX_IMAGE_PIXELS = 50_000_000;

export class ImageTooLargeError extends Error {
  readonly code = 'IMAGE_TOO_LARGE';
  constructor() {
    super('The image has too many pixels, or its size cannot be read');
    this.name = 'ImageTooLargeError';
  }
}

function jpegSize(buf: Buffer): ImageSize | null {
  let at = 2;
  while (at + 9 <= buf.length) {
    if (buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    // SOF0–SOF15, without DHT (c4), JPG (c8) and DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(at + 5), width: buf.readUInt16BE(at + 7) };
    }
    // The compressed data, or the end: no size before them.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = buf.readUInt16BE(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

function webpSize(buf: Buffer): ImageSize | null {
  if (buf.length < 30) return null;
  const type = buf.subarray(12, 16).toString('latin1');
  if (type === 'VP8X') {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  if (type === 'VP8 ') {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (type === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** The size written in the file, or null when it is not one of these images or is not readable. */
export function imageSize(buf: Buffer): ImageSize | null {
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf);
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (
    buf.length >= 16 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return webpSize(buf);
  }
  return null;
}

/** Throws unless the image says its size and it is one that can be decoded. */
export function assertDecodable(buf: Buffer): void {
  const size = imageSize(buf);
  if (!size || size.width * size.height > MAX_IMAGE_PIXELS) throw new ImageTooLargeError();
}
