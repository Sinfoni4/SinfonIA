/**
 * Chiamate alle API di SinfonIA. Stesso indirizzo del server: il cookie di accesso viaggia da
 * solo verso /auth, il token si passa dalla memoria e non si salva mai.
 */
export type Role = 'ADMIN' | 'OPERATOR' | 'MEMBER';

export type Organization = { orgId: string; name: string; role: Role };

/** GET /auth/me: solo i campi usati qui. */
export type Me = {
  userId: string;
  email: string | null;
  organizations: Organization[];
  current: { orgId: string; role: Role };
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

export type RequestOptions = { method?: 'GET' | 'POST'; body?: unknown; token?: string };

type Envelope<T> =
  { success: true; data: T } | { success: false; error: { code: string; message: string } };

/** Oltre questo tempo si rinuncia: una risposta persa non deve bloccare le altre finestre. */
const TIMEOUT_MS = 30_000;

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let status: number;
  let text: string;
  try {
    const response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'x-sinfonia-client': 'mobile',
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    status = response.status;
    text = await response.text();
  } catch {
    throw new ApiError(0, 'NETWORK', 'Servizio non raggiungibile');
  }
  if (status === 204) return undefined as T;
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

/** Che cosa dire alla persona. */
export function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Si è verificato un errore: riprova.';
  if (err.status === 0) return 'Servizio non raggiungibile: controlla la connessione e riprova.';
  if (err.status === 401) return 'Sessione terminata: accedi di nuovo.';
  if (err.status === 403) return 'Non hai il permesso di vedere questi dati.';
  if (err.status === 429) return 'Troppi tentativi: riprova tra qualche minuto.';
  return 'Si è verificato un errore: riprova.';
}
