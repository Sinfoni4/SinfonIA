import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import { italianDate } from '../api/land';
import {
  describePacError,
  PAC_CHECK_OUTCOME_LABELS,
  PAC_INSPECTION_KIND_LABELS,
  PAC_INSPECTION_OUTCOME_LABELS,
  type ChecklistItem,
  type PacVerification,
  type PacCheckOutcome,
  type PacControls,
  type PacInspection,
  type PacInspectionKind,
  type PacInspectionOutcome,
  type PacNonconformity,
  type PacRecordDocument,
} from '../api/pac';
import { useSession } from '../session/session';

import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5D-2A (PAC-09): verifications of the items, controls of the paying agency or of other
 * bodies, non-conformities and corrective actions of a CAP campaign. A record of what was done:
 * SinfonIA never says that the company complies.
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describePacError(error)}
    </p>
  );
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function useControls(apiBase: string, campaignId: string) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['pac', apiBase, 'controls', campaignId],
    queryFn: () => api<PacControls>(`${apiBase}/campaigns/${campaignId}/controls`),
  });
}

/** The archive to choose documents from (null when the archive is not reachable). */
export function useArchive(documentsPath: string | null, enabled: boolean) {
  const { api } = useSession();
  const docs = useQuery({
    queryKey: ['pac-documents', documentsPath],
    queryFn: () => api<{ items: ArchiveDocument[] }>(`${documentsPath}?state=active&limit=100`),
    enabled: Boolean(enabled && documentsPath),
    retry: false,
  });
  return documentsPath ? (docs.data?.items ?? []) : null;
}

function useAct(apiBase: string, done?: () => void) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (x: { path: string; body?: unknown; method?: 'POST' | 'PATCH' | 'DELETE' }) =>
      api(`${apiBase}${x.path}`, { method: x.method ?? 'POST', body: x.body }),
    onSuccess: async () => {
      done?.();
      await queryClient.invalidateQueries({ queryKey: ['pac', apiBase] });
    },
  });
}

function DocumentList({
  documents,
  onRemove,
  pending,
}: {
  documents: PacRecordDocument[];
  onRemove?: (d: PacRecordDocument) => void;
  pending?: boolean;
}) {
  if (documents.length === 0) return null;
  return (
    <p className="muted">
      Documenti:{' '}
      {documents.map((d, n) => (
        <span key={d.linkId}>
          {n > 0 ? ' · ' : ''}
          {d.title ?? 'documento riservato'}
          {d.verification === 'VERIFIED' ? ' ✅' : ''}
          {d.archived ? ' (archiviato)' : ''}
          {onRemove && (
            <>
              {' '}
              <button
                type="button"
                className="link"
                aria-label={`Togli ${d.title ?? 'il documento'}`}
                disabled={pending}
                onClick={() => onRemove(d)}
              >
                togli
              </button>
            </>
          )}
        </span>
      ))}
    </p>
  );
}

/** A list of documents of the archive to choose from (several at once). */
function DocumentPicker({
  id,
  archive,
  value,
  onChange,
}: {
  id: string;
  archive: ArchiveDocument[] | null;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!archive || archive.length === 0) return null;
  return (
    <>
      <label htmlFor={id}>Documenti dell’archivio (facoltativi)</label>
      <select
        id={id}
        multiple
        size={Math.min(5, archive.length)}
        value={value}
        onChange={(e) => onChange(Array.from(e.target.selectedOptions, (o) => o.value))}
      >
        {archive.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </>
  );
}

/** A short form that asks one text (a reason, a note) before doing something. */
function TextForm({
  id,
  label,
  button,
  pending,
  onSubmit,
}: {
  id: string;
  label: string;
  button: string;
  pending: boolean;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(text.trim());
      }}
    >
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={2}
        maxLength={2000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <span className="actions">
        <button type="submit" disabled={!text.trim() || pending}>
          {button}
        </button>
      </span>
    </form>
  );
}

// --- the verifications of an item ----------------------------------------------------------------

export function ItemReview({
  apiBase,
  item,
  checks,
  canCheck,
  archive,
}: {
  apiBase: string;
  item: ChecklistItem;
  checks: PacVerification[];
  canCheck: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [checkedOn, setCheckedOn] = useState(todayIso());
  const [outcome, setOutcome] = useState<PacCheckOutcome | ''>('');
  const [notes, setNotes] = useState('');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const act = useAct(apiBase, () => {
    setAdding(false);
    setCancelling(null);
    setOutcome('');
    setNotes('');
    setDocumentIds([]);
  });
  const id = `pac-review-${item.id}`;
  const review = item.review ?? null;
  if (!review && checks.length === 0 && !canCheck) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.mutate({
      path: `/checklist-items/${item.id}/checks`,
      body: { checkedOn, outcome, notes: notes.trim() || null, documentIds },
    });
  };
  return (
    <div aria-labelledby={id}>
      <p id={id}>
        <strong>Verifiche</strong>
        {review && (
          <>
            {' '}
            · periodica ogni {review.everyMonths} {review.everyMonths === 1 ? 'mese' : 'mesi'}{' '}
            (interna, non è una scadenza di legge)
            {review.last &&
              ` · ultima il ${italianDate(review.last.date)}, ${PAC_CHECK_OUTCOME_LABELS[review.last.outcome].toLowerCase()}`}
            {review.next && (
              <>
                {' '}
                · prossima entro il <strong>{italianDate(review.next)}</strong>
              </>
            )}
          </>
        )}
      </p>
      {checks.length > 0 && (
        <ul className="plain">
          {checks.map((c) => (
            <li key={c.id}>
              {c.cancelled ? <s>{italianDate(c.checkedOn)}</s> : italianDate(c.checkedOn)} ·{' '}
              <span className={`badge ${c.outcome === 'NON_CONFORMITY' ? 'warn' : ''}`}>
                {c.outcomeLabel}
              </span>
              {c.notes ? ` · ${c.notes}` : ''}
              {c.by ? ` · ${c.by}` : ''}
              {c.byDelegation ? ' (tramite delega)' : ''}
              {c.cancelled && <span className="muted"> · annullata: {c.cancelled.reason}</span>}
              <DocumentList documents={c.documents} />
              {canCheck && !c.cancelled && (
                <button
                  type="button"
                  className="link"
                  aria-pressed={cancelling === c.id}
                  onClick={() => setCancelling(cancelling === c.id ? null : c.id)}
                >
                  Annulla la verifica…
                </button>
              )}
              {cancelling === c.id && (
                <TextForm
                  id={`${id}-cancel-${c.id}`}
                  label="Perché la annulli (obbligatorio)"
                  button="Annulla la verifica"
                  pending={act.isPending}
                  onSubmit={(reason) =>
                    act.mutate({ path: `/checks/${c.id}/cancel`, body: { reason } })
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canCheck && !adding && (
        <button type="button" className="secondary" onClick={() => setAdding(true)}>
          Registra una verifica
        </button>
      )}
      {canCheck && adding && (
        <form className="form" aria-label={`Verifica di ${item.ruleCode}`} onSubmit={submit}>
          <label htmlFor={`${id}-date`}>Data della verifica</label>
          <input
            id={`${id}-date`}
            type="date"
            max={todayIso()}
            value={checkedOn}
            onChange={(e) => setCheckedOn(e.target.value)}
          />
          <label htmlFor={`${id}-outcome`}>Esito</label>
          <select
            id={`${id}-outcome`}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as PacCheckOutcome | '')}
          >
            <option value="">Scegli…</option>
            {(Object.keys(PAC_CHECK_OUTCOME_LABELS) as PacCheckOutcome[]).map((o) => (
              <option key={o} value={o}>
                {PAC_CHECK_OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-notes`}>
            {outcome === 'NON_CONFORMITY' ? 'Cosa non è in regola (obbligatorio)' : 'Note'}
          </label>
          <textarea
            id={`${id}-notes`}
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <DocumentPicker
            id={`${id}-docs`}
            archive={archive}
            value={documentIds}
            onChange={setDocumentIds}
          />
          {outcome === 'NON_CONFORMITY' && (
            <p className="muted">Con questo esito si apre una non conformità sulla voce.</p>
          )}
          <span className="actions">
            <button
              type="submit"
              disabled={
                !checkedOn ||
                !outcome ||
                (outcome === 'NON_CONFORMITY' && !notes.trim()) ||
                act.isPending
              }
            >
              Salva la verifica
            </button>
            <button type="button" className="link" onClick={() => setAdding(false)}>
              Annulla
            </button>
          </span>
        </form>
      )}
      {act.isError && <Problem error={act.error} />}
    </div>
  );
}

// --- controls, non-conformities and actions of a campaign ----------------------------------------

export function CampaignControls({
  apiBase,
  campaignId,
  canManage,
  archive,
  items,
}: {
  apiBase: string;
  campaignId: string;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
  /** The items of the checklist, to say which a control or a non-conformity touches. */
  items: ChecklistItem[];
}) {
  const controls = useControls(apiBase, campaignId);
  const data = controls.data;
  const live = items.filter((i) => !i.removed);
  return (
    <section aria-labelledby="pac-controls">
      <h3 id="pac-controls">Controlli e non conformità</h3>
      <p className="muted">
        Qui restano i controlli dell’organismo pagatore o di altri enti, le non conformità e le
        azioni correttive, anche dopo la consegna. È la memoria di quello che è stato fatto:
        SinfonIA non dice mai che l’azienda è in regola.
      </p>
      {controls.isError && <Problem error={controls.error} />}
      {data && (
        <>
          <section aria-labelledby="pac-inspections">
            <h4 id="pac-inspections">Controlli</h4>
            {data.inspections.length === 0 && <p className="muted">Nessun controllo registrato.</p>}
            {data.inspections.map((i) => (
              <InspectionCard
                key={i.id}
                apiBase={apiBase}
                inspection={i}
                canManage={canManage}
                archive={archive}
              />
            ))}
            {canManage && (
              <NewInspection
                apiBase={apiBase}
                campaignId={campaignId}
                items={live}
                archive={archive}
              />
            )}
          </section>
          <section aria-labelledby="pac-findings">
            <h4 id="pac-findings">Non conformità e azioni correttive</h4>
            {data.nonconformities.length === 0 && <p className="muted">Nessuna non conformità.</p>}
            {data.nonconformities.map((n) => (
              <NonconformityCard
                key={n.id}
                apiBase={apiBase}
                nc={n}
                canManage={canManage}
                archive={archive}
                people={data.people}
                inspections={data.inspections}
              />
            ))}
            {canManage && (
              <NewNonconformity
                apiBase={apiBase}
                campaignId={campaignId}
                items={live}
                inspections={data.inspections}
              />
            )}
          </section>
        </>
      )}
    </section>
  );
}

function InspectionCard({
  apiBase,
  inspection: i,
  canManage,
  archive,
}: {
  apiBase: string;
  inspection: PacInspection;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const [editing, setEditing] = useState(false);
  const [outcome, setOutcome] = useState<PacInspectionOutcome>(i.outcome);
  const [notes, setNotes] = useState(i.notes ?? '');
  const [documentId, setDocumentId] = useState('');
  const act = useAct(apiBase, () => {
    setEditing(false);
    setDocumentId('');
  });
  const id = `pac-inspection-${i.id}`;
  return (
    <article className="card" aria-labelledby={id}>
      <h5 id={id}>
        Controllo del {italianDate(i.inspectedOn)} · {i.body} · {i.kindLabel}{' '}
        <span
          className={`badge ${i.outcome === 'FINDINGS' ? 'warn' : i.outcome === 'NO_FINDINGS' ? 'ok' : ''}`}
        >
          {i.outcomeLabel}
        </span>
      </h5>
      {i.notes && <p>{i.notes}</p>}
      {i.items.length > 0 && (
        <p className="muted">Voci controllate: {i.items.map((x) => x.ruleCode).join(', ')}</p>
      )}
      <DocumentList
        documents={i.documents}
        pending={act.isPending}
        onRemove={
          canManage
            ? (d) => act.mutate({ path: `/record-documents/${d.linkId}`, method: 'DELETE' })
            : undefined
        }
      />
      {canManage && !editing && (
        <button type="button" className="secondary" onClick={() => setEditing(true)}>
          Aggiorna il controllo
        </button>
      )}
      {canManage && editing && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate({
              path: `/inspections/${i.id}`,
              method: 'PATCH',
              body: { outcome, notes: notes.trim() || null },
            });
          }}
        >
          <label htmlFor={`${id}-outcome`}>Esito</label>
          <select
            id={`${id}-outcome`}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as PacInspectionOutcome)}
          >
            {(Object.keys(PAC_INSPECTION_OUTCOME_LABELS) as PacInspectionOutcome[]).map((o) => (
              <option key={o} value={o}>
                {PAC_INSPECTION_OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-notes`}>Note</label>
          <textarea
            id={`${id}-notes`}
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={act.isPending}>
              Salva il controllo
            </button>
            <button type="button" className="link" onClick={() => setEditing(false)}>
              Annulla
            </button>
          </span>
        </form>
      )}
      {canManage && archive && archive.length > 0 && (
        <span className="actions">
          <label htmlFor={`${id}-doc`}>Verbale o altro documento</label>
          <select
            id={`${id}-doc`}
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
          >
            <option value="">Scegli…</option>
            {archive.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="secondary"
            disabled={!documentId || act.isPending}
            onClick={() =>
              act.mutate({ path: `/inspections/${i.id}/documents`, body: { documentId } })
            }
          >
            Collega
          </button>
        </span>
      )}
      {act.isError && <Problem error={act.error} />}
    </article>
  );
}

function NewInspection({
  apiBase,
  campaignId,
  items,
  archive,
}: {
  apiBase: string;
  campaignId: string;
  items: ChecklistItem[];
  archive: ArchiveDocument[] | null;
}) {
  const [open, setOpen] = useState(false);
  const [inspectedOn, setInspectedOn] = useState(todayIso());
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<PacInspectionKind | ''>('');
  const [outcome, setOutcome] = useState<PacInspectionOutcome>('PENDING');
  const [notes, setNotes] = useState('');
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const act = useAct(apiBase, () => {
    setOpen(false);
    setBody('');
    setKind('');
    setOutcome('PENDING');
    setNotes('');
    setItemIds([]);
    setDocumentIds([]);
  });
  if (!open) {
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Registra un controllo
      </button>
    );
  }
  return (
    <form
      className="card form"
      aria-labelledby="pac-new-inspection"
      onSubmit={(e) => {
        e.preventDefault();
        act.mutate({
          path: `/campaigns/${campaignId}/inspections`,
          body: {
            inspectedOn,
            body: body.trim(),
            kind,
            outcome,
            notes: notes.trim() || null,
            itemIds,
            documentIds,
          },
        });
      }}
    >
      <h5 id="pac-new-inspection">Nuovo controllo</h5>
      <label htmlFor="pac-insp-date">Data del controllo</label>
      <input
        id="pac-insp-date"
        type="date"
        max={todayIso()}
        value={inspectedOn}
        onChange={(e) => setInspectedOn(e.target.value)}
      />
      <label htmlFor="pac-insp-body">Ente che ha fatto il controllo</label>
      <input
        id="pac-insp-body"
        maxLength={200}
        placeholder="es. AGEA, organismo pagatore regionale…"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <label htmlFor="pac-insp-kind">Tipo</label>
      <select
        id="pac-insp-kind"
        value={kind}
        onChange={(e) => setKind(e.target.value as PacInspectionKind | '')}
      >
        <option value="">Scegli…</option>
        {(Object.keys(PAC_INSPECTION_KIND_LABELS) as PacInspectionKind[]).map((k) => (
          <option key={k} value={k}>
            {PAC_INSPECTION_KIND_LABELS[k]}
          </option>
        ))}
      </select>
      <label htmlFor="pac-insp-outcome">Esito</label>
      <select
        id="pac-insp-outcome"
        value={outcome}
        onChange={(e) => setOutcome(e.target.value as PacInspectionOutcome)}
      >
        {(Object.keys(PAC_INSPECTION_OUTCOME_LABELS) as PacInspectionOutcome[]).map((o) => (
          <option key={o} value={o}>
            {PAC_INSPECTION_OUTCOME_LABELS[o]}
          </option>
        ))}
      </select>
      <label htmlFor="pac-insp-notes">Note</label>
      <textarea
        id="pac-insp-notes"
        rows={2}
        maxLength={2000}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      {items.length > 0 && (
        <fieldset>
          <legend>Voci controllate</legend>
          {items.map((i) => (
            <label key={i.id} className="check">
              <input
                type="checkbox"
                checked={itemIds.includes(i.id)}
                onChange={(e) =>
                  setItemIds(
                    e.target.checked ? [...itemIds, i.id] : itemIds.filter((x) => x !== i.id),
                  )
                }
              />{' '}
              {i.ruleCode} · {i.title}
            </label>
          ))}
        </fieldset>
      )}
      <DocumentPicker
        id="pac-insp-docs"
        archive={archive}
        value={documentIds}
        onChange={setDocumentIds}
      />
      <span className="actions">
        <button type="submit" disabled={!inspectedOn || !body.trim() || !kind || act.isPending}>
          Salva il controllo
        </button>
        <button type="button" className="link" onClick={() => setOpen(false)}>
          Annulla
        </button>
      </span>
      {act.isError && <Problem error={act.error} />}
    </form>
  );
}

function NewNonconformity({
  apiBase,
  campaignId,
  items,
  inspections,
}: {
  apiBase: string;
  campaignId: string;
  items: ChecklistItem[];
  inspections: PacInspection[];
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [itemId, setItemId] = useState('');
  const [inspectionId, setInspectionId] = useState('');
  const act = useAct(apiBase, () => {
    setOpen(false);
    setDescription('');
    setItemId('');
    setInspectionId('');
  });
  if (!open) {
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Apri una non conformità
      </button>
    );
  }
  return (
    <form
      className="card form"
      aria-labelledby="pac-new-nc"
      onSubmit={(e) => {
        e.preventDefault();
        act.mutate({
          path: `/campaigns/${campaignId}/nonconformities`,
          body: {
            description: description.trim(),
            itemId: itemId || null,
            inspectionId: inspectionId || null,
          },
        });
      }}
    >
      <h5 id="pac-new-nc">Nuova non conformità</h5>
      <label htmlFor="pac-nc-description">Cosa non è in regola</label>
      <textarea
        id="pac-nc-description"
        rows={2}
        maxLength={2000}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <label htmlFor="pac-nc-item">Voce della checklist (facoltativa)</label>
      <select id="pac-nc-item" value={itemId} onChange={(e) => setItemId(e.target.value)}>
        <option value="">Tutta la campagna</option>
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {i.ruleCode} · {i.title}
          </option>
        ))}
      </select>
      {inspections.length > 0 && (
        <>
          <label htmlFor="pac-nc-inspection">Dal controllo (facoltativo)</label>
          <select
            id="pac-nc-inspection"
            value={inspectionId}
            onChange={(e) => setInspectionId(e.target.value)}
          >
            <option value="">Nessuno</option>
            {inspections.map((i) => (
              <option key={i.id} value={i.id}>
                {italianDate(i.inspectedOn)} · {i.body}
              </option>
            ))}
          </select>
        </>
      )}
      <span className="actions">
        <button type="submit" disabled={!description.trim() || act.isPending}>
          Apri la non conformità
        </button>
        <button type="button" className="link" onClick={() => setOpen(false)}>
          Annulla
        </button>
      </span>
      {act.isError && <Problem error={act.error} />}
    </form>
  );
}

type NcStep = 'action' | 'resolve' | 'close' | 'reopen' | null;

function NonconformityCard({
  apiBase,
  nc,
  canManage,
  archive,
  people,
  inspections,
}: {
  apiBase: string;
  nc: PacNonconformity;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
  people: Array<{ id: string; label: string }>;
  inspections: PacInspection[];
}) {
  const [step, setStep] = useState<NcStep>(null);
  const act = useAct(apiBase, () => setStep(null));
  const id = `pac-nc-${nc.id}`;
  const open = nc.state === 'OPEN' || nc.state === 'IN_PROGRESS';
  const allDone = nc.actions.length > 0 && nc.actions.every((a) => a.status === 'DONE');
  const inspection = nc.inspectionId ? inspections.find((i) => i.id === nc.inspectionId) : null;
  const toggle = (s: NcStep) => setStep(step === s ? null : s);
  return (
    <article className="card" aria-labelledby={id}>
      <h5 id={id}>
        {nc.ruleCode ? `${nc.ruleCode} · ` : ''}
        {nc.description}{' '}
        <span className={`badge ${open ? 'warn' : nc.state === 'RESOLVED' ? 'ok' : 'muted'}`}>
          {nc.stateLabel}
        </span>
      </h5>
      <p className="muted">
        {nc.sourceLabel}
        {inspection ? ` (${italianDate(inspection.inspectedOn)}, ${inspection.body})` : ''} · aperta
        il {new Date(nc.openedAt).toLocaleDateString('it-IT')}
        {nc.openedBy ? ` da ${nc.openedBy}` : ''}
      </p>
      {nc.resolved && (
        <p>
          Risolta il {new Date(nc.resolved.at).toLocaleDateString('it-IT')}
          {nc.resolved.by ? `, verificata da ${nc.resolved.by}` : ''}: {nc.resolved.note}
          {nc.resolved.selfVerified && (
            <>
              {' '}
              <span className="badge warn">autoverifica</span>
            </>
          )}
        </p>
      )}
      {nc.closedReason && <p>Chiusa senza azione: {nc.closedReason}</p>}
      {nc.actions.length > 0 && (
        <ul className="plain" aria-label={`Azioni correttive di ${nc.description}`}>
          {nc.actions.map((a) => (
            <ActionRow
              key={a.id}
              apiBase={apiBase}
              action={a}
              canWork={canManage && open}
              archive={archive}
            />
          ))}
        </ul>
      )}
      {canManage && (
        <div
          className="actions"
          role="group"
          aria-label={`Lavoro sulla non conformità ${nc.description}`}
        >
          {open && (
            <>
              <button
                type="button"
                className="secondary"
                aria-pressed={step === 'action'}
                onClick={() => toggle('action')}
              >
                Aggiungi un’azione correttiva
              </button>
              <button
                type="button"
                className="secondary"
                aria-pressed={step === 'resolve'}
                disabled={!allDone}
                title={allDone ? undefined : 'Prima fai tutte le azioni correttive'}
                onClick={() => toggle('resolve')}
              >
                Risolvi…
              </button>
              <button
                type="button"
                className="link"
                aria-pressed={step === 'close'}
                onClick={() => toggle('close')}
              >
                Chiudi senza azione…
              </button>
            </>
          )}
          {!open && (
            <button
              type="button"
              className="link"
              aria-pressed={step === 'reopen'}
              onClick={() => toggle('reopen')}
            >
              Riapri…
            </button>
          )}
        </div>
      )}
      {step === 'action' && (
        <NewAction
          apiBase={apiBase}
          nonconformityId={nc.id}
          people={people}
          onDone={() => setStep(null)}
        />
      )}
      {step === 'resolve' && (
        <TextForm
          id={`${id}-resolve`}
          label="Come hai verificato che è risolta (obbligatorio)"
          button="Segna come risolta"
          pending={act.isPending}
          onSubmit={(note) =>
            act.mutate({ path: `/nonconformities/${nc.id}/resolve`, body: { note } })
          }
        />
      )}
      {step === 'close' && (
        <TextForm
          id={`${id}-close`}
          label="Perché la chiudi senza azione (obbligatorio)"
          button="Chiudi senza azione"
          pending={act.isPending}
          onSubmit={(reason) =>
            act.mutate({ path: `/nonconformities/${nc.id}/close`, body: { reason } })
          }
        />
      )}
      {step === 'reopen' && (
        <TextForm
          id={`${id}-reopen`}
          label="Perché la riapri (obbligatorio)"
          button="Riapri la non conformità"
          pending={act.isPending}
          onSubmit={(reason) =>
            act.mutate({ path: `/nonconformities/${nc.id}/reopen`, body: { reason } })
          }
        />
      )}
      {act.isError && <Problem error={act.error} />}
    </article>
  );
}

function NewAction({
  apiBase,
  nonconformityId,
  people,
  onDone,
}: {
  apiBase: string;
  nonconformityId: string;
  people: Array<{ id: string; label: string }>;
  onDone: () => void;
}) {
  const [description, setDescription] = useState('');
  const [person, setPerson] = useState('');
  const [name, setName] = useState('');
  const [dueDate, setDueDate] = useState('');
  const act = useAct(apiBase, onDone);
  const id = `pac-action-${nonconformityId}`;
  return (
    <form
      className="form"
      aria-label="Nuova azione correttiva"
      onSubmit={(e) => {
        e.preventDefault();
        act.mutate({
          path: `/nonconformities/${nonconformityId}/actions`,
          body: {
            description: description.trim(),
            dueDate,
            ...(person ? { responsibleUserId: person } : { responsibleName: name.trim() }),
          },
        });
      }}
    >
      <label htmlFor={`${id}-what`}>Che cosa va fatto</label>
      <textarea
        id={`${id}-what`}
        rows={2}
        maxLength={2000}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      {people.length > 0 && (
        <>
          <label htmlFor={`${id}-person`}>Responsabile</label>
          <select id={`${id}-person`} value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Scrivo il nome…</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </>
      )}
      {!person && (
        <>
          <label htmlFor={`${id}-name`}>
            {people.length > 0 ? 'Nome del responsabile' : 'Responsabile'}
          </label>
          <input
            id={`${id}-name`}
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </>
      )}
      <label htmlFor={`${id}-due`}>Entro quando</label>
      <input
        id={`${id}-due`}
        type="date"
        value={dueDate}
        onChange={(e) => setDueDate(e.target.value)}
      />
      <p className="muted">La data va in «Scadenze» con i soliti promemoria.</p>
      <span className="actions">
        <button
          type="submit"
          disabled={!description.trim() || !dueDate || (!person && !name.trim()) || act.isPending}
        >
          Aggiungi l’azione
        </button>
      </span>
      {act.isError && <Problem error={act.error} />}
    </form>
  );
}

function ActionRow({
  apiBase,
  action: a,
  canWork,
  archive,
}: {
  apiBase: string;
  action: PacNonconformity['actions'][number];
  canWork: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const [doing, setDoing] = useState(false);
  const [doneOn, setDoneOn] = useState(todayIso());
  const [note, setNote] = useState('');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const act = useAct(apiBase, () => setDoing(false));
  const id = `pac-done-${a.id}`;
  return (
    <li>
      {a.status === 'DONE' ? '✅' : '⬜'} {a.description}
      {a.responsible ? ` · ${a.responsible.label}` : ''} · entro il {italianDate(a.dueDate)}
      {a.late && (
        <>
          {' '}
          <span className="badge warn">in ritardo</span>
        </>
      )}
      {a.status === 'DONE' && a.doneOn && (
        <span>
          {' '}
          · fatta il {italianDate(a.doneOn)}
          {a.doneBy ? ` da ${a.doneBy}` : ''}
          {a.doneNote ? `: ${a.doneNote}` : ''}
        </span>
      )}
      <DocumentList
        documents={a.documents}
        pending={act.isPending}
        onRemove={
          canWork && a.status === 'TO_DO'
            ? (d) => act.mutate({ path: `/record-documents/${d.linkId}`, method: 'DELETE' })
            : undefined
        }
      />
      {canWork && a.status === 'TO_DO' && !doing && (
        <button type="button" className="link" onClick={() => setDoing(true)}>
          Segna come fatta…
        </button>
      )}
      {doing && (
        <form
          className="form"
          aria-label={`Azione fatta: ${a.description}`}
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate({
              path: `/corrective-actions/${a.id}/done`,
              body: { doneOn, note: note.trim() || null, documentIds },
            });
          }}
        >
          <label htmlFor={`${id}-date`}>Fatta il</label>
          <input
            id={`${id}-date`}
            type="date"
            max={todayIso()}
            value={doneOn}
            onChange={(e) => setDoneOn(e.target.value)}
          />
          <label htmlFor={`${id}-note`}>Note</label>
          <textarea
            id={`${id}-note`}
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <DocumentPicker
            id={`${id}-docs`}
            archive={archive}
            value={documentIds}
            onChange={setDocumentIds}
          />
          <span className="actions">
            <button type="submit" disabled={!doneOn || act.isPending}>
              Segna come fatta
            </button>
            <button type="button" className="link" onClick={() => setDoing(false)}>
              Annulla
            </button>
          </span>
        </form>
      )}
      {act.isError && <Problem error={act.error} />}
    </li>
  );
}
