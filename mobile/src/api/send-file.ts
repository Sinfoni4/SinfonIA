/** Le regole per mandare un file, le stesse da una pratica e dalla Home. */
import { ApiError } from './http';

/** Tipi precisi, non image/*: così l'iPhone converte da solo le foto HEIC in JPEG. */
export const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';
export const FILE_TYPES = `${PHOTO_TYPES},application/pdf`;

/** Il limite normale del server, che ricontrolla comunque. */
const MAX_BYTES = 10 * 1024 * 1024;

/** Nessuna risposta, o un intermediario che ha rinunciato: il file può essere arrivato lo stesso. */
export const uncertain = (err: unknown) =>
  err instanceof ApiError && err.code !== 'OFFLINE' && [0, 502, 504].includes(err.status);

/** Lo stesso file c'è già: si può mandare comunque. */
export const isDuplicate = (err: unknown) =>
  err instanceof ApiError &&
  (err.code === 'DUPLICATE_ATTACHMENT' || err.code === 'DUPLICATE_DOCUMENT');

/** Perché un file non si può mandare, prima ancora di provarci. */
export function fileProblem(file: File): string | null {
  if (file.size === 0) return 'Il file è vuoto.';
  // Alcuni telefoni non dicono il tipo: allora vale l'estensione, e decide il server.
  const known = file.type
    ? FILE_TYPES.split(',').includes(file.type)
    : /\.(jpe?g|png|webp|pdf)$/i.test(file.name);
  if (!known) return 'Tipo di file non accettato: usa una foto (JPEG, PNG, WEBP) o un PDF.';
  if (file.size > MAX_BYTES) return 'Il file è troppo grande: il massimo è 10 MB.';
  return null;
}
