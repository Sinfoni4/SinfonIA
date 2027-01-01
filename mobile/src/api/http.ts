/**
 * Chiamate alle API di SinfonIA. Stesso indirizzo del server: il cookie di accesso viaggia da
 * solo verso /auth, il token si passa dalla memoria e non si salva mai.
 */
export type Role = 'ADMIN' | 'OPERATOR' | 'MEMBER';

export type Organization = { orgId: string; name: string; role: Role };

/** Un modulo del settore, con dove è acceso. */
export type SectorModule = {
  id: string;
  label: string;
  description?: string;
  /** Falso mentre lo si costruisce. */
  ready?: boolean;
  dashboard?: boolean;
  miniApp?: boolean;
};

/** GET /auth/me: solo i campi usati qui. */
export type Me = {
  userId: string;
  email: string | null;
  organizations: Organization[];
  /** `permissions`: ciò che la persona può usare (assente: server più vecchio, si offre tutto). */
  current: {
    orgId: string;
    role: Role;
    permissions?: string[];
    /** Fin dove arriva ogni permesso: le proprie cose, quelle assegnate o tutte (A4-1). */
    scopes?: Record<string, 'own' | 'assigned' | 'tenant'>;
    /** Le funzioni comuni spente per l'organizzazione. */
    disabledFeatures?: string[];
    /** I moduli del settore accesi, con dove si usano. */
    sectorFeatures?: SectorModule[];
    /** La voce è accesa sul server e per l'organizzazione. */
    voiceInput?: boolean;
  };
};

export class ApiError extends Error {
  constructor(
    /** 0: nessuna risposta (rete assente, server irraggiungibile, tempo scaduto). */
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  body?: unknown;
  /** Un file da inviare: il tipo lo scrive il browser. */
  form?: FormData;
  /** Quanto aspettare, se non basta il tempo normale. */
  timeoutMs?: number;
  token?: string;
};

type Envelope<T> =
  { success: true; data: T } | { success: false; error: { code: string; message: string } };

/** Oltre questo tempo si rinuncia: una risposta persa non deve bloccare le altre finestre. */
const TIMEOUT_MS = 30_000;
/** I file viaggiano piano su una rete mobile, e il server li legge prima di rispondere. */
const FILE_TIMEOUT_MS = 180_000;

async function call<T>(
  path: string,
  options: RequestOptions,
  timeout: number,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  // Il telefono sa di essere senza rete: la richiesta non parte, e lo si può dire con certezza.
  if (navigator.onLine === false) throw new ApiError(0, 'OFFLINE', 'Senza rete');
  try {
    const response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
      headers: {
        'x-sinfonia-client': 'mobile',
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
    return await read(response);
  } catch {
    throw new ApiError(0, 'NETWORK', 'Servizio non raggiungibile');
  }
}

function open<T>(status: number, text: string): T {
  let envelope: Envelope<T> | null = null;
  try {
    envelope = JSON.parse(text) as Envelope<T>;
  } catch {
    /* non è una risposta delle API */
  }
  if (envelope?.success) return envelope.data;
  throw new ApiError(
    status,
    envelope?.error?.code ?? 'BAD_RESPONSE',
    envelope?.error?.message ?? 'Risposta non valida',
  );
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const timeout = options.timeoutMs ?? (options.form ? FILE_TIMEOUT_MS : TIMEOUT_MS);
  const { status, text } = await call(path, options, timeout, async (response) => ({
    status: response.status,
    text: await response.text(),
  }));
  return status === 204 ? (undefined as T) : open<T>(status, text);
}

/** Un file del server. Resta in memoria: sul telefono si salva solo se la persona lo chiede. */
export async function requestFile(path: string, token?: string): Promise<Blob> {
  const answer = await call(path, { token }, FILE_TIMEOUT_MS, async (response) =>
    response.ok ? response.blob() : { status: response.status, text: await response.text() },
  );
  return 'status' in answer ? open<never>(answer.status, answer.text) : answer;
}

/**
 * Se una funzione comune è accesa per l'organizzazione: ciò che è spento non si mostra. La
 * protezione vera è sul server, che rifiuta lo stesso.
 */
export function featureOn(me: Me, feature: 'ai_chat' | 'documents' | 'deadlines'): boolean {
  return !(me.current.disabledFeatures ?? []).includes(feature);
}

/** Codici che il server spiega già in italiano. */
const EXPLAINED = new Set([
  'DUPLICATE_ATTACHMENT',
  'DUPLICATE_DOCUMENT',
  'INVALID_DOCUMENT_REQUEST',
  'INVALID_EXPECTED_DOCUMENT',
  // I registri dei moduli.
  'NO_CHANGE',
  'PERIOD_CLOSED',
  'REASON_REQUIRED',
  'SECTOR_FEATURE_NOT_READY',
  'SECTOR_RECORD_INVALID',
  'TOO_MANY_ATTACHMENTS',
  'VERSION_CONFLICT',
  'VOIDED',
]);

/** Che cosa dire alla persona. */
export function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Si è verificato un errore: riprova.';
  if (EXPLAINED.has(err.code) || err.code.startsWith('VOICE_INPUT_')) return err.message;
  // Il modulo spento: il server dice quale.
  if (err.code.endsWith('_FEATURE_OFF')) return err.message;
  switch (err.status) {
    case 0:
      if (err.code === 'OFFLINE') return 'Sei senza rete: riprova quando torna la connessione.';
      return 'Servizio non raggiungibile: controlla la connessione e riprova.';
    case 401:
      return 'Sessione terminata: accedi di nuovo.';
    case 403:
      if (err.code === 'FEATURE_DISABLED') {
        return 'Questa funzione è spenta per la tua organizzazione.';
      }
      return 'Non hai il permesso per questa operazione.';
    case 404:
      return 'Non trovato, oppure non puoi vederlo.';
    case 413:
      return 'Il file è troppo grande.';
    case 415:
      return 'Tipo di file non accettato: usa una foto (JPEG, PNG, WEBP) o un PDF.';
    case 429:
      return 'Troppi tentativi: riprova tra qualche minuto.';
  }
  if (err.code === 'EMPTY_ATTACHMENT') return 'Il file è vuoto.';
  return 'Si è verificato un errore: riprova.';
}
