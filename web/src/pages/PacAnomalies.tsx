import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { distanceLabel, PHOTO_FLAG_LABELS, type ArchiveDocument } from '../api/documents';
import {
  describeCaseEvent,
  describePacError,
  PAC_ANOMALY_KIND_LABELS,
  PAC_ANOMALY_SEVERITY_LABELS,
  PAC_EVIDENCE_QUALITY_LABELS,
  type PacAnomalyKind,
  type PacAnomalySeverity,
  type PacCase,
  type PacCaseEvidence,
  type PacCases,
  type PacEvidenceQuality,
} from '../api/pac';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useArchive } from './PacControls';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5F-2A: the anomaly cases of a CAP campaign. A signal of the Area Monitoring System, a check
 * or another anomaly, with its plots and parcels, who follows it and a deadline a person read (with
 * its source; «confermata» only with the official document). The evidence are documents of the
 * archive, assessed by who works the case; a photo's position is evidence only once confirmed. Only
 * the company closes a case, always with a written outcome.
 */

const day = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
const KINDS = Object.keys(PAC_ANOMALY_KIND_LABELS) as PacAnomalyKind[];
const SEVERITIES = Object.keys(PAC_ANOMALY_SEVERITY_LABELS) as PacAnomalySeverity[];
const QUALITIES = Object.keys(PAC_EVIDENCE_QUALITY_LABELS) as PacEvidenceQuality[];
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

export function anomaliesKey(apiBase: string, campaignId: string) {
  return ['pac', apiBase, 'anomalies', campaignId];
}

export function CampaignAnomalies({
  apiBase,
  campaignId,
  canManage,
  delegated,
  documentsPath,
}: {
  apiBase: string;
  campaignId: string;
  /** Who may open and work the cases. */
  canManage: boolean;
  /** Working through a delegation (a CAA): the company closes the cases. */
  delegated: boolean;
  /** Where to choose the documents from (null when the archive is not reachable). */
  documentsPath: string | null;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = anomaliesKey(apiBase, campaignId);
  const cases = useQuery({
    queryKey: key,
    queryFn: () => api<PacCases>(`${apiBase}/campaigns/${campaignId}/anomalies`),
  });
  const archive = useArchive(documentsPath, canManage);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: ['pac', apiBase, 'campaign', campaignId] });
    await queryClient.invalidateQueries({ queryKey: ['pac', apiBase, 'requests', campaignId] });
  };
  const data = cases.data;
  const rows = data?.cases ?? [];
  return (
    <section aria-labelledby="pac-anomalies">
      <h3 id="pac-anomalies">Anomalie</h3>
      <p className="muted">
        Le segnalazioni del monitoraggio (AMS), i controlli e le altre anomalie della campagna: per
        ognuna gli appezzamenti, chi la segue, la scadenza letta nella comunicazione e le prove.
        {delegated
          ? ' Il caso lo chiude l’azienda, con l’esito scritto.'
          : ' Il caso si chiude solo con l’esito scritto.'}
      </p>
      {cases.isError && (
        <p className="error" role="alert">
          {describePacError(cases.error)}
        </p>
      )}
      {canManage && data && (
        <NewCase
          apiBase={apiBase}
          campaignId={campaignId}
          data={data}
          archive={archive}
          onDone={refresh}
        />
      )}
      {cases.isSuccess && rows.length === 0 && (
        <p className="muted">Nessuna anomalia sulla campagna.</p>
      )}
      {rows.length > 0 && data && (
        <ul className="plain" aria-label="Anomalie">
          {rows.map((c) => (
            <CaseCard
              key={c.id}
              apiBase={apiBase}
              anomaly={c}
              data={data}
              canManage={canManage}
              archive={archive}
              onDone={refresh}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function useCaseAction(apiBase: string, onDone: () => Promise<void>, own = false) {
  const { api } = useSession();
  return useMutation({
    mutationFn: (x: { path: string; body?: unknown; method?: 'POST' | 'PATCH' | 'DELETE' }) =>
      api(`${own ? '/pac' : apiBase}${x.path}`, { method: x.method ?? 'POST', body: x.body }),
    onSuccess: onDone,
  });
}

function NewCase({
  apiBase,
  campaignId,
  data,
  archive,
  onDone,
}: {
  apiBase: string;
  campaignId: string;
  data: PacCases;
  archive: ArchiveDocument[] | null;
  onDone: () => Promise<void>;
}) {
  const empty = {
    kind: 'AMS_SIGNAL' as PacAnomalyKind,
    source: '',
    receivedOn: today(),
    description: '',
    severity: 'MEDIUM' as PacAnomalySeverity,
    plotIds: [] as string[],
    parcelIds: [] as string[],
    assigneeId: '',
    dueDate: '',
    dueSource: '',
    dueDocumentId: '',
  };
  const [form, setForm] = useState(empty);
  const [shown, setShown] = useState(false);
  const act = useCaseAction(apiBase, async () => {
    setForm(empty);
    setShown(false);
    await onDone();
  });
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  if (!shown) {
    return (
      <p className="actions">
        <button type="button" onClick={() => setShown(true)}>
          Nuova anomalia
        </button>
      </p>
    );
  }
  const ready =
    form.source.trim().length >= 2 &&
    form.description.trim().length >= 3 &&
    (!form.dueDate || form.dueSource.trim().length >= 2);
  return (
    <form
      className="form"
      aria-label="Nuova anomalia"
      onSubmit={(e) => {
        e.preventDefault();
        act.mutate({
          path: `/campaigns/${campaignId}/anomalies`,
          body: {
            kind: form.kind,
            source: form.source.trim(),
            receivedOn: form.receivedOn,
            description: form.description.trim(),
            severity: form.severity,
            plotIds: form.plotIds,
            parcelIds: form.parcelIds,
            ...(data.people.length > 0 ? { assigneeId: form.assigneeId || null } : {}),
            dueDate: form.dueDate || null,
            dueSource: form.dueDate ? form.dueSource.trim() : null,
            dueDocumentId: form.dueDate ? form.dueDocumentId || null : null,
          },
        });
      }}
    >
      <span className="actions">
        <label htmlFor="pac-case-kind">Tipo</label>
        <select
          id="pac-case-kind"
          value={form.kind}
          onChange={(e) => setForm({ ...form, kind: e.target.value as PacAnomalyKind })}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {PAC_ANOMALY_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <label htmlFor="pac-case-severity">Gravità</label>
        <select
          id="pac-case-severity"
          value={form.severity}
          onChange={(e) => setForm({ ...form, severity: e.target.value as PacAnomalySeverity })}
        >
          {SEVERITIES.map((k) => (
            <option key={k} value={k}>
              {PAC_ANOMALY_SEVERITY_LABELS[k]}
            </option>
          ))}
        </select>
        <label htmlFor="pac-case-received">Ricevuta il</label>
        <input
          id="pac-case-received"
          type="date"
          max={today()}
          value={form.receivedOn}
          onChange={(e) => setForm({ ...form, receivedOn: e.target.value })}
        />
      </span>
      <label htmlFor="pac-case-source">Da dove arriva (app AGEA, PEC, verbale…)</label>
      <input
        id="pac-case-source"
        maxLength={300}
        value={form.source}
        onChange={(e) => setForm({ ...form, source: e.target.value })}
      />
      <label htmlFor="pac-case-description">Cosa dice</label>
      <textarea
        id="pac-case-description"
        rows={2}
        maxLength={2000}
        value={form.description}
        onChange={(e) => setForm({ ...form, description: e.target.value })}
      />
      {data.plots.length > 0 && (
        <fieldset>
          <legend>Appezzamenti</legend>
          {data.plots.map((p) => (
            <label key={p.id} className="inline">
              <input
                type="checkbox"
                checked={form.plotIds.includes(p.id)}
                onChange={() => setForm({ ...form, plotIds: toggle(form.plotIds, p.id) })}
              />{' '}
              {p.name}
            </label>
          ))}
        </fieldset>
      )}
      {data.parcels.length > 0 && (
        <fieldset>
          <legend>Particelle</legend>
          {data.parcels.map((p) => (
            <label key={p.id} className="inline">
              <input
                type="checkbox"
                checked={form.parcelIds.includes(p.id)}
                onChange={() => setForm({ ...form, parcelIds: toggle(form.parcelIds, p.id) })}
              />{' '}
              {p.label}
            </label>
          ))}
        </fieldset>
      )}
      {data.people.length > 0 && (
        <span className="actions">
          <label htmlFor="pac-case-assignee">Chi la segue</label>
          <select
            id="pac-case-assignee"
            value={form.assigneeId}
            onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
          >
            <option value="">Nessuno</option>
            {data.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </span>
      )}
      <DeadlineFields
        idPrefix="pac-case-new"
        value={form}
        archive={archive}
        onChange={(due) => setForm({ ...form, ...due })}
      />
      <span className="actions">
        <button type="submit" disabled={!ready || act.isPending}>
          {act.isPending ? 'Salvataggio…' : 'Apri l’anomalia'}
        </button>
        <button type="button" className="secondary" onClick={() => setShown(false)}>
          Annulla
        </button>
      </span>
      {act.isError && (
        <p className="error" role="alert">
          {describePacError(act.error)}
        </p>
      )}
    </form>
  );
}

type Due = { dueDate: string; dueSource: string; dueDocumentId: string };

/** The deadline as a person read it: the date, where it is written, the official document. */
function DeadlineFields({
  idPrefix,
  value,
  archive,
  onChange,
}: {
  idPrefix: string;
  value: Due;
  archive: ArchiveDocument[] | null;
  onChange: (due: Due) => void;
}) {
  return (
    <>
      <span className="actions">
        <label htmlFor={`${idPrefix}-due`}>Scadenza (facoltativa)</label>
        <input
          id={`${idPrefix}-due`}
          type="date"
          value={value.dueDate}
          onChange={(e) => onChange({ ...value, dueDate: e.target.value })}
        />
      </span>
      {value.dueDate && (
        <>
          <label htmlFor={`${idPrefix}-due-source`}>Dove è scritta la scadenza</label>
          <input
            id={`${idPrefix}-due-source`}
            maxLength={300}
            value={value.dueSource}
            onChange={(e) => onChange({ ...value, dueSource: e.target.value })}
          />
          {archive && archive.length > 0 && (
            <span className="actions">
              <label htmlFor={`${idPrefix}-due-doc`}>Documento ufficiale</label>
              <select
                id={`${idPrefix}-due-doc`}
                value={value.dueDocumentId}
                onChange={(e) => onChange({ ...value, dueDocumentId: e.target.value })}
              >
                <option value="">Nessuno: scadenza da verificare</option>
                {archive.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </span>
          )}
        </>
      )}
    </>
  );
}

function CaseCard({
  apiBase,
  anomaly: c,
  data,
  canManage,
  archive,
  onDone,
}: {
  apiBase: string;
  anomaly: PacCase;
  data: PacCases;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
  onDone: () => Promise<void>;
}) {
  const act = useCaseAction(apiBase, onDone);
  const { download } = useSession();
  // Fase 5F-2B: the PDF of the case, recorded with its SHA-256 like the dossier.
  const pdf = useMutation({
    mutationFn: () => download(`${apiBase}/anomaly-cases/${c.id}/pdf`),
    onSuccess: ({ blob, fileName }) => saveBlob(blob, fileName),
  });
  const own = useCaseAction(apiBase, onDone, true);
  const closed = c.state === 'CLOSED';
  const working = canManage && !closed;
  const [evidenceId, setEvidenceId] = useState('');
  const [ask, setAsk] = useState('');
  const [outcome, setOutcome] = useState('');
  const [outcomeDocumentId, setOutcomeDocumentId] = useState('');
  const [reason, setReason] = useState('');
  const [editingDue, setEditingDue] = useState(false);
  const [due, setDue] = useState<Due>({
    dueDate: c.due?.date ?? '',
    dueSource: c.due?.source ?? '',
    dueDocumentId: c.due?.document?.id ?? '',
  });
  const given = new Set(c.evidence.map((e) => e.document.id));
  const choices = (archive ?? []).filter((d) => !given.has(d.id));
  const error = act.error ?? own.error ?? pdf.error;
  return (
    <li className="card" aria-label={`${c.kindLabel}: ${c.source}`}>
      <span className={`badge ${closed ? '' : 'warn'}`}>{c.stateLabel}</span>{' '}
      <strong>
        {c.kindLabel} · {c.source}
      </strong>{' '}
      <span className="badge">gravità {c.severityLabel.toLowerCase()}</span>
      <p>{c.description}</p>
      <p className="muted">
        ricevuta il {day(c.receivedOn)}
        {c.openedBy ? ` · aperta da ${c.openedBy}` : ''}
        {c.byDelegation ? ' (tramite la delega)' : ''}
        {c.assignee ? ` · la segue ${c.assignee.label}` : ''}
      </p>
      {(c.plots.length > 0 || c.parcels.length > 0) && (
        <p className="muted">
          {[...c.plots.map((p) => p.name), ...c.parcels.map((p) => p.label)].join(' · ')}
        </p>
      )}
      {c.due && (
        <p className={c.overdue ? 'error' : ''}>
          Scadenza {day(c.due.date)}{' '}
          <span className={`badge ${c.due.certainty === 'CONFIRMED' ? '' : 'warn'}`}>
            {c.due.certainty === 'CONFIRMED' ? 'confermata' : 'da verificare'}
          </span>
          {c.overdue ? ' · scaduta' : ''}
          {c.due.source ? ` · ${c.due.source}` : ''}
          {c.due.document ? ` · ${c.due.document.title ?? 'documento riservato'}` : ''}
        </p>
      )}
      {working && !editingDue && (
        <span className="actions">
          <button type="button" className="secondary" onClick={() => setEditingDue(true)}>
            {c.due ? 'Cambia la scadenza' : 'Aggiungi la scadenza'}
          </button>
          {c.state !== 'IN_REVIEW' && (
            <button
              type="button"
              className="secondary"
              disabled={act.isPending}
              onClick={() =>
                act.mutate({ path: `/anomaly-cases/${c.id}/state`, body: { state: 'IN_REVIEW' } })
              }
            >
              Metti in revisione
            </button>
          )}
        </span>
      )}
      {working && editingDue && (
        <form
          className="form"
          aria-label="Scadenza dell’anomalia"
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate(
              {
                method: 'PATCH',
                path: `/anomaly-cases/${c.id}`,
                body: {
                  dueDate: due.dueDate || null,
                  dueSource: due.dueDate ? due.dueSource.trim() : null,
                  dueDocumentId: due.dueDate ? due.dueDocumentId || null : null,
                },
              },
              { onSuccess: () => setEditingDue(false) },
            );
          }}
        >
          <DeadlineFields
            idPrefix={`pac-case-${c.id}`}
            value={due}
            archive={archive}
            onChange={setDue}
          />
          <span className="actions">
            <button
              type="submit"
              disabled={act.isPending || Boolean(due.dueDate && due.dueSource.trim().length < 2)}
            >
              Salva la scadenza
            </button>
            <button type="button" className="secondary" onClick={() => setEditingDue(false)}>
              Annulla
            </button>
          </span>
        </form>
      )}
      <h4>Prove</h4>
      {c.evidence.length === 0 && <p className="muted">Nessuna prova.</p>}
      {c.evidence.length > 0 && (
        <ul className="plain" aria-label="Prove">
          {c.evidence.map((e) => (
            <EvidenceRow
              key={e.id}
              evidence={e}
              working={working}
              pending={act.isPending}
              onAct={(path, body, method) => act.mutate({ path, body, method })}
            />
          ))}
        </ul>
      )}
      {working && choices.length > 0 && (
        <span className="actions">
          <label htmlFor={`pac-case-evidence-${c.id}`}>Documento dell’archivio</label>
          <select
            id={`pac-case-evidence-${c.id}`}
            value={evidenceId}
            onChange={(e) => setEvidenceId(e.target.value)}
          >
            <option value="">Scegli…</option>
            {choices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!evidenceId || act.isPending}
            onClick={() =>
              act.mutate(
                { path: `/anomaly-cases/${c.id}/evidence`, body: { documentIds: [evidenceId] } },
                { onSuccess: () => setEvidenceId('') },
              )
            }
          >
            Aggiungi come prova
          </button>
        </span>
      )}
      {working && (
        <span className="actions">
          <label htmlFor={`pac-case-ask-${c.id}`}>Chiedi una prova</label>
          <input
            id={`pac-case-ask-${c.id}`}
            maxLength={2000}
            placeholder="Es. una foto della coltura con la posizione"
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={ask.trim().length < 3 || act.isPending}
            onClick={() =>
              act.mutate(
                {
                  path: `/anomaly-cases/${c.id}/evidence-requests`,
                  body: { message: ask.trim() },
                },
                { onSuccess: () => setAsk('') },
              )
            }
          >
            Invia la richiesta
          </button>
        </span>
      )}
      {c.requests.length > 0 && (
        <p className="muted">
          Richieste di prove:{' '}
          {c.requests
            .map((r) => `«${r.message}» (${r.state === 'OPEN' ? 'senza risposta' : 'risposta'})`)
            .join(' · ')}
        </p>
      )}
      {closed && (
        <p>
          Esito: {c.outcome}
          {c.outcomeDocument ? ` · ${c.outcomeDocument.title ?? 'documento riservato'}` : ''}
          {c.closedAt ? ` · chiusa il ${when(c.closedAt)}` : ''}
        </p>
      )}
      {!closed && data.can.close && canManage && (
        <form
          className="form"
          aria-label="Chiudi l’anomalia"
          onSubmit={(e) => {
            e.preventDefault();
            own.mutate({
              path: `/anomaly-cases/${c.id}/close`,
              body: { outcome: outcome.trim(), outcomeDocumentId: outcomeDocumentId || null },
            });
          }}
        >
          <label htmlFor={`pac-case-outcome-${c.id}`}>Esito</label>
          <textarea
            id={`pac-case-outcome-${c.id}`}
            rows={2}
            maxLength={2000}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
          />
          <span className="actions">
            {archive && archive.length > 0 && (
              <>
                <label htmlFor={`pac-case-outcome-doc-${c.id}`}>Documento dell’ente</label>
                <select
                  id={`pac-case-outcome-doc-${c.id}`}
                  value={outcomeDocumentId}
                  onChange={(e) => setOutcomeDocumentId(e.target.value)}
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
            <button type="submit" disabled={outcome.trim().length < 3 || own.isPending}>
              Chiudi l’anomalia
            </button>
          </span>
        </form>
      )}
      {closed && data.can.close && canManage && (
        <span className="actions">
          <label htmlFor={`pac-case-reopen-${c.id}`} className="visually-hidden">
            Perché la riapri
          </label>
          <input
            id={`pac-case-reopen-${c.id}`}
            placeholder="Perché la riapri"
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={reason.trim().length < 3 || own.isPending}
            onClick={() =>
              own.mutate(
                { path: `/anomaly-cases/${c.id}/reopen`, body: { reason: reason.trim() } },
                { onSuccess: () => setReason('') },
              )
            }
          >
            Riapri
          </button>
        </span>
      )}
      {error && (
        <p className="error" role="alert">
          {describePacError(error)}
        </p>
      )}
      <span className="actions">
        <button
          type="button"
          className="secondary"
          disabled={pdf.isPending}
          onClick={() => pdf.mutate()}
        >
          {pdf.isPending ? 'Preparo il PDF…' : 'Scarica il PDF dell’anomalia'}
        </button>
      </span>
      {pdf.isSuccess && (
        <p role="status">
          PDF scaricato: la sua impronta resta registrata, «Verifica un file» nel dossier lo
          riconosce.
        </p>
      )}
      <details>
        <summary>Storico</summary>
        <ul className="plain" aria-label="Storico dell’anomalia">
          {c.history.map((h, i) => (
            <li key={i}>
              {when(h.at)} · {describeCaseEvent(h)}
              {h.by ? ` · ${h.by}` : ''}
              {h.byDelegation ? ' (tramite la delega)' : ''}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function EvidenceRow({
  evidence: e,
  working,
  pending,
  onAct,
}: {
  evidence: PacCaseEvidence;
  working: boolean;
  pending: boolean;
  onAct: (path: string, body?: unknown, method?: 'POST' | 'DELETE') => void;
}) {
  const [quality, setQuality] = useState<PacEvidenceQuality>(e.quality);
  const [note, setNote] = useState(e.qualityNote ?? '');
  const flags = (e.photo?.flags ?? []).map((f) =>
    f === 'FAR_FROM_PLOT' ? 'lontana dagli appezzamenti dell’anomalia' : PHOTO_FLAG_LABELS[f],
  );
  const hidden = e.document.title === null;
  return (
    <li>
      <strong>{e.document.title ?? 'documento riservato'}</strong>{' '}
      <span className={`badge ${e.quality === 'INSUFFICIENT' ? 'warn' : ''}`}>
        {e.qualityLabel}
      </span>
      {e.fromAnswer ? ' · dalla risposta a una richiesta' : ''}
      {e.qualityNote ? ` · «${e.qualityNote}»` : ''}
      {e.photo && (
        <span className="muted">
          {' '}
          · foto{flags.length > 0 ? `: ${flags.join(', ')}` : ' senza avvisi'}
          {e.photo.nearestPlot
            ? ` · ${distanceLabel(e.photo.nearestPlot.distance)} da ${e.photo.nearestPlot.name}`
            : ''}
        </span>
      )}
      {e.position && (
        <p className="muted">
          Posizione usata come prova: {e.position.lat.toFixed(5)}, {e.position.lon.toFixed(5)}
          {e.position.accuracy !== null ? ` (± ${e.position.accuracy} m)` : ''} · versione{' '}
          {e.position.version}
          {e.position.confirmedBy ? ` · confermata da ${e.position.confirmedBy}` : ''}
        </p>
      )}
      {working && !hidden && (
        <span className="actions">
          <label htmlFor={`pac-evidence-quality-${e.id}`}>Valutazione</label>
          <select
            id={`pac-evidence-quality-${e.id}`}
            value={quality}
            onChange={(ev) => setQuality(ev.target.value as PacEvidenceQuality)}
          >
            {QUALITIES.map((q) => (
              <option key={q} value={q}>
                {PAC_EVIDENCE_QUALITY_LABELS[q]}
              </option>
            ))}
          </select>
          <label htmlFor={`pac-evidence-note-${e.id}`} className="visually-hidden">
            Nota sulla prova
          </label>
          <input
            id={`pac-evidence-note-${e.id}`}
            placeholder={quality === 'INSUFFICIENT' ? 'Perché non basta' : 'Nota (facoltativa)'}
            maxLength={2000}
            value={note}
            onChange={(ev) => setNote(ev.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={pending || (quality === 'INSUFFICIENT' && note.trim().length < 3)}
            onClick={() =>
              onAct(`/anomaly-evidence/${e.id}/assess`, {
                quality,
                note: note.trim() || null,
              })
            }
          >
            Salva la valutazione
          </button>
          {e.positionToConfirm && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => onAct(`/anomaly-evidence/${e.id}/position`, { confirm: true })}
            >
              Uso la posizione come prova
            </button>
          )}
          {e.position && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => onAct(`/anomaly-evidence/${e.id}/position`, { confirm: false })}
            >
              Non usare più la posizione
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={pending}
            onClick={() => onAct(`/anomaly-evidence/${e.id}`, undefined, 'DELETE')}
          >
            Togli
          </button>
        </span>
      )}
    </li>
  );
}
