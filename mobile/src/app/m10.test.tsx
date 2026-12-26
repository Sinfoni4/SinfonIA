/** M10: Assistente e Parla, con un server e un microfono simulati (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

type Answer = { status?: number; data?: unknown; code?: string; message?: string };

const YES_NO = [
  { label: 'Sì', answer: 'sì' },
  { label: 'No', answer: 'no' },
];
let sent: string[];
let recordings: File[];
let voiceInput: boolean;
let chat: (text: string) => Answer | Promise<Answer>;
let transcription: () => Answer | Promise<Answer>;

const respond = (answer: Answer) => {
  if (answer.status === 0) throw new TypeError('Failed to fetch');
  const status = answer.status ?? 200;
  return new Response(
    JSON.stringify(
      status < 400
        ? { success: true, data: answer.data }
        : { success: false, error: { code: answer.code ?? 'X', message: answer.message ?? 'x' } },
    ),
    { status },
  );
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  sent = [];
  recordings = [];
  voiceInput = true;
  chat = (text) => ({ data: { replies: [{ text: `Risposta a ${text}`, buttons: [] }] } });
  transcription = () => ({ data: { text: 'Crea pratica Prova.' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (address: string, init: RequestInit = {}) => {
      switch (address) {
        case '/auth/token':
          return respond({ data: { accessToken: 'h.e.s', expiresIn: 600 } });
        case '/auth/me':
          return respond({
            data: {
              userId: 'u-1',
              email: null,
              organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role: 'MEMBER' }],
              current: { orgId: 'org-a', role: 'MEMBER', voiceInput },
            },
          });
        case '/miniapp/chat': {
          const { text } = JSON.parse(init.body as string) as { text: string };
          sent.push(text);
          return respond(await chat(text));
        }
        case '/voice/transcriptions':
          recordings.push((init.body as FormData).get('file') as File);
          return respond(await transcription());
        default:
          return respond({ status: 404 });
      }
    }),
  );
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

function open(path: string) {
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), ...view };
}
const thread = () => screen.getByRole('log', { name: 'Conversazione' });
const message = () => screen.getByRole('textbox', { name: 'Messaggio per l’assistente' });

/** Un microfono finto: `tracks` dice se è rimasto acceso. */
function fakeMicrophone(options: { getUserMedia?: () => Promise<MediaStream> } = {}) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const machines: FakeRecorder[] = [];
  class FakeRecorder {
    static isTypeSupported = (type: string) => type === 'audio/mp4';
    state = 'inactive';
    mimeType: string;
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    constructor(_stream: MediaStream, init?: { mimeType?: string }) {
      this.mimeType = init?.mimeType ?? '';
      machines.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['voce di prova']) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: options.getUserMedia ?? (() => Promise.resolve(stream)) },
  });
  return { track, stream, machines };
}

describe('Assistente (M10)', () => {
  it('manda la domanda e risponde con i pulsanti dell’ultima risposta', async () => {
    chat = (text) =>
      text === 'sì'
        ? { data: { replies: [{ text: '✅ Pratica creata', buttons: [] }] } }
        : { data: { replies: [{ text: 'Creo la pratica «X»?', buttons: YES_NO }] } };
    const { user } = open('/assistente');
    await user.type(await screen.findByRole('textbox'), 'crea pratica X{Enter}');
    expect(await within(thread()).findByText('Creo la pratica «X»?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Le mie pratiche' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sì' }));
    expect(await within(thread()).findByText('✅ Pratica creata')).toBeInTheDocument();
    expect(sent).toEqual(['crea pratica X', 'sì']);
    expect(screen.queryByRole('button', { name: 'Sì' })).not.toBeInTheDocument();
  });

  it('le domande rapide mandano le parole che il server riconosce', async () => {
    const { user } = open('/assistente');
    await user.click(await screen.findByRole('button', { name: 'Le mie scadenze' }));
    expect(await within(thread()).findByText('Risposta a scadenze')).toBeInTheDocument();
    expect(within(thread()).getByText('Le mie scadenze')).toBeInTheDocument();
  });

  it('manda un messaggio alla volta', async () => {
    let answer: (value: Answer) => void = () => undefined;
    chat = () => new Promise((resolve) => (answer = resolve));
    const { user } = open('/assistente');
    await user.type(await screen.findByRole('textbox'), 'prima{Enter}');
    await user.type(message(), 'seconda{Enter}');
    expect(sent).toEqual(['prima']);
    expect(message()).toHaveValue('seconda');
    act(() => answer({ data: { replies: [{ text: 'ok', buttons: [] }] } }));
    await within(thread()).findByText('ok');
    await user.click(screen.getByRole('button', { name: 'Invia' }));
    await waitFor(() => expect(sent).toEqual(['prima', 'seconda']));
  });

  it('senza risposta non dice né sì né no, e non rimanda da solo', async () => {
    chat = () => ({ status: 0 });
    const { user } = open('/assistente');
    await user.type(await screen.findByRole('textbox'), 'crea pratica X{Enter}');
    expect(await within(thread()).findByText(/potrebbe essere stato ricevuto/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('la conversazione resta passando da una sezione all’altra, mai sul telefono', async () => {
    const { user } = open('/assistente');
    await user.type(await screen.findByRole('textbox'), 'ciao{Enter}');
    await within(thread()).findByText('Risposta a ciao');
    await user.click(screen.getByRole('link', { name: 'Parla' }));
    await user.click(screen.getByRole('link', { name: 'Assistente' }));
    expect(within(thread()).getByText('Risposta a ciao')).toBeInTheDocument();
    expect(Object.keys(localStorage)).toEqual([LAST_ORG]);
    expect(sessionStorage).toHaveLength(0);
  });
});

describe('Parla (M10)', () => {
  const start = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(await screen.findByRole('button', { name: 'Inizia a parlare' }));

  it('registra, fa controllare il testo e lo manda all’assistente', async () => {
    const { track } = fakeMicrophone();
    const { user } = open('/parla');
    await start(user);
    await user.click(await screen.findByRole('button', { name: 'Ho finito' }));
    const text = await screen.findByRole('textbox');
    expect(text).toHaveValue('Crea pratica Prova.');
    expect(track.stop).toHaveBeenCalled();
    expect(recordings[0].name).toBe('voce.m4a');
    expect(recordings[0].type).toBe('audio/mp4');
    // Niente parte finché la persona non lo manda.
    expect(sent).toEqual([]);
    await user.clear(text);
    await user.type(text, 'Crea pratica Corretta.');
    await user.click(screen.getByRole('button', { name: 'Manda all’assistente' }));
    expect(
      await within(thread()).findByText('Risposta a Crea pratica Corretta'),
    ).toBeInTheDocument();
    expect(sent).toEqual(['Crea pratica Corretta']);
  });

  it('annullando non manda nulla e spegne il microfono', async () => {
    const { track } = fakeMicrophone();
    const { user } = open('/parla');
    await start(user);
    await user.click(await screen.findByRole('button', { name: 'Annulla' }));
    expect(track.stop).toHaveBeenCalled();
    expect(recordings).toEqual([]);
    expect(screen.getByRole('button', { name: 'Inizia a parlare' })).toBeEnabled();
  });

  it('se si lascia la pagina prima del permesso, il microfono non resta acceso', async () => {
    let allow: (stream: MediaStream) => void = () => undefined;
    const mic = fakeMicrophone({ getUserMedia: () => new Promise((resolve) => (allow = resolve)) });
    const { user } = open('/parla');
    await start(user);
    await user.click(screen.getByRole('link', { name: 'Assistente' }));
    await act(async () => {
      allow(mic.stream);
      await Promise.resolve();
    });
    expect(mic.track.stop).toHaveBeenCalled();
    expect(mic.machines).toEqual([]);
  });

  it('mettendo l’app in secondo piano smette di ascoltare e trascrive', async () => {
    const { track } = fakeMicrophone();
    const { user } = open('/parla');
    await start(user);
    await screen.findByRole('button', { name: 'Ho finito' });
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    hidden.mockRestore();
    expect(track.stop).toHaveBeenCalled();
    expect(await screen.findByRole('textbox')).toHaveValue('Crea pratica Prova.');
  });

  it('dice perché il microfono o la trascrizione non funzionano, e propone di scrivere', async () => {
    fakeMicrophone({ getUserMedia: () => Promise.reject(new DOMException('', 'NotAllowedError')) });
    const { user } = open('/parla');
    await start(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Il microfono non è disponibile');
    expect(screen.getByRole('link', { name: 'Scrivi all’assistente' })).toBeInTheDocument();

    fakeMicrophone();
    transcription = () => ({
      status: 422,
      code: 'VOICE_INPUT_EMPTY',
      message: 'Nella registrazione non ho sentito parole: riprova.',
    });
    await start(user);
    await user.click(await screen.findByRole('button', { name: 'Ho finito' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('non ho sentito parole');
  });

  it('con la voce spenta lo dice, senza microfono', async () => {
    voiceInput = false;
    fakeMicrophone();
    const { user } = open('/parla');
    expect(await screen.findByText(/La voce non è attiva/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inizia a parlare' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Scrivi all’assistente' }));
    expect(message()).toBeInTheDocument();
  });
});
