import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import {
  canAddPhotos,
  dateTimeText,
  describeFoodSafetyError,
  FOOD_EXPORT_KIND_LABELS,
  limitText,
  readingText,
  takenText,
  type FoodEstablishment,
  type FoodExport,
  type FoodFileCheck,
  type FoodNcState,
  type FoodNonConformity,
  type FoodPoint,
  type FoodProductDecision,
  type FoodReading,
  type FoodReadingPhoto,
  type FoodReadingResult,
  type FoodSafetyOverview,
} from '../api/foodSafety';
import { saveBlob } from '../api/sector';
import { DictateButton, withDictated } from '../components/DictateButton';
import { SignButton } from '../components/SignButton';
import { useSession } from '../session/session';

import { useFoodScope } from './food-safety-scope';
import { BlockLotPrompt, LotPicker } from './FoodLotsTab';

import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7C-2 (AGR-07): the readings of the control points, the non-conformities and the registers
 * that leave SinfonIA. Who manages HACCP records every reading and handles the non-conformities;
 * the person a point is given to records its readings. A value out of the limits of the plan (or
 * a check «non conforme») opens a non-conformity «da valutare» by itself.
 */

const orNull = (v: string) => v.trim() || null;
const romeToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const shift = (day: string, days: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const pointName = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeFoodSafetyError(error)}
    </p>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  const { base } = useFoodScope();
  return () => qc.invalidateQueries({ queryKey: ['food-safety', base] });
}

const DUE_WORDS: Record<FoodPoint['frequency'], string> = {
  SHIFT: 'da fare oggi',
  DAILY: 'da fare oggi',
  WEEKLY: 'da fare questa settimana',
  MONTHLY: 'da fare questo mese',
  BATCH: '',
};

// --- readings --------------------------------------------------------------------------------------

/** A reading of one point: the value (with limits) or conforme / non conforme. */
export function ReadingForm({
  point,
  establishmentId,
  onDone,
}: {
  point: FoodPoint;
  establishmentId: string;
  onDone: (result: FoodReadingResult) => void;
}) {
  const { base } = useFoodScope();
  const { api } = useSession();
  const hasLimits = point.minValue !== null || point.maxValue !== null;
  const [value, setValue] = useState('');
  const [conform, setConform] = useState<'' | 'yes' | 'no'>('');
  const [at, setAt] = useState('');
  const [notes, setNotes] = useState('');
  const [lotId, setLotId] = useState('');
  const batch = point.frequency === 'BATCH';
  const save = useMutation({
    mutationFn: () =>
      api<FoodReadingResult>(`${base}/readings`, {
        method: 'POST',
        body: {
          pointId: point.id,
          measuredAt: at ? new Date(at).toISOString() : null,
          ...(hasLimits ? { value: value.trim() } : { conform: conform === 'yes' }),
          notes: orNull(notes),
          ...(batch ? { lotId } : {}),
        },
      }),
    onSuccess: (result) => {
      setLotId('');
      setValue('');
      setConform('');
      setAt('');
      setNotes('');
      onDone(result);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const id = `reading-${point.id}`;
  return (
    <form onSubmit={submit} aria-label={`Rilevazione di ${pointName(point)}`}>
      <div className="actions">
        {batch && (
          <LotPicker
            base={base}
            establishmentId={establishmentId}
            value={lotId}
            onChange={setLotId}
            id={`${id}-lot`}
          />
        )}
        {hasLimits ? (
          <div className="sign-row">
            <label htmlFor={`${id}-value`}>
              Valore{point.unit ? ` (${point.unit})` : ''}
              <input
                id={`${id}-value`}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                inputMode="decimal"
                required
                maxLength={12}
              />
            </label>
            {point.kind === 'TEMPERATURE' && <SignButton value={value} onChange={setValue} />}
          </div>
        ) : (
          <label htmlFor={`${id}-conform`}>
            Esito
            <select
              id={`${id}-conform`}
              value={conform}
              onChange={(e) => setConform(e.target.value as '' | 'yes' | 'no')}
              required
            >
              <option value="">—</option>
              <option value="yes">Conforme</option>
              <option value="no">Non conforme</option>
            </select>
          </label>
        )}
        <label htmlFor={`${id}-at`}>
          Data e ora (vuoto = adesso)
          <input
            id={`${id}-at`}
            type="datetime-local"
            value={at}
            onChange={(e) => setAt(e.target.value)}
          />
        </label>
        <label htmlFor={`${id}-notes`}>
          Note
          <input
            id={`${id}-notes`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={2000}
          />
          <DictateButton onText={(heard) => setNotes((n) => withDictated(n, heard, 2000))} />
        </label>
        <button type="submit" disabled={save.isPending}>
          Registra
        </button>
      </div>
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}

function resultText(point: FoodPoint, r: FoodReadingResult): string {
  const late = r.late ? ' (registrata in ritardo)' : '';
  const name = `${pointName(point)}${r.lot ? `, lotto ${r.lot.code}` : ''}`;
  return r.nonConformity
    ? `${name}: ${r.conform ? 'conforme' : 'fuori limite'}${late}. Aperta la non conformità ${r.nonConformity.number}/${r.nonConformity.year}, da valutare.`
    : `${name}: rilevazione registrata, conforme${late}.`;
}

/** The photos of a reading: title (or «documento riservato»), shooting date, note. */
function ReadingPhotos({ photos }: { photos: FoodReadingPhoto[] }) {
  if (photos.length === 0) return null;
  return (
    <details>
      <summary>📷 {photos.length} foto</summary>
      <ul>
        {photos.map((p) => (
          <li key={p.id}>
            {p.document.title ?? 'documento riservato'}
            {p.takenAt && ` · ${takenText(p.takenAt)}`}
            {p.notes && ` · ${p.notes}`}
            <small> · aggiunta il {dateTimeText(p.createdAt)}</small>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Photos or PDFs of the archive, attached to a reading: only added, never removed. */
function AddPhotos({
  reading,
  archive,
  onClose,
}: {
  reading: FoodReading;
  archive: ArchiveDocument[];
  onClose: () => void;
}) {
  const { base } = useFoodScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [documentId, setDocumentId] = useState('');
  const [notes, setNotes] = useState('');
  const present = new Set(reading.photos.map((p) => p.document.id));
  const files = archive.filter(
    (d) =>
      !present.has(d.id) &&
      d.file &&
      (d.file.mimeType.startsWith('image/') || d.file.mimeType === 'application/pdf'),
  );
  const add = useMutation({
    mutationFn: () =>
      api(`${base}/readings/${reading.id}/photos`, {
        method: 'POST',
        body: { documentIds: [documentId], notes: orNull(notes) },
      }),
    onSuccess: async () => {
      onClose();
      await refresh();
    },
  });
  return (
    <div className="actions confirm">
      {files.length === 0 ? (
        <p className="muted">Nell’archivio non ci sono foto o PDF da allegare.</p>
      ) : (
        <>
          <label>
            Foto o PDF (dall’archivio)
            <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
              <option value="">— scegli —</option>
              {files.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Nota (facoltativa)
            <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          </label>
          <button
            type="button"
            disabled={!documentId || add.isPending}
            onClick={() => add.mutate()}
          >
            Allega
          </button>
        </>
      )}
      <button type="button" className="secondary" onClick={onClose}>
        Lascia
      </button>
      {add.isError && <Problem error={add.error} />}
    </div>
  );
}

export function ReadingsTab({
  est,
  data,
  archive = null,
}: {
  est: FoodEstablishment;
  data: FoodSafetyOverview;
  /** The archive, for the photos; null when the person cannot pick from it here. */
  archive?: ArchiveDocument[] | null;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [from, setFrom] = useState(shift(romeToday(), -29));
  const [to, setTo] = useState(romeToday());
  const [message, setMessage] = useState<{ text: string; warn: boolean } | null>(null);
  const [toBlock, setToBlock] = useState<{ id: string; code: string } | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [attaching, setAttaching] = useState<string | null>(null);
  const recordable = est.points
    .filter((p) => !p.archivedAt && p.canRecord)
    .sort((a, b) => Number(b.due) - Number(a.due) || a.name.localeCompare(b.name, 'it'));
  const readings = useQuery({
    queryKey: ['food-safety', base, 'readings', est.id, from, to],
    queryFn: () =>
      api<FoodReading[]>(
        `${base}/readings?${new URLSearchParams({ establishmentId: est.id, from, to })}`,
      ),
    retry: false,
  });
  const voidOne = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/readings/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      setVoiding(null);
      setReason('');
      await refresh();
    },
  });
  const done = (point: FoodPoint) => (r: FoodReadingResult) => {
    setMessage({ text: resultText(point, r), warn: !r.conform });
    setToBlock(r.proposeBlock && r.lot && canManage ? r.lot : null);
    void refresh();
  };

  return (
    <section>
      <h2>Rilevazioni – {est.name}</h2>
      <p className="muted">
        Il confronto è con i limiti scritti dal responsabile nel piano, nella versione del punto
        valida al momento della misura. Si registra fino a 7 giorni indietro: dopo il giorno della
        misura resta segnata «in ritardo». Un errore si annulla con il motivo e si registra di
        nuovo. Le foto si aggiungono entro 7 giorni dalla misura, al massimo 5, e non si tolgono.
        {!data.access.seesAll && ' Vedi le rilevazioni dei punti affidati a te.'}
      </p>
      {!est.currentPlan && (
        <p className="notice" role="note">
          Nessun piano approvato registrato per questo stabilimento: le rilevazioni si registrano,
          ma gli avvisi delle rilevazioni mancanti partono solo con un piano approvato.
        </p>
      )}
      {message && (
        <p className={message.warn ? 'error' : undefined} role="status">
          {message.text}
        </p>
      )}
      {toBlock && <BlockLotPrompt lot={toBlock} onDone={() => setToBlock(null)} />}

      <h3>Da registrare</h3>
      {recordable.length === 0 && (
        <p className="muted">
          {canManage
            ? 'Nessun punto di controllo attivo.'
            : 'Nessun punto di controllo è affidato a te.'}
        </p>
      )}
      {recordable.map((p) => (
        <article key={p.id} className="card">
          <h4>
            {pointName(p)}
            {p.ccp && ' · CCP'}
          </h4>
          <p className="muted">
            {data.catalog.kinds[p.kind]} · {data.catalog.frequencies[p.frequency]}
            {limitText(p) ? ` · limiti ${limitText(p)}` : ''}
            {p.due && DUE_WORDS[p.frequency] ? ` · ${DUE_WORDS[p.frequency]}` : ''}
            {p.lastReading
              ? ` · ultima ${dateTimeText(p.lastReading.measuredAt)} (${
                  p.lastReading.conform ? 'conforme' : 'non conforme'
                })`
              : ' · nessuna rilevazione recente'}
          </p>
          <ReadingForm point={p} establishmentId={est.id} onDone={done(p)} />
        </article>
      ))}

      <h3>Registro</h3>
      <div className="actions">
        <label>
          Dal
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Al
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {readings.isError && <Problem error={readings.error} />}
      {readings.data && readings.data.length === 0 && (
        <p className="muted">Nessuna rilevazione nel periodo.</p>
      )}
      {readings.data && readings.data.length > 0 && (
        <table className="list">
          <caption className="visually-hidden">Rilevazioni</caption>
          <thead>
            <tr>
              <th>Data e ora</th>
              <th>Punto</th>
              <th>Valore</th>
              <th>Limiti</th>
              <th>Esito</th>
              <th>Registrata da</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {readings.data.map((r) => (
              <tr key={r.id} className={r.voided ? 'muted' : undefined}>
                <td>
                  {dateTimeText(r.measuredAt)}
                  {r.late && (
                    <>
                      <br />
                      <small>registrata in ritardo, il {dateTimeText(r.createdAt)}</small>
                    </>
                  )}
                </td>
                <td>
                  {pointName(r.point)}
                  {r.lot && (
                    <>
                      <br />
                      <small>lotto {r.lot.code}</small>
                    </>
                  )}
                  {r.notes && (
                    <>
                      <br />
                      <small>{r.notes}</small>
                    </>
                  )}
                  <ReadingPhotos photos={r.photos} />
                </td>
                <td>{readingText(r)}</td>
                <td>{limitText(r) ?? '—'}</td>
                <td>
                  {r.voided ? (
                    <>
                      Annullata il {dateTimeText(r.voided.at)}
                      {r.voided.reason && `: ${r.voided.reason}`}
                    </>
                  ) : r.conform ? (
                    'Conforme'
                  ) : (
                    <strong>Non conforme</strong>
                  )}
                  {r.nonConformity && (
                    <>
                      <br />
                      <small>
                        NC {r.nonConformity.number}/{r.nonConformity.year} ·{' '}
                        {data.catalog.ncStates[r.nonConformity.state]}
                      </small>
                    </>
                  )}
                </td>
                <td>{r.viaDelegation ? 'tramite delega' : (r.by ?? '—')}</td>
                <td>
                  {archive &&
                    attaching !== r.id &&
                    voiding !== r.id &&
                    canAddPhotos(r, canManage) && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setAttaching(r.id)}
                      >
                        Aggiungi foto
                      </button>
                    )}{' '}
                  {attaching === r.id && archive && (
                    <AddPhotos reading={r} archive={archive} onClose={() => setAttaching(null)} />
                  )}
                  {!r.voided && voiding !== r.id && attaching !== r.id && (canManage || r.mine) && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setVoiding(r.id);
                        setReason('');
                      }}
                    >
                      Annulla
                    </button>
                  )}
                  {voiding === r.id && (
                    <div className="actions confirm">
                      <label>
                        Motivo
                        <input
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          maxLength={2000}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={reason.trim().length < 2 || voidOne.isPending}
                        onClick={() => voidOne.mutate(r.id)}
                      >
                        Conferma l’annullamento
                      </button>
                      <button type="button" className="secondary" onClick={() => setVoiding(null)}>
                        Lascia
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {voidOne.isError && <Problem error={voidOne.error} />}
    </section>
  );
}

// --- non-conformities ------------------------------------------------------------------------------

type CloseForm = {
  actionTaken: string;
  productDecision: '' | FoodProductDecision;
  productNotes: string;
};
const emptyClose: CloseForm = { actionTaken: '', productDecision: '', productNotes: '' };

export function NonConformitiesTab({
  est,
  data,
}: {
  est: FoodEstablishment;
  data: FoodSafetyOverview;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [state, setState] = useState<'' | FoodNcState>('');
  const [opening, setOpening] = useState(false);
  const [pointId, setPointId] = useState('');
  const [ncLotId, setNcLotId] = useState('');
  const [description, setDescription] = useState('');
  const [acting, setActing] = useState<{ id: string; mode: 'progress' | 'close' } | null>(null);
  const [note, setNote] = useState('');
  const [close, setClose] = useState<CloseForm>(emptyClose);
  const list = useQuery({
    queryKey: ['food-safety', base, 'nc', est.id, state],
    queryFn: () =>
      api<FoodNonConformity[]>(
        `${base}/non-conformities?${new URLSearchParams({
          establishmentId: est.id,
          ...(state ? { state } : {}),
        })}`,
      ),
    retry: false,
  });
  const after = async () => {
    setActing(null);
    setNote('');
    setClose(emptyClose);
    await refresh();
  };
  const open = useMutation({
    mutationFn: () =>
      api(`${base}/non-conformities`, {
        method: 'POST',
        body: {
          establishmentId: est.id,
          pointId: pointId || null,
          lotId: ncLotId || null,
          description,
        },
      }),
    onSuccess: async () => {
      setOpening(false);
      setPointId('');
      setNcLotId('');
      setDescription('');
      await refresh();
    },
  });
  const progress = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/non-conformities/${id}/progress`, { method: 'POST', body: { note } }),
    onSuccess: after,
  });
  const closeOne = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/non-conformities/${id}/close`, {
        method: 'POST',
        body: {
          actionTaken: close.actionTaken,
          productDecision: close.productDecision,
          productNotes: orNull(close.productNotes),
        },
      }),
    onSuccess: after,
  });
  const decisions = Object.entries(data.catalog.productDecisions) as Array<
    [FoodProductDecision, string]
  >;

  return (
    <section>
      <h2>Non conformità – {est.name}</h2>
      <p className="muted">
        Una rilevazione fuori limite o «non conforme» apre da sola una non conformità da valutare.
        Si chiude scrivendo l’azione fatta e cosa si è deciso del prodotto; ogni passaggio resta.
      </p>
      <div className="actions">
        <label>
          Stato
          <select value={state} onChange={(e) => setState(e.target.value as '' | FoodNcState)}>
            <option value="">Tutte</option>
            {(Object.entries(data.catalog.ncStates) as Array<[FoodNcState, string]>).map(
              ([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ),
            )}
          </select>
        </label>
        {canManage && !opening && (
          <button type="button" className="secondary" onClick={() => setOpening(true)}>
            Apri una non conformità
          </button>
        )}
      </div>
      {opening && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            open.mutate();
          }}
        >
          <h3>Nuova non conformità</h3>
          <label>
            Punto di controllo (facoltativo)
            <select value={pointId} onChange={(e) => setPointId(e.target.value)}>
              <option value="">— nessuno —</option>
              {est.points
                .filter((p) => !p.archivedAt)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {pointName(p)}
                  </option>
                ))}
            </select>
          </label>
          <LotPicker
            base={base}
            establishmentId={est.id}
            value={ncLotId}
            onChange={setNcLotId}
            id="nc-lot"
            optional
          />
          <label>
            Cosa è successo
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
              maxLength={2000}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={open.isPending}>
              Apri
            </button>
            <button type="button" className="secondary" onClick={() => setOpening(false)}>
              Annulla
            </button>
          </div>
          {open.isError && <Problem error={open.error} />}
        </form>
      )}
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length === 0 && <p className="muted">Nessuna non conformità.</p>}
      {(list.data ?? []).map((nc) => (
        <article key={nc.id} className="card" aria-label={`Non conformità ${nc.number}/${nc.year}`}>
          <h3>
            {nc.number}/{nc.year} · {data.catalog.ncStates[nc.state]}
          </h3>
          <p>{nc.description}</p>
          <p className="muted">
            {nc.reading
              ? `Misura del ${dateTimeText(nc.reading.measuredAt)} · aperta il ${dateTimeText(nc.openedAt)}`
              : `Aperta il ${dateTimeText(nc.openedAt)}`}
            {nc.point ? ` · ${pointName(nc.point)}${nc.point.ccp ? ' (CCP)' : ''}` : ''}
            {nc.reading?.voided ? ' · la rilevazione è stata annullata' : ''}
            {nc.lot
              ? ` · lotto ${nc.lot.code}${nc.lot.state === 'BLOCKED' ? ' (bloccato)' : nc.lot.state === 'CLOSED' ? ' (chiuso)' : ''}`
              : ''}
          </p>
          {nc.state !== 'CLOSED' && nc.point?.correctiveAction && (
            <p className="notice" role="note">
              Azione correttiva prevista dal piano: {nc.point.correctiveAction}
            </p>
          )}
          {nc.state === 'CLOSED' && (
            <p>
              Azione fatta: {nc.actionTaken}
              <br />
              Prodotto:{' '}
              {nc.productDecision ? data.catalog.productDecisions[nc.productDecision] : '—'}
              {nc.productNotes && ` (${nc.productNotes})`}
            </p>
          )}
          <ul className="plain" aria-label="Passaggi">
            {nc.events.map((e, i) => (
              <li key={i}>
                {dateTimeText(e.createdAt)} · {data.catalog.ncStates[e.state]}
                {e.note && ` — ${e.note}`}
                {e.viaDelegation ? ' (tramite delega)' : e.by ? ` (${e.by})` : ''}
              </li>
            ))}
          </ul>
          {canManage && nc.state !== 'CLOSED' && acting?.id !== nc.id && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setActing({ id: nc.id, mode: 'progress' })}
              >
                {nc.state === 'OPEN' ? 'Azione in corso' : 'Aggiungi una nota'}
              </button>
              <button type="button" onClick={() => setActing({ id: nc.id, mode: 'close' })}>
                Chiudi
              </button>
            </div>
          )}
          {acting?.id === nc.id && acting.mode === 'progress' && (
            <div className="actions confirm">
              <label>
                Cosa si sta facendo
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
              </label>
              <button
                type="button"
                disabled={note.trim().length < 2 || progress.isPending}
                onClick={() => progress.mutate(nc.id)}
              >
                Salva
              </button>
              <button type="button" className="secondary" onClick={() => setActing(null)}>
                Annulla
              </button>
            </div>
          )}
          {acting?.id === nc.id && acting.mode === 'close' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                closeOne.mutate(nc.id);
              }}
            >
              <label>
                Azione fatta
                <textarea
                  value={close.actionTaken}
                  onChange={(e) => setClose((c) => ({ ...c, actionTaken: e.target.value }))}
                  required
                  maxLength={2000}
                />
              </label>
              <label>
                Cosa si è deciso del prodotto
                <select
                  value={close.productDecision}
                  onChange={(e) =>
                    setClose((c) => ({
                      ...c,
                      productDecision: e.target.value as '' | FoodProductDecision,
                    }))
                  }
                  required
                >
                  <option value="">—</option>
                  {decisions.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Note sul prodotto{close.productDecision === 'OTHER' ? ' (obbligatorie)' : ''}
                <input
                  value={close.productNotes}
                  onChange={(e) => setClose((c) => ({ ...c, productNotes: e.target.value }))}
                  maxLength={2000}
                />
              </label>
              <div className="actions">
                <button type="submit" disabled={closeOne.isPending}>
                  Chiudi la non conformità
                </button>
                <button type="button" className="secondary" onClick={() => setActing(null)}>
                  Annulla
                </button>
              </div>
            </form>
          )}
        </article>
      ))}
      {progress.isError && <Problem error={progress.error} />}
      {closeOne.isError && <Problem error={closeOne.error} />}
    </section>
  );
}

// --- registers and exports -------------------------------------------------------------------------

type Format = 'csv' | 'pdf';

export function FoodExportsTab({ est }: { est: FoodEstablishment }) {
  const { base, canExport, delegatedFor } = useFoodScope();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const today = romeToday();
  const thisYear = Number(today.slice(0, 4));
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [format, setFormat] = useState<Format>('pdf');
  const [year, setYear] = useState(thisYear);
  const [allPlants, setAllPlants] = useState(false);
  const [dossierFrom, setDossierFrom] = useState(shift(today, -364));
  const [dossierTo, setDossierTo] = useState(today);
  const [file, setFile] = useState<File | null>(null);
  const listKey = ['food-safety', base, 'exports'];
  const list = useQuery({
    queryKey: listKey,
    queryFn: () => api<FoodExport[]>(`${base}/exports`),
    retry: false,
  });
  const fetchFile = useMutation({
    mutationFn: (path: string) => download(path),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await queryClient.invalidateQueries({ queryKey: listKey });
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<FoodFileCheck>(`${base}/exports/verify`, { method: 'POST', form });
    },
  });
  const formatSelect = (
    <label>
      Formato
      <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
        <option value="pdf">PDF</option>
        <option value="csv">CSV</option>
      </select>
    </label>
  );

  return (
    <section aria-label="Registri ed export">
      <h2>Registri ed export</h2>
      {!canExport && (
        <p className="notice" role="note">
          {delegatedFor
            ? 'La delega permette di leggere, non di scaricare: per i registri serve l’operazione «Esportare».'
            : 'Il tuo ruolo permette di leggere, non di esportare: i file li scarica chi ha il permesso «Esportare».'}
        </p>
      )}
      <p className="muted">
        Il PDF dice in prima pagina che il registro è tenuto con SinfonIA e che la conformità non è
        verificata, con il responsabile del piano in vigore. Ogni file resta registrato con la sua
        impronta SHA-256.
      </p>

      <h3>Registro delle rilevazioni – {est.name}</h3>
      <div className="actions">
        <label>
          Dal
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Al
          <input
            type="date"
            value={to}
            min={from}
            max={today}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        {formatSelect}
        <button
          type="button"
          disabled={!canExport || fetchFile.isPending}
          onClick={() =>
            fetchFile.mutate(
              `${base}/readings/export?${new URLSearchParams({ establishmentId: est.id, from, to, format })}`,
            )
          }
        >
          Scarica il registro delle rilevazioni
        </button>
      </div>

      <h3>Registro delle non conformità</h3>
      <div className="actions">
        <label>
          Anno
          <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[0, 1, 2, 3, 4].map((i) => (
              <option key={i} value={thisYear - i}>
                {thisYear - i}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={allPlants} onChange={() => setAllPlants((v) => !v)} />
          Tutti gli stabilimenti
        </label>
        <button
          type="button"
          disabled={!canExport || fetchFile.isPending}
          onClick={() =>
            fetchFile.mutate(
              `${base}/non-conformities/export?${new URLSearchParams({
                year: String(year),
                format,
                ...(allPlants ? {} : { establishmentId: est.id }),
              })}`,
            )
          }
        >
          Scarica il registro delle non conformità ({format.toUpperCase()})
        </button>
      </div>

      <h3>Dossier per l’audit – {est.name}</h3>
      <p className="muted">
        Un pacchetto ZIP con il PDF (piano, punti e modifiche, rilevazioni con foto, non conformità,
        lotti, ritiri e richiami) e i documenti citati che puoi vedere, con l’impronta SHA-256 di
        ogni file. Al massimo 366 giorni; i documenti riservati sono contati ma non inclusi.
      </p>
      <div className="actions">
        <label>
          Dal
          <input
            type="date"
            value={dossierFrom}
            max={dossierTo}
            onChange={(e) => setDossierFrom(e.target.value)}
          />
        </label>
        <label>
          Al
          <input
            type="date"
            value={dossierTo}
            min={dossierFrom}
            max={today}
            onChange={(e) => setDossierTo(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={!canExport || fetchFile.isPending}
          onClick={() =>
            fetchFile.mutate(
              `${base}/dossier?${new URLSearchParams({
                establishmentId: est.id,
                from: dossierFrom,
                to: dossierTo,
              })}`,
            )
          }
        >
          Crea il dossier per l’audit
        </button>
      </div>
      {fetchFile.isError && <Problem error={fetchFile.error} />}

      <h3>File scaricati</h3>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length === 0 && (
        <p className="muted">Nessun file scaricato ancora.</p>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="plain" aria-label="File scaricati">
          {list.data.map((x) => (
            <li key={x.id}>
              {dateTimeText(x.createdAt)} · {FOOD_EXPORT_KIND_LABELS[x.kind]}
              {x.by ? ` · ${x.by}` : ''} · {x.fileName}
              <br />
              <code className="muted">SHA-256 {x.sha256}</code>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <label htmlFor="food-check-file">Verifica un file</label>
        <input
          id="food-check-file"
          type="file"
          onChange={(ev) => {
            setFile(ev.target.files?.[0] ?? null);
            verify.reset();
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!file || (delegatedFor !== null && !canExport) || verify.isPending}
          onClick={() => file && verify.mutate(file)}
        >
          Verifica
        </button>
      </div>
      {verify.isError && <Problem error={verify.error} />}
      {verify.data && (
        <p role="status">
          {verify.data.match
            ? `È il file «${verify.data.match.fileName}» del ${dateTimeText(verify.data.match.createdAt)}, senza modifiche.`
            : 'Non è uno dei registri HACCP scaricati da SinfonIA, oppure è stato modificato.'}
        </p>
      )}
    </section>
  );
}
