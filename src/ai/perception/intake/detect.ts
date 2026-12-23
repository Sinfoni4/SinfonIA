import { detectFileKind } from '../../ocr/text-extraction.js';
import { isP7m } from '../documents/p7m.js';

import type { PerceptionMediaKind } from '@prisma/client';

/**
 * SPE F1b: the kind of a file from its first bytes. The name and the declared type are never
 * trusted. Documents (PDF, XML of the e-invoice also in its signed .p7m envelope), photos (JPEG, PNG, WebP) and audio (Ogg, WebM,
 * MP3, WAV, MP4/M4A); anything else is refused.
 */
export type DetectedMedia = { kind: PerceptionMediaKind; mimeType: string };

const ascii = (content: Buffer, from: number, to: number) =>
  content.subarray(from, to).toString('latin1');

function detectAudio(content: Buffer): string | null {
  if (content.length < 12) return null;
  if (ascii(content, 0, 4) === 'OggS') return 'audio/ogg';
  if (content.readUInt32BE(0) === 0x1a45dfa3) return 'audio/webm';
  if (ascii(content, 0, 4) === 'RIFF' && ascii(content, 8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(content, 0, 3) === 'ID3') return 'audio/mpeg';
  // An MPEG audio frame without tags: 11 bits of sync.
  if (content[0] === 0xff && ((content[1] ?? 0) & 0xe0) === 0xe0) return 'audio/mpeg';
  if (
    ascii(content, 4, 8) === 'ftyp' &&
    /^(M4A |M4B |mp42|isom|iso2|dash)$/.test(ascii(content, 8, 12))
  ) {
    return 'audio/mp4';
  }
  return null;
}

function isXml(content: Buffer): boolean {
  let start = 0;
  if (content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf) start = 3;
  const head = ascii(content, start, Math.min(content.length, start + 512)).trimStart();
  return head.startsWith('<?xml') || /^<[A-Za-z_][\w.-]*(:[\w.-]+)?[\s>]/.test(head);
}

export function detectMedia(content: Buffer): DetectedMedia | null {
  const file = detectFileKind(content);
  if (file === 'pdf') return { kind: 'PDF', mimeType: 'application/pdf' };
  if (file === 'jpeg') return { kind: 'IMAGE', mimeType: 'image/jpeg' };
  if (file === 'png') return { kind: 'IMAGE', mimeType: 'image/png' };
  if (file === 'webp') return { kind: 'IMAGE', mimeType: 'image/webp' };
  const audio = detectAudio(content);
  if (audio) return { kind: 'AUDIO', mimeType: audio };
  if ((file === null || file === 'text') && isP7m(content)) {
    return { kind: 'XML', mimeType: 'application/pkcs7-mime' };
  }
  if (file === 'text' && isXml(content)) return { kind: 'XML', mimeType: 'application/xml' };
  return null;
}
