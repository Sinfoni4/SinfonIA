/**
 * 🎙️ Dictation of a text field, against a simulated API and a simulated microphone: shown only
 * where the server says it is on, the text goes into the field after what is written (never sent
 * on its own), «Annulla» sends nothing, and the plain answers when the microphone or the
 * transcription fails.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../session/session';

import { DictateButton, isDictatable, withDictated } from './DictateButton';

const ORG = 'a0000000-0000-4000-8000-000000000001';
type Answer = { status: number; body: unknown };
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let sent: FormData[] = [];

function api(voiceInput: boolean | undefined, transcription: () => Answer) {
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const path = new URL(input, 'http://localhost').pathname;
      const key = `${init.method ?? 'GET'} ${path}`;
      let answer: Answer = { status: 404, body: { success: false, error: { code: 'NOT_FOUND' } } };
      if (key === 'POST /auth/token') answer = ok({ accessToken: 'tok', expiresIn: 600 });
      if (key === 'GET /auth/me') {
        answer = ok({
          userId: 'u-1',
          email: null,
          organizations: [{ orgId: ORG, name: 'Azienda', role: 'MEMBER', module: 'agri' }],
          platform: false,
          current: {
            orgId: ORG,
            role: 'MEMBER',
            ...(voiceInput === undefined ? {} : { voiceInput }),
          },
        });
      }
      if (key === 'POST /voice/transcriptions') {
        sent.push(init.body as FormData);
        answer = transcription();
      }
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

/** A simulated recorder: what it «records» is handed over when it stops. */
class FakeRecorder {
  static isTypeSupported = (type: string) => type === 'audio/webm;codecs=opus';
  state: 'inactive' | 'recording' = 'inactive';
  readonly mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(_stream: unknown, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? '';
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio di prova'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const stopTrack = vi.fn();

function microphone(allowed: boolean) {
  stopTrack.mockClear();
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(() =>
        allowed
          ? Promise.resolve({ getTracks: () => [{ stop: stopTrack }] })
          : Promise.reject(new DOMException('denied', 'NotAllowedError')),
      ),
    },
  });
}

function Field() {
  const [notes, setNotes] = useState('Potatura');
  return (
    <label>
      Note
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      <DictateButton onText={(heard) => setNotes((n) => withDictated(n, heard, 40))} />
    </label>
  );
}

function renderField() {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', '/app/');
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BrowserRouter basename="/app">
        <SessionProvider>
          <Field />
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('helpers of dictation', () => {
  it('puts the dictated text after what is written, within the length of the field', () => {
    expect(withDictated('', 'irrigato')).toBe('irrigato');
    expect(withDictated('Campo nord ', 'irrigato')).toBe('Campo nord irrigato');
    expect(withDictated('Campo', 'irrigato a goccia', 12)).toBe('Campo irriga');
  });

  it('offers dictation on the notes and the long free texts, not on codes and names', () => {
    expect(isDictatable({ key: 'notes', type: 'text', maxLength: 1000 })).toBe(true);
    expect(isDictatable({ key: 'findings', type: 'text', maxLength: 1000 })).toBe(true);
    expect(isDictatable({ key: 'lot', type: 'text', maxLength: 60 })).toBe(false);
    expect(isDictatable({ key: 'quantity', type: 'number' })).toBe(false);
  });
});

describe('the 🎙️ button', () => {
  it('is not shown where dictation is off', async () => {
    microphone(true);
    api(false, () => ok({ text: 'x' }));
    renderField();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/auth/me', expect.anything()));
    expect(screen.queryByRole('button', { name: 'Detta il testo' })).toBeNull();
  });

  it('records, sends the recording and adds the text to the field, without saving', async () => {
    microphone(true);
    api(true, () => ok({ text: 'finita nel vigneto' }));
    renderField();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Detta il testo' }));
    expect(screen.getByText('0:00 / 2:00')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ferma e trascrivi' }));
    await waitFor(() =>
      expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(
        'Potatura finita nel vigneto',
      ),
    );
    expect(stopTrack).toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    const file = sent[0].get('file') as File;
    expect(file.name).toBe('dettatura.webm');
    expect(file.type).toBe('audio/webm');
  });

  it('leaves the microphone off when the permission arrives after the page was left (M11)', async () => {
    microphone(true);
    let allow: (stream: unknown) => void = () => undefined;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => new Promise((resolve) => (allow = resolve)),
      },
    });
    api(true, () => ok({ text: 'non deve arrivare' }));
    const page = renderField();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Detta il testo' }));
    page.unmount();
    expect(stopTrack).not.toHaveBeenCalled();
    allow({ getTracks: () => [{ stop: stopTrack }] });
    await waitFor(() => expect(stopTrack).toHaveBeenCalledTimes(1));
    expect(sent).toHaveLength(0);
  });

  it('sends nothing after «Annulla»', async () => {
    microphone(true);
    api(true, () => ok({ text: 'non deve arrivare' }));
    renderField();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Detta il testo' }));
    await user.click(screen.getByRole('button', { name: 'Annulla la dettatura' }));
    expect(await screen.findByRole('button', { name: 'Detta il testo' })).toBeTruthy();
    expect(sent).toHaveLength(0);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Potatura');
    expect(stopTrack).toHaveBeenCalled();
  });

  it('says when the microphone is not allowed', async () => {
    microphone(false);
    api(true, () => ok({ text: 'x' }));
    renderField();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Detta il testo' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Il microfono non è disponibile',
    );
    expect(sent).toHaveLength(0);
  });

  it('shows the plain answer of the server when the transcription fails', async () => {
    microphone(true);
    api(true, () => ({
      status: 502,
      body: {
        success: false,
        error: {
          code: 'VOICE_INPUT_FAILED',
          message:
            'Non sono riuscito a trascrivere la registrazione: riprova tra poco o scrivi il testo.',
        },
      },
    }));
    renderField();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Detta il testo' }));
    await user.click(screen.getByRole('button', { name: 'Ferma e trascrivi' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Non sono riuscito a trascrivere la registrazione',
    );
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Potatura');
  });
});
