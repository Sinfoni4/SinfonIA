import { PerceptionError } from '../errors.js';
import { qualityOf, tooLarge, tooSmall, type PhotoQuality } from '../vision/quality.js';

import { readPhotoFile } from './photo-file.js';

import type { PhotoReader } from '../vision/photo-reader.js';

/**
 * SPE F6a: a photo as it arrives. Refused only when it does not open, is too small to hold any
 * text or too large to decode; otherwise the copy to keep, without its metadata, and how well it
 * can be read. Nothing is stored here.
 */
export async function checkPhoto(
  content: Buffer,
  mimeType: string,
  photos: Pick<PhotoReader, 'measure'>,
): Promise<{ clean: Buffer; quality: PhotoQuality }> {
  const unreadable = () =>
    new PerceptionError(
      'La foto non si apre: scattala di nuovo',
      'PERCEPTION_PHOTO_UNREADABLE',
      422,
    );
  const file = readPhotoFile(content, mimeType);
  if (!file) throw unreadable();
  if (tooLarge(file)) {
    throw new PerceptionError(
      'La foto ha troppi pixel: inviala più piccola',
      'PERCEPTION_PHOTO_TOO_LARGE',
      413,
    );
  }
  if (tooSmall(file)) {
    throw new PerceptionError(
      'La foto è troppo piccola per leggerla: avvicinati e scattala di nuovo',
      'PERCEPTION_PHOTO_TOO_SMALL',
      422,
    );
  }
  const measures = await photos.measure(file.clean).catch(() => {
    throw unreadable();
  });
  return { clean: file.clean, quality: qualityOf(measures) };
}
