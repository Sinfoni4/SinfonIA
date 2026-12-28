import { fileProblem } from '@/api/send-file';

/** Il lato lungo che basta per leggere una fattura. */
const LONG_SIDE = 2400;

/**
 * Una foto dritta, come l'ha scattata il telefono, e non più grande di quanto serve per leggerla.
 * Dove il browser non ci riesce, la foto com'è: decide il server.
 */
export async function uprightJpeg(file: File): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    return blob ?? file;
  } catch {
    return file;
  }
}

/**
 * Una foto pronta da mandare: quelle che il server non prenderebbe, perché troppo pesanti o in un
 * formato come HEIC, si alleggeriscono qui. Le altre, i PDF e ciò che il browser non sa aprire
 * restano com'erano: il motivo del rifiuto lo dice `fileProblem`.
 */
export async function readyFile(file: File): Promise<File> {
  const picture = file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name);
  if (!picture || file.size === 0 || !fileProblem(file)) return file;
  const light = await uprightJpeg(file);
  if (light === file) return file;
  return new File([light], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' });
}
