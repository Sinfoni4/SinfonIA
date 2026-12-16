import { useEffect, useState, type FormEvent } from 'react';

import { ApiError, describeError, request } from '../api/client';
import { isoToItalian } from '../api/compliance';
import { tokenFromHash } from '../api/members';
import { LINK_TOKEN_KEY, type UploadLinkPublic } from '../api/uploadLinks';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';

/** The token of the link: from the address (then removed from it), or kept for a reload. */
function readToken(): string {
  const fromHash = tokenFromHash(window.location.hash);
  try {
    if (fromHash) sessionStorage.setItem(LINK_TOKEN_KEY, fromHash);
    return fromHash || sessionStorage.getItem(LINK_TOKEN_KEY) || '';
  } catch {
    return fromHash;
  }
}

type Sent = { name: string; ok: boolean; message: string };

/**
 * Fase b: the page of an upload link, for a person with no account. It shows only the
 * organization and the message of who made the link; the files go to its archive, to be sorted.
 */
export function UploadLinkPage() {
  const [token] = useState(readToken);
  const [info, setInfo] = useState<UploadLinkPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [sent, setSent] = useState<Sent[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The token never stays in the address bar or in the history.
    if (window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
    if (!token) {
      setError('Il link è incompleto: aprilo di nuovo dal messaggio che hai ricevuto.');
      return;
    }
    request<UploadLinkPublic>('/upload-links/open', { method: 'POST', body: { token } })
      .then(setInfo)
      .catch((err: unknown) => setError(describeError(err)));
  }, [token]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!info || files.length === 0) return;
    setBusy(true);
    const results: Sent[] = [];
    let remaining = info.remaining;
    // Revoked or expired meanwhile: no more sending, only the message of the server.
    let closed: string | null = null;
    for (const file of files) {
      if (closed) break;
      if (remaining <= 0) {
        results.push({
          name: file.name,
          ok: false,
          message: 'File massimi raggiunti per questo link.',
        });
        continue;
      }
      const form = new FormData();
      form.append('file', file, file.name);
      try {
        const result = await request<{ remaining: number }>('/upload-links/upload', {
          method: 'POST',
          form,
          headers: { 'x-upload-token': token },
        });
        remaining = result.remaining;
        results.push({ name: file.name, ok: true, message: 'Ricevuto' });
      } catch (err: unknown) {
        if (err instanceof ApiError && err.code === 'UPLOAD_LINK_UNAVAILABLE') {
          closed = describeError(err);
          results.push({ name: file.name, ok: false, message: 'Non inviato' });
        } else {
          results.push({ name: file.name, ok: false, message: describeError(err) });
        }
      }
    }
    setSent((s) => [...results, ...s]);
    if (closed) {
      setInfo(null);
      setError(closed);
      try {
        sessionStorage.removeItem(LINK_TOKEN_KEY);
      } catch {
        /* not available */
      }
    } else {
      setInfo({ ...info, remaining });
    }
    setFiles([]);
    setBusy(false);
  };

  return (
    <main className="auth">
      <section className="card flex max-w-xl flex-col gap-3" aria-labelledby="upload-link-title">
        <h1 id="upload-link-title" className="m-0 text-xl font-semibold">
          Invia documenti
        </h1>
        {error && (
          <p className="error m-0" role="alert">
            {error}
          </p>
        )}
        {!info && !error && <p className="muted m-0">Caricamento…</p>}
        {info && (
          <>
            <p className="m-0">
              Per <strong>{info.organization}</strong>
              {info.label ? ` · ${info.label}` : ''}
            </p>
            {info.message && <p className="notice m-0">{info.message}</p>}
            <p className="muted m-0">
              Puoi inviare ancora {info.remaining} file, fino al{' '}
              {isoToItalian(info.expiresAt.slice(0, 10))}. PDF, foto (JPEG, PNG, WEBP) o testo. Chi
              ti ha mandato il link vede solo i file che invii qui.
            </p>
            {info.remaining > 0 ? (
              <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)}>
                <Label htmlFor="upload-link-files">File</Label>
                <input
                  id="upload-link-files"
                  type="file"
                  multiple
                  accept="application/pdf,image/jpeg,image/png,image/webp,text/plain"
                  onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
                />
                <Button type="submit" disabled={busy || files.length === 0}>
                  {busy ? 'Invio in corso…' : `Invia ${files.length || ''} file`.replace('  ', ' ')}
                </Button>
              </form>
            ) : (
              <p className="m-0">Questo link ha ricevuto tutti i file previsti.</p>
            )}
          </>
        )}
        {sent.length > 0 && (
          <ul className="m-0 flex flex-col gap-1 p-0" aria-label="File inviati">
            {sent.map((s, i) => (
              <li key={`${s.name}-${i}`} className={s.ok ? '' : 'error'}>
                {s.ok ? '✓' : '✗'} {s.name}: {s.message}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
