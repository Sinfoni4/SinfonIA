/** M11-3: la fotocamera dentro SinfonIA (dati di prova). */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PhotoButton } from './PhotoButton';

const onPhoto = vi.fn<(photo: File) => void>();
let stops: ReturnType<typeof vi.fn>[];
let camera: ReturnType<typeof vi.fn>;

function stream() {
  const stop = vi.fn();
  stops.push(stop);
  const track = { stop, addEventListener: vi.fn() };
  return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
}
function give(getUserMedia: unknown) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: getUserMedia ? { getUserMedia } : undefined,
  });
}
function show(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}
const open = async () => {
  render(
    <PhotoButton className="" onPhoto={onPhoto}>
      Scatta una foto
    </PhotoButton>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Scatta una foto' }));
};
const seen = () => {
  const video = screen.getByLabelText('Che cosa inquadra la fotocamera');
  Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 2560 } });
  fireEvent.loadedData(video);
};

beforeEach(() => {
  onPhoto.mockReset();
  stops = [];
  camera = vi.fn(() => Promise.resolve(stream()));
  give(camera);
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:prova', revokeObjectURL: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    done,
  ) {
    done(new Blob([`${this.width}x${this.height}`], { type: 'image/jpeg' }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  give(undefined);
});

describe('Scatta una foto', () => {
  it('scatta, fa rivedere e consegna la foto; poi la fotocamera è spenta', async () => {
    await open();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Scatta' }).disabled).toBe(true);
    await waitFor(() => expect(camera).toHaveBeenCalledTimes(1));
    seen();
    await userEvent.click(screen.getByRole('button', { name: 'Scatta' }));
    await screen.findByRole('img', { name: 'La foto scattata' });
    expect(onPhoto).not.toHaveBeenCalled();
    expect(stops[0]).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Usa la foto' }));
    const photo = onPhoto.mock.calls[0][0];
    expect(photo.name).toMatch(/^foto-[\d-]+\.jpg$/);
    expect([photo.type, await photo.text()]).toEqual(['image/jpeg', '1920x2560']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('senza permesso lo dice, e resta la fotocamera del telefono', async () => {
    camera.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    await open();
    expect((await screen.findByRole('alert')).textContent).toMatch(/non ha il permesso/);
    expect(screen.queryByRole('button', { name: 'Scatta' })).toBeNull();
    const photo = new File(['prova'], 'scatto.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Usa la fotocamera del telefono'), {
      target: { files: [photo] },
    });
    expect(onPhoto).toHaveBeenCalledWith(photo);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('non resta accesa se il permesso arriva dopo la chiusura', async () => {
    let allow: (media: MediaStream) => void = () => undefined;
    camera.mockReturnValue(new Promise<MediaStream>((resolve) => (allow = resolve)));
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    allow(stream());
    await waitFor(() => expect(stops[0]).toHaveBeenCalled());
    expect(onPhoto).not.toHaveBeenCalled();
  });

  it('si spegne con l’app in secondo piano e si riaccende tornando', async () => {
    await open();
    await waitFor(() => expect(camera).toHaveBeenCalledTimes(1));
    await act(() => Promise.resolve());
    show('hidden');
    expect(stops[0]).toHaveBeenCalled();
    show('visible');
    await waitFor(() => expect(camera).toHaveBeenCalledTimes(2));
  });

  it('dove il browser non la dà apre quella del telefono', () => {
    give(undefined);
    render(
      <PhotoButton className="" onPhoto={onPhoto}>
        Scatta una foto
      </PhotoButton>,
    );
    expect(screen.getByLabelText('Scatta una foto').getAttribute('capture')).toBe('environment');
  });
});
