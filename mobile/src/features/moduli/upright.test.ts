/** M11-3: la foto che il server non prenderebbe si alleggerisce sul telefono (dati di prova). */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readyFile } from './upright';

const file = (name: string, type: string, size = 5) =>
  Object.defineProperty(new File(['prova'], name, { type }), 'size', { value: size });
const HEAVY = 14 * 1024 * 1024;

function browserOpens(opens: boolean) {
  const decode = vi.fn(() =>
    opens
      ? Promise.resolve({ width: 8000, height: 6000, close: vi.fn() })
      : Promise.reject(new Error('formato sconosciuto')),
  );
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    done,
  ) {
    done(new Blob([`${this.width}x${this.height}`], { type: 'image/jpeg' }));
  });
  return decode;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('readyFile', () => {
  it.each([
    ['troppo pesante', file('scatto.jpg', 'image/jpeg', HEAVY)],
    ['HEIC', file('scatto.heic', 'image/heic')],
    ['HEIC senza tipo', file('scatto.HEIC', '')],
  ])('alleggerisce una foto: %s', async (_name, photo) => {
    browserOpens(true);
    const ready = await readyFile(photo);
    expect([ready.name, ready.type, await ready.text()]).toEqual([
      'scatto.jpg',
      'image/jpeg',
      '2400x1800',
    ]);
  });

  it('non tocca le foto già accettate, i PDF e i file vuoti', async () => {
    const decode = browserOpens(true);
    for (const same of [
      file('scatto.jpg', 'image/jpeg'),
      file('visura.pdf', 'application/pdf', HEAVY),
      file('vuota.jpg', 'image/jpeg', 0),
    ]) {
      expect(await readyFile(same)).toBe(same);
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it('lascia com’è la foto che il browser non sa aprire', async () => {
    browserOpens(false);
    const photo = file('scatto.heic', 'image/heic');
    expect(await readyFile(photo)).toBe(photo);
  });
});
