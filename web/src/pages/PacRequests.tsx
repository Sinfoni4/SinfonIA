import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ApiError } from '../api/client';
import { describePacError, type Checklist, type PacRequest } from '../api/pac';
import { useSession } from '../session/session';

import { useArchive } from './PacControls';

import type { ArchiveDocumentDetail } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5E-2: the requests on a CAP campaign. Whom the company delegated its campaigns to (a CAA)
 * or a person of the company asks something, for an item of the checklist and by a date if wanted;
 * the company answers with a document of the archive (or a new file, which goes to the archive), a
 * note, or both. Only who opened a request closes it.
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
const day = (iso: string) => iso.split('-').reverse().join('/');

/** «a Rossi», «ad Azienda Carso»: the preposition before a name, as written in Italian. */
export function toName(name: string): string {
  return `${/^[aeiouàèéìíòóù]/i.test(name.trim()) ? 'ad' : 'a'} ${name}`;
}

export function requestsKey(apiBase: string, campaignId: string) {
  return ['pac', apiBase, 'requests', campaignId];
}

export function CampaignRequests({
  apiBase,
  campaignId,
  canManage,
  owner,
  documentsPath,
  integrating,
}: {
  apiBase: string;
  campaignId: string;
  /** Who may open requests (and, in the company, answer them). */
  canManage: boolean;
  /** The company, when working through a delegation; null for the company's own. */
  owner: string | null;
  /** Where to choose the documents of an answer from (the company's archive). */
  documentsPath: string | null;
  /** The campaign is «da integrare»: the open requests are what is missing. */
  integrating: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const delegated = owner !== null;
  const key = requestsKey(apiBase, campaignId);
  const requests = useQuery({
    queryKey: key,
    queryFn: () => api<PacRequest[]>(`${apiBase}/campaigns/${campaignId}/requests`),
  });
  const checklist = useQuery({
    queryKey: ['pac', apiBase, 'checklist', campaignId],
    queryFn: () => api<Checklist>(`${apiBase}/campaigns/${campaignId}/checklist`),
    enabled: canManage,
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: ['pac', apiBase, 'campaign', campaignId] });
  };

  const [message, setMessage] = useState('');
  const [itemId, setItemId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const open = useMutation({
    mutationFn: () =>
      api(`${apiBase}/campaigns/${campaignId}/requests`, {
        method: 'POST',
        body: { message: message.trim(), itemId: itemId || null, dueDate: dueDate || null },
      }),
    onSuccess: async () => {
      setMessage('');
      setItemId('');
      setDueDate('');
      await refresh();
    },
  });
  const close = useMutation({
    mutationFn: (input: { id: string; note: string }) =>
      api(`${apiBase}/campaign-requests/${input.id}/close`, {
        method: 'POST',
        body: { note: input.note.trim() || null },
      }),
    onSuccess: refresh,
  });
  const [closing, setClosing] = useState<Record<string, string>>({});

  const rows = requests.data ?? [];
  const waiting = rows.filter((r) => r.state === 'OPEN').length;
  const items = checklist.data?.items ?? [];
  return (
    <section aria-labelledby="pac-requests">
      <h3 id="pac-requests">Richieste</h3>
      <p className="muted">
        {delegated
          ? `Chiedi ${toName(owner)} un documento o un chiarimento sulla campagna, se vuoi per un adempimento e con una data: gli amministratori lo sanno in chat e il giorno prima della data ricevono un promemoria. Quando risponde lo sai in chat; la richiesta la chiudi tu.`
          : 'Quello che il CAA (o chi ha la delega) o una persona dell’azienda chiede sulla campagna. Si risponde con un documento dell’archivio, un file nuovo o una nota; chiude la richiesta chi l’ha aperta.'}
      </p>
      {integrating && waiting > 0 && (
        <p className="notice" role="note">
          La campagna è da integrare:{' '}
          {waiting === 1
            ? 'una richiesta aspetta ancora la risposta.'
            : `${waiting} richieste aspettano ancora la risposta.`}
        </p>
      )}
      {canManage && (
        <form
          className="form"
          aria-label="Nuova richiesta"
          onSubmit={(e) => {
            e.preventDefault();
            open.mutate();
          }}
        >
          <label htmlFor="pac-request-message">Cosa serve</label>
          <textarea
            id="pac-request-message"
            rows={2}
            maxLength={2000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <span className="actions">
            {items.length > 0 && (
              <>
                <label htmlFor="pac-request-item">Adempimento</label>
                <select
                  id="pac-request-item"
                  value={itemId}
                  onChange={(e) => setItemId(e.target.value)}
                >
                  <option value="">Nessuno in particolare</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.ruleCode} · {i.title}
                    </option>
                  ))}
                </select>
              </>
            )}
            <label htmlFor="pac-request-due">Entro (facoltativo)</label>
            <input
              id="pac-request-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
            <button type="submit" disabled={message.trim().length < 3 || open.isPending}>
              {open.isPending ? 'Invio…' : 'Apri la richiesta'}
            </button>
          </span>
        </form>
      )}
      {(open.isError || close.isError || requests.isError) && (
        <p className="error" role="alert">
          {describePacError(open.error ?? close.error ?? requests.error)}
        </p>
      )}
      {requests.isSuccess && rows.length === 0 && (
        <p className="muted">Nessuna richiesta sulla campagna.</p>
      )}
      {rows.length > 0 && (
        <ul className="plain" aria-label="Richieste">
          {rows.map((r) => (
            <li key={r.id} className="card">
              <span className={`badge ${r.state === 'OPEN' ? 'warn' : ''}`}>{r.stateLabel}</span>{' '}
              <strong>{r.message}</strong>
              <p className="muted">
                {r.item ? `${r.item.ruleCode} · ${r.item.title} · ` : ''}
                {r.dueDate ? `entro il ${day(r.dueDate)} · ` : ''}
                aperta il {when(r.createdAt)}
                {r.openedByUs ? ' da voi' : r.openedBy ? ` da ${r.openedBy}` : ''}
                {!r.openedByUs && r.byDelegation ? ' (tramite la delega)' : ''}
                {r.closedAt
                  ? ` · chiusa il ${when(r.closedAt)}${r.closeNote ? `: ${r.closeNote}` : ''}`
                  : ''}
              </p>
              {r.answers.length > 0 && (
                <ul className="plain" aria-label="Risposte">
                  {r.answers.map((a) => (
                    <li key={a.id}>
                      ↳ {when(a.createdAt)}
                      {a.answeredBy ? ` · ${a.answeredBy}` : ''}
                      {a.document
                        ? ` · documento: ${a.document.title ?? 'documento riservato'}`
                        : ''}
                      {a.note ? ` · «${a.note}»` : ''}
                    </li>
                  ))}
                </ul>
              )}
              {!delegated && canManage && r.state !== 'CLOSED' && (
                <AnswerForm requestId={r.id} documentsPath={documentsPath} onDone={refresh} />
              )}
              {r.canClose && (
                <span className="actions">
                  <label htmlFor={`pac-request-close-${r.id}`} className="visually-hidden">
                    Nota di chiusura
                  </label>
                  <input
                    id={`pac-request-close-${r.id}`}
                    placeholder="Nota di chiusura (facoltativa)"
                    maxLength={2000}
                    value={closing[r.id] ?? ''}
                    onChange={(e) => setClosing({ ...closing, [r.id]: e.target.value })}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={close.isPending}
                    onClick={() => close.mutate({ id: r.id, note: closing[r.id] ?? '' })}
                  >
                    Chiudi la richiesta
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The company answers: a document of the archive, a new file (to the archive), a note. */
function AnswerForm({
  requestId,
  documentsPath,
  onDone,
}: {
  requestId: string;
  documentsPath: string | null;
  onDone: () => Promise<void>;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const archive = useArchive(documentsPath, true);
  const [documentId, setDocumentId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [note, setNote] = useState('');
  const answer = useMutation({
    mutationFn: async () => {
      let chosen = documentId || null;
      if (file && documentsPath) {
        const form = new FormData();
        form.append('file', file);
        const doc = await api<ArchiveDocumentDetail>(documentsPath, { method: 'POST', form });
        chosen = doc.id;
      }
      return api(`/pac/campaign-requests/${requestId}/answers`, {
        method: 'POST',
        body: { documentId: chosen, note: note.trim() || null },
      });
    },
    onSuccess: async () => {
      setDocumentId('');
      setFile(null);
      setNote('');
      setInputKey((k) => k + 1);
      await queryClient.invalidateQueries({ queryKey: ['pac-documents', documentsPath] });
      await queryClient.invalidateQueries({ queryKey: ['archive'] });
      await onDone();
    },
  });
  const duplicate =
    answer.error instanceof ApiError && answer.error.code === 'DUPLICATE_DOCUMENT'
      ? `${answer.error.message} Sceglilo dall’archivio.`
      : null;
  const ready = Boolean(documentId || file || note.trim());
  return (
    <form
      className="form"
      aria-label="Rispondi"
      onSubmit={(e) => {
        e.preventDefault();
        answer.mutate();
      }}
    >
      <span className="actions">
        {archive && archive.length > 0 && (
          <>
            <label htmlFor={`pac-answer-doc-${requestId}`}>Documento dell’archivio</label>
            <select
              id={`pac-answer-doc-${requestId}`}
              value={documentId}
              disabled={Boolean(file)}
              onChange={(e) => setDocumentId(e.target.value)}
            >
              <option value="">Nessuno</option>
              {archive.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </>
        )}
        {documentsPath && (
          <>
            <label htmlFor={`pac-answer-file-${requestId}`}>oppure un file nuovo</label>
            <input
              key={inputKey}
              id={`pac-answer-file-${requestId}`}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp,text/plain"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setDocumentId('');
              }}
            />
          </>
        )}
      </span>
      <label htmlFor={`pac-answer-note-${requestId}`}>Nota (facoltativa)</label>
      <textarea
        id={`pac-answer-note-${requestId}`}
        rows={2}
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <span className="actions">
        <button type="submit" disabled={!ready || answer.isPending}>
          {answer.isPending ? 'Invio…' : 'Rispondi'}
        </button>
      </span>
      {answer.isError && (
        <p className="error" role="alert">
          {duplicate ?? describePacError(answer.error)}
        </p>
      )}
    </form>
  );
}
