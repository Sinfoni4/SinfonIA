import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { isoToItalian } from '../api/compliance';
import {
  reasonProblem,
  REVIEW_STATE_LABELS,
  registerPath,
  sectorReviewPath,
  type ExportCheck,
  type RegisterClosure,
  type RegisterExportRow,
  type SectorChannel,
  type SectorRecord,
  type SectorRegisterPage,
} from '../api/sector';
import { useSession } from '../session/session';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 4B: the review of the field book. An entry waits for a person with the review permission:
 * approved, or sent back to its author with a reason; a register is closed up to a day once every
 * entry until then is approved.
 */

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** The state of the review of an entry, with what keeps it back or who approved it. */
export function ReviewBadge({ record }: { record: SectorRecord }) {
  const review = record.review;
  if (!review || record.voided) return null;
  const tone =
    review.state === 'APPROVED'
      ? 'text-green-700'
      : review.state === 'INCOMPLETE'
        ? 'text-destructive'
        : 'text-muted-foreground';
  return (
    <span className={`text-sm ${tone}`}>
      <Badge variant="outline" className={`mr-2 px-1.5 ${tone}`}>
        {REVIEW_STATE_LABELS[review.state]}
      </Badge>
      {review.state === 'INCOMPLETE' && review.reasons.join(' · ')}
      {review.state === 'APPROVED' &&
        `da ${review.by ?? '—'}${review.at ? ` il ${dateTime(review.at)}` : ''}${
          review.note ? ` — ${review.note}` : ''
        }`}
      {review.state === 'DRAFT' && review.note && `Rimandata indietro: ${review.note}`}
    </span>
  );
}

/** Approving an entry (with an optional note) or sending it back (with the reason). */
export function ReviewForm({
  channel,
  featureId,
  record,
  mode,
  onDone,
  onCancel,
}: {
  channel: SectorChannel;
  featureId: string;
  record: SectorRecord;
  mode: 'approve' | 'send-back';
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { api } = useSession();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const step = useMutation({
    mutationFn: () =>
      api(sectorReviewPath(channel, featureId, record.id, mode), {
        method: 'POST',
        body: {
          ...(mode === 'approve' ? { note: text.trim() || null } : { reason: text.trim() }),
          ...(record.version ? { expectedVersion: record.version } : {}),
        },
      }),
    onSuccess: onDone,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const noReason = mode === 'send-back' ? reasonProblem(text, 'rinvio') : null;
    setProblem(noReason);
    if (!noReason) step.mutate();
  };
  const approve = mode === 'approve';
  return (
    <form
      className="flex max-w-3xl flex-col gap-3 rounded-lg border p-4"
      onSubmit={submit}
      aria-labelledby="review-form"
    >
      <h2 id="review-form" className="m-0 text-lg font-semibold">
        {approve ? 'Approva' : 'Rimanda indietro'}: {record.title}
      </h2>
      <p className="m-0 text-muted-foreground">
        {approve
          ? 'La voce risulta approvata da te, con data e ora; una rettifica successiva torna in revisione.'
          : 'La voce torna bozza al suo autore, con il motivo; resta nello storico.'}
      </p>
      <Label>
        {approve ? 'Nota (facoltativa)' : 'Motivo del rinvio *'}
        <textarea
          className="min-h-16 w-full rounded-md border bg-transparent px-3 py-2 text-sm"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Label>
      {(problem || step.isError) && (
        <p className="error m-0" role="alert">
          {problem ?? describeError(step.error)}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={step.isPending}>
          {step.isPending ? 'Invio…' : approve ? 'Conferma approvazione' : 'Conferma rinvio'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Chiudi
        </Button>
      </div>
    </form>
  );
}

/**
 * The closures of the register and its recorded exports: close up to a day, reopen (an
 * administrator, with a reason), check that a file is one of the exports.
 */
export function RegisterControls({
  featureId,
  review,
  registerKey,
}: {
  featureId: string;
  review: NonNullable<SectorRegisterPage['review']>;
  registerKey: readonly unknown[];
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const closures = useQuery({
    queryKey: [...registerKey, 'closures'],
    queryFn: () => api<RegisterClosure[]>(registerPath(featureId, 'closures')),
  });
  const exports = useQuery({
    queryKey: [...registerKey, 'exports'],
    queryFn: () => api<RegisterExportRow[]>(registerPath(featureId, 'exports')),
  });
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: registerKey });

  const close = useMutation({
    mutationFn: () =>
      api(registerPath(featureId, 'closures'), {
        method: 'POST',
        body: { until, note: note.trim() || null },
      }),
    onSuccess: async () => {
      setUntil('');
      setNote('');
      await refresh();
    },
  });
  const reopen = useMutation({
    mutationFn: () =>
      api(`${registerPath(featureId, 'closures')}/reopen`, {
        method: 'POST',
        body: { reason: reason.trim() },
      }),
    onSuccess: async () => {
      setReason('');
      await refresh();
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<ExportCheck>(`${registerPath(featureId, 'exports')}/verify`, {
        method: 'POST',
        form,
      });
    },
  });

  const submitClose = (event: FormEvent) => {
    event.preventDefault();
    if (!until) {
      setProblem('Indica il giorno fino a cui chiudere il registro.');
      return;
    }
    setProblem(null);
    close.mutate();
  };
  const submitReopen = (event: FormEvent) => {
    event.preventDefault();
    const noReason = reasonProblem(reason, 'rinvio');
    setProblem(noReason ? noReason.replace('del rinvio', 'della riapertura') : null);
    if (!noReason) reopen.mutate();
  };
  const error =
    problem ??
    (close.isError ? describeError(close.error) : null) ??
    (reopen.isError ? describeError(reopen.error) : null);

  return (
    <section
      aria-labelledby="register-review"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <h2 id="register-review" className="m-0 text-base font-semibold">
        Revisione, chiusure ed export
      </h2>
      <p className="m-0 text-sm text-muted-foreground">
        {review.closedUntil
          ? `Registro chiuso fino al ${isoToItalian(review.closedUntil)}: le voci fino a quel giorno non si cambiano più.`
          : 'Registro aperto: nessun periodo chiuso.'}{' '}
        Gli export sono estratti di SinfonIA, non un registro ufficiale convalidato.
      </p>

      {review.canReview && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submitClose}>
          <Label>
            Chiudi fino al
            <Input
              type="date"
              className="w-auto"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </Label>
          <Label className="w-full sm:w-72">
            Nota
            <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Label>
          <Button type="submit" variant="outline" disabled={close.isPending}>
            {close.isPending ? 'Chiusura…' : 'Chiudi il periodo'}
          </Button>
        </form>
      )}
      {review.canReopen && review.closedUntil && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submitReopen}>
          <Label className="w-full sm:w-96">
            Motivo della riapertura *
            <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Label>
          <Button type="submit" variant="outline" disabled={reopen.isPending}>
            {reopen.isPending ? 'Riapertura…' : 'Riapri l’ultima chiusura'}
          </Button>
        </form>
      )}
      {error && (
        <p className="error m-0" role="alert">
          {error}
        </p>
      )}

      {closures.data && closures.data.length > 0 && (
        <div>
          <h3 className="m-0 mb-1 text-sm font-semibold">Chiusure</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {closures.data.map((c) => (
              <li key={c.id}>
                Fino al {isoToItalian(c.closedUntil)} — {c.closedBy ?? '—'}, {dateTime(c.closedAt)}
                {c.note ? ` (${c.note})` : ''}
                {c.reopenedAt && (
                  <span className="text-muted-foreground">
                    {' '}
                    · riaperta il {dateTime(c.reopenedAt)}: {c.reopenReason}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="m-0 mb-1 text-sm font-semibold">Export registrati</h3>
        {exports.data && exports.data.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {exports.data.map((e) => (
              <li key={e.id}>
                {e.fileName} ({e.rows} voci) — {e.by ?? '—'}, {dateTime(e.createdAt)}
                <br />
                <code className="text-xs break-all text-muted-foreground">SHA-256 {e.sha256}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">Nessun export ancora.</p>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <Label>
          Verifica un file esportato
          <Input
            type="file"
            className="w-auto"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              verify.reset();
            }}
          />
        </Label>
        <Button
          type="button"
          variant="outline"
          disabled={!file || verify.isPending}
          onClick={() => file && verify.mutate(file)}
        >
          {verify.isPending ? 'Verifica…' : 'Verifica'}
        </Button>
      </div>
      {verify.isError && (
        <p className="error m-0" role="alert">
          {describeError(verify.error)}
        </p>
      )}
      {verify.data && (
        <p className="m-0 text-sm" role="status">
          {verify.data.match
            ? `Il file corrisponde all’export «${verify.data.match.fileName}» del ${dateTime(verify.data.match.createdAt)} (${verify.data.match.rows} voci).`
            : 'Il file non corrisponde a nessun export registrato: potrebbe essere stato modificato.'}
        </p>
      )}
    </section>
  );
}
