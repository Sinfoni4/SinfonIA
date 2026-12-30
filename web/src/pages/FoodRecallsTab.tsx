import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { dayText, LOT_STATE_LABELS, LOT_UNIT_LABELS, qtyText, type FoodLot } from '../api/foodLots';
import {
  recallName,
  RECALL_CHANNEL_LABELS,
  RECALL_DESTINATION_LABELS,
  RECALL_EVENT_LABELS,
  RECALL_KIND_HINTS,
  RECALL_KIND_LABELS,
  RECALL_STATE_LABELS,
  type FoodRecallCandidate,
  type FoodRecallChannel,
  type FoodRecallDestination,
  type FoodRecallDetail,
  type FoodRecallKind,
  type FoodRecallRecipient,
  type FoodRecallStart,
  type FoodRecallState,
  type FoodRecallSummary,
} from '../api/foodRecalls';
import { dateTimeText, describeFoodSafetyError } from '../api/foodSafety';
import { useSession } from '../session/session';

import { useFoodScope } from './food-safety-scope';

import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7C-3b-1 (AGR-07): withdrawals and recalls. The person chooses the lots and confirms one by
 * one those they went into; blocks only what they confirm; records whom they told and what went to
 * the authority, and the term with its source. SinfonIA tells nobody and invents no term.
 */

const orNull = (v: string) => v.trim() || null;
const romeToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const DESTINATIONS = Object.entries(RECALL_DESTINATION_LABELS) as Array<
  [FoodRecallDestination, string]
>;
const CHANNELS = Object.entries(RECALL_CHANNEL_LABELS) as Array<[FoodRecallChannel, string]>;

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

function DocPicker({
  archive,
  value,
  onChange,
}: {
  archive: ArchiveDocument[] | null;
  value: string;
  onChange: (v: string) => void;
}) {
  if (archive === null) return null;
  return (
    <label>
      Documento (dall’archivio, facoltativo)
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— nessuno —</option>
        {archive.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </label>
  );
}

const partner = (name: string | null, vat: string | null) =>
  `${name ?? '—'}${vat ? ` (P.IVA/CF ${vat})` : ''}`;

// --- the list --------------------------------------------------------------------------------------

export function RecallsTab({
  archive,
  start,
  onStarted,
}: {
  archive: ArchiveDocument[] | null;
  /** Lots (and the lot of a supplier) to open a recall from, chosen elsewhere. */
  start: FoodRecallStart | null;
  onStarted: () => void;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const [state, setState] = useState<'' | FoodRecallState>('');
  const [opening, setOpening] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const recalls = useQuery({
    queryKey: ['food-safety', base, 'recalls', state],
    queryFn: () =>
      api<FoodRecallSummary[]>(
        `${base}/recalls${state ? `?${new URLSearchParams({ state })}` : ''}`,
      ),
    retry: false,
  });

  if (openId) {
    return <RecallDetailView id={openId} archive={archive} onBack={() => setOpenId(null)} />;
  }
  if (canManage && (opening || start)) {
    return (
      <OpenRecallForm
        start={start}
        onDone={(id) => {
          setOpening(false);
          onStarted();
          if (id) setOpenId(id);
        }}
      />
    );
  }
  return (
    <section>
      <h2>Ritiri e richiami</h2>
      <p className="muted">
        Ritiro: il prodotto non è ancora arrivato al consumatore. Richiamo: è già arrivato. SinfonIA
        non avvisa clienti né autorità e non propone termini di legge: registri tu chi hai avvisato,
        la comunicazione inviata e il termine con la sua fonte.
      </p>
      <div className="actions">
        <label>
          Stato
          <select value={state} onChange={(e) => setState(e.target.value as '' | FoodRecallState)}>
            <option value="">Tutti</option>
            <option value="OPEN">Aperti</option>
            <option value="CLOSED">Chiusi</option>
          </select>
        </label>
        {canManage && (
          <button type="button" onClick={() => setOpening(true)}>
            Apri un ritiro o richiamo
          </button>
        )}
      </div>
      {recalls.isError && <Problem error={recalls.error} />}
      {recalls.data?.length === 0 && <p className="muted">Nessun ritiro o richiamo.</p>}
      {recalls.data && recalls.data.length > 0 && (
        <table>
          <caption>Ritiri e richiami</caption>
          <thead>
            <tr>
              <th>Numero</th>
              <th>Motivo</th>
              <th>Lotti</th>
              <th>Aperto il</th>
              <th>Da avvisare</th>
              <th>Autorità</th>
              <th>Stato</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {recalls.data.map((r) => (
              <tr key={r.id}>
                <td>{recallName(r)}</td>
                <td>{r.reason}</td>
                <td>{r.lots.map((l) => l.code).join(', ')}</td>
                <td>{dateTimeText(r.openedAt)}</td>
                <td>{r.state === 'OPEN' ? r.toNotify : '—'}</td>
                <td>{r.authoritySent ? 'Comunicata' : 'Non registrata'}</td>
                <td>{RECALL_STATE_LABELS[r.state]}</td>
                <td>
                  <button type="button" className="secondary" onClick={() => setOpenId(r.id)}>
                    Apri
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// --- opening ---------------------------------------------------------------------------------------

/** The lots proposed forward, each to confirm, and the active ones to block (ticked, confirmable). */
function Proposals({
  candidates,
  included,
  setIncluded,
}: {
  candidates: FoodRecallCandidate[];
  included: Set<string>;
  setIncluded: (s: Set<string>) => void;
}) {
  if (candidates.length === 0) return null;
  return (
    <fieldset>
      <legend>Lotti in cui sono entrati (da confermare uno per uno)</legend>
      {candidates.map((c) => (
        <label key={c.lot.id} className="checkbox">
          <input
            type="checkbox"
            checked={included.has(c.lot.id)}
            onChange={(e) => {
              const next = new Set(included);
              if (e.target.checked) next.add(c.lot.id);
              else next.delete(c.lot.id);
              setIncluded(next);
            }}
          />{' '}
          {c.lot.code} · {c.lot.product} · {LOT_STATE_LABELS[c.lot.state]} (fatto con {c.via.code})
        </label>
      ))}
    </fieldset>
  );
}

function OpenRecallForm({
  start,
  onDone,
}: {
  start: FoodRecallStart | null;
  onDone: (id: string | null) => void;
}) {
  const { base } = useFoodScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [kind, setKind] = useState<FoodRecallKind | ''>('');
  const [reason, setReason] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set(start?.lotIds ?? []));
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [unblocked, setUnblocked] = useState<Set<string>>(new Set());
  const lots = useQuery({
    queryKey: ['food-safety', base, 'lots', 'all'],
    queryFn: () => api<FoodLot[]>(`${base}/lots`),
    retry: false,
  });
  const chosenIds = [...chosen].sort();
  const candidates = useQuery({
    queryKey: ['food-safety', base, 'recall-candidates', chosenIds.join(',')],
    queryFn: () =>
      api<FoodRecallCandidate[]>(
        `${base}/recalls/candidates?${new URLSearchParams({ lotIds: chosenIds.join(',') })}`,
      ),
    enabled: chosenIds.length > 0,
    retry: false,
  });
  const proposed = (candidates.data ?? []).filter((c) => !chosen.has(c.lot.id));
  const viaOf = new Map(proposed.map((c) => [c.lot.id, c.via.id]));
  const all = [...chosen, ...[...included].filter((id) => viaOf.has(id))];
  const stateOf = new Map<string, { code: string; state: string }>([
    ...(lots.data ?? []).map((l) => [l.id, { code: l.code, state: l.state }] as const),
    ...proposed.map((c) => [c.lot.id, { code: c.lot.code, state: c.lot.state }] as const),
  ]);
  const activeOnes = all.filter((id) => stateOf.get(id)?.state === 'ACTIVE');
  const open = useMutation({
    mutationFn: () =>
      api<{ id: string; blocked: number }>(`${base}/recalls`, {
        method: 'POST',
        body: {
          kind,
          reason,
          lots: all.map((lotId) => ({ lotId, viaLotId: viaOf.get(lotId) ?? null })),
          blockLotIds: activeOnes.filter((id) => !unblocked.has(id)),
          supplierLot: start?.supplierLot ?? null,
          supplierVat: start?.supplierVat ?? null,
        },
      }),
    onSuccess: async (r) => {
      await refresh();
      onDone(r.id);
    },
  });
  return (
    <form
      aria-label="Apri un ritiro o richiamo"
      onSubmit={(e) => {
        e.preventDefault();
        open.mutate();
      }}
    >
      <h2>Apri un ritiro o richiamo</h2>
      {start?.supplierLot && (
        <p className="muted">
          Dal lotto del fornitore {start.supplierLot}
          {start.supplierVat ? ` (P.IVA/CF ${start.supplierVat})` : ''}.
        </p>
      )}
      <fieldset>
        <legend>Tipo</legend>
        {(['WITHDRAWAL', 'RECALL'] as const).map((k) => (
          <label key={k} className="checkbox">
            <input
              type="radio"
              name="recall-kind"
              checked={kind === k}
              onChange={() => setKind(k)}
              required
            />{' '}
            {RECALL_KIND_LABELS[k]}: {RECALL_KIND_HINTS[k]}
          </label>
        ))}
      </fieldset>
      <label>
        Motivo
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </label>
      <fieldset>
        <legend>Lotti</legend>
        {lots.isError && <Problem error={lots.error} />}
        {lots.data?.map((l) => (
          <label key={l.id} className="checkbox">
            <input
              type="checkbox"
              checked={chosen.has(l.id)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(l.id);
                else next.delete(l.id);
                setChosen(next);
              }}
            />{' '}
            {l.code} · {l.product} · prodotto il {dayText(l.producedOn)} ·{' '}
            {LOT_STATE_LABELS[l.state]}
          </label>
        ))}
      </fieldset>
      {candidates.isError && <Problem error={candidates.error} />}
      <Proposals candidates={proposed} included={included} setIncluded={setIncluded} />
      {activeOnes.length > 0 && (
        <fieldset>
          <legend>Blocca i lotti attivi (non escono più finché non li sblocchi)</legend>
          {activeOnes.map((id) => (
            <label key={id} className="checkbox">
              <input
                type="checkbox"
                checked={!unblocked.has(id)}
                onChange={(e) => {
                  const next = new Set(unblocked);
                  if (e.target.checked) next.delete(id);
                  else next.add(id);
                  setUnblocked(next);
                }}
              />{' '}
              Blocca {stateOf.get(id)?.code}
            </label>
          ))}
        </fieldset>
      )}
      {open.isError && <Problem error={open.error} />}
      <div className="actions">
        <button
          type="submit"
          disabled={!kind || reason.trim().length < 2 || all.length === 0 || open.isPending}
        >
          Apri
        </button>
        <button type="button" className="secondary" onClick={() => onDone(null)}>
          Annulla
        </button>
      </div>
    </form>
  );
}

// --- the detail ------------------------------------------------------------------------------------

type NoticeForm = {
  customerName: string;
  customerVat: string;
  notifiedOn: string;
  notifiedBy: string;
  channel: '' | FoodRecallChannel;
  documentId: string;
  notes: string;
};
const emptyNotice = (r?: FoodRecallRecipient): NoticeForm => ({
  customerName: r?.customerName ?? '',
  customerVat: r?.customerVat ?? '',
  notifiedOn: romeToday(),
  notifiedBy: '',
  channel: '',
  documentId: '',
  notes: '',
});

type AuthorityForm = {
  authority: string;
  sentOn: string;
  sentBy: string;
  documentId: string;
  notes: string;
};
const emptyAuthority = (): AuthorityForm => ({
  authority: '',
  sentOn: romeToday(),
  sentBy: '',
  documentId: '',
  notes: '',
});

type VoidKind = 'lot' | 'notice' | 'authority';
const VOID_PATHS: Record<VoidKind, string> = {
  lot: 'recall-lots',
  notice: 'recall-notices',
  authority: 'recall-authorities',
};

function RecallDetailView({
  id,
  archive,
  onBack,
}: {
  id: string;
  archive: ArchiveDocument[] | null;
  onBack: () => void;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [telling, setTelling] = useState<{ kind: 'CUSTOMER' | 'PUBLIC'; key: string } | null>(null);
  const [notice, setNotice] = useState<NoticeForm>(emptyNotice);
  const [sending, setSending] = useState(false);
  const [authority, setAuthority] = useState<AuthorityForm>(emptyAuthority);
  const [term, setTerm] = useState<{ deadlineOn: string; source: string } | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [closing, setClosing] = useState(false);
  const [close, setClose] = useState<{
    outcome: string;
    destination: '' | FoodRecallDestination;
    destinationNotes: string;
  }>({ outcome: '', destination: '', destinationNotes: '' });
  const [voiding, setVoiding] = useState<{ kind: VoidKind; id: string } | null>(null);
  const [reason, setReason] = useState('');
  const [blockToo, setBlockToo] = useState<Set<string>>(new Set());
  const [closedWith, setClosedWith] = useState<string[]>([]);
  const recall = useQuery({
    queryKey: ['food-safety', base, 'recall', id],
    queryFn: () => api<FoodRecallDetail>(`${base}/recalls/${id}`),
    retry: false,
  });
  const done = async () => {
    setTelling(null);
    setSending(false);
    setTerm(null);
    setEscalating(false);
    setVoiding(null);
    setReason('');
    await refresh();
  };
  const post = (path: string, body: object, method: 'POST' | 'PUT' = 'POST') =>
    api(`${base}/${path}`, { method, body });
  const addLot = useMutation({
    mutationFn: (c: FoodRecallCandidate) =>
      post(`recalls/${id}/lots`, {
        lots: [{ lotId: c.lot.id, viaLotId: c.via.id }],
        blockLotIds: blockToo.has(c.lot.id) ? [c.lot.id] : [],
      }),
    onSuccess: done,
  });
  const block = useMutation({
    mutationFn: (lotId: string) => post(`recalls/${id}/block`, { lotIds: [lotId] }),
    onSuccess: done,
  });
  const tell = useMutation({
    mutationFn: () =>
      post(`recalls/${id}/notices`, {
        kind: telling?.kind,
        customerName: telling?.kind === 'CUSTOMER' ? notice.customerName : null,
        customerVat: telling?.kind === 'CUSTOMER' ? orNull(notice.customerVat) : null,
        notifiedOn: notice.notifiedOn,
        notifiedBy: notice.notifiedBy,
        channel: telling?.kind === 'CUSTOMER' ? notice.channel || null : null,
        documentId: notice.documentId || null,
        notes: orNull(notice.notes),
      }),
    onSuccess: done,
  });
  const send = useMutation({
    mutationFn: () =>
      post(`recalls/${id}/authorities`, {
        authority: authority.authority,
        sentOn: authority.sentOn,
        sentBy: authority.sentBy,
        documentId: authority.documentId || null,
        notes: orNull(authority.notes),
      }),
    onSuccess: async () => {
      setAuthority(emptyAuthority());
      await done();
    },
  });
  const setDeadline = useMutation({
    mutationFn: () => post(`recalls/${id}/deadline`, term ?? {}, 'PUT'),
    onSuccess: done,
  });
  const escalate = useMutation({
    mutationFn: () => post(`recalls/${id}/escalate`, { reason }),
    onSuccess: done,
  });
  const voidOne = useMutation({
    mutationFn: () =>
      post(`${VOID_PATHS[voiding?.kind ?? 'lot']}/${voiding?.id ?? ''}/void`, { reason }),
    onSuccess: done,
  });
  const closeIt = useMutation({
    mutationFn: () =>
      api<{ warnings: string[] }>(`${base}/recalls/${id}/close`, {
        method: 'POST',
        body: {
          outcome: close.outcome,
          destination: close.destination,
          destinationNotes: orNull(close.destinationNotes),
        },
      }),
    onSuccess: async (r) => {
      setClosing(false);
      setClosedWith(r.warnings);
      await refresh();
    },
  });

  const back = (
    <button type="button" className="secondary" onClick={onBack}>
      ← Tutti i ritiri e richiami
    </button>
  );
  if (recall.isError) {
    return (
      <section>
        {back}
        <Problem error={recall.error} />
      </section>
    );
  }
  if (!recall.data) return <p className="muted">Caricamento…</p>;
  const r = recall.data;
  const open = r.state === 'OPEN';
  const write = canManage && open;
  const failure = [addLot, block, tell, send, setDeadline, escalate, voidOne, closeIt].find(
    (m) => m.isError,
  )?.error;
  const voidBox = (kind: VoidKind, rowId: string) =>
    voiding?.kind === kind && voiding.id === rowId ? (
      <span className="actions confirm">
        <label>
          Motivo dell’annullamento
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
        </label>
        <button
          type="button"
          disabled={reason.trim().length < 2 || voidOne.isPending}
          onClick={() => voidOne.mutate()}
        >
          Annulla la riga
        </button>
        <button type="button" className="secondary" onClick={() => setVoiding(null)}>
          Lascia
        </button>
      </span>
    ) : write ? (
      <>
        {' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            setReason('');
            setVoiding({ kind, id: rowId });
          }}
        >
          Annulla
        </button>
      </>
    ) : null;
  const voided = (v: { voidedAt: string | null; voidReason: string | null }) =>
    v.voidedAt ? (
      <em>
        {' '}
        — annullata il {dateTimeText(v.voidedAt)}: {v.voidReason}
      </em>
    ) : null;
  const byText = (by: string | null) => (by ? ` (${by})` : '');

  return (
    <section aria-label={recallName(r)}>
      {back}
      <h2>
        {recallName(r)} · {RECALL_STATE_LABELS[r.state]}
      </h2>
      <p>
        {r.reason}
        <br />
        <span className="muted">
          Aperto il {dateTimeText(r.openedAt)}
          {byText(r.openedBy)}
          {r.supplierLot
            ? ` · dal lotto del fornitore ${r.supplierLot}${r.supplierVat ? ` (P.IVA/CF ${r.supplierVat})` : ''}`
            : ''}
        </span>
      </p>
      {r.warnings.map((w) => (
        <p key={w} className="error" role="note">
          {w}
        </p>
      ))}
      {closedWith.length > 0 && (
        <p className="error" role="note">
          Chiuso con: {closedWith.join('; ')}
        </p>
      )}
      {failure !== undefined && <Problem error={failure} />}

      {write && r.kind === 'WITHDRAWAL' && (
        <div className="actions">
          {escalating ? (
            <span className="actions confirm">
              <label>
                Perché diventa un richiamo
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={2000}
                />
              </label>
              <button
                type="button"
                disabled={reason.trim().length < 2 || escalate.isPending}
                onClick={() => escalate.mutate()}
              >
                Diventa richiamo
              </button>
              <button type="button" className="secondary" onClick={() => setEscalating(false)}>
                Lascia
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setReason('');
                setEscalating(true);
              }}
            >
              Il prodotto è arrivato ai consumatori: diventa richiamo
            </button>
          )}
        </div>
      )}

      <h3>Lotti</h3>
      <ul>
        {r.lotRows.map((l) => (
          <li key={l.id}>
            {l.lot.code} · {l.lot.product} · <strong>{LOT_STATE_LABELS[l.lot.state]}</strong>
            {l.via ? ` · fatto con ${l.via.code}` : ''}
            {byText(l.by)}
            {voided(l)}
            {!l.voidedAt && write && l.lot.state === 'ACTIVE' && (
              <>
                {' '}
                <button
                  type="button"
                  disabled={block.isPending}
                  onClick={() => block.mutate(l.lot.id)}
                >
                  Blocca
                </button>
              </>
            )}
            {!l.voidedAt && voidBox('lot', l.id)}
          </li>
        ))}
      </ul>
      {write && r.proposed.length > 0 && (
        <>
          <h4>Lotti in cui sono entrati: da confermare uno per uno</h4>
          <ul>
            {r.proposed.map((c) => (
              <li key={c.lot.id}>
                {c.lot.code} · {c.lot.product} · {LOT_STATE_LABELS[c.lot.state]} (fatto con{' '}
                {c.via.code}){' '}
                {c.lot.state === 'ACTIVE' && (
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={blockToo.has(c.lot.id)}
                      onChange={(e) => {
                        const next = new Set(blockToo);
                        if (e.target.checked) next.add(c.lot.id);
                        else next.delete(c.lot.id);
                        setBlockToo(next);
                      }}
                    />{' '}
                    e bloccalo
                  </label>
                )}{' '}
                <button type="button" disabled={addLot.isPending} onClick={() => addLot.mutate(c)}>
                  Aggiungi al {RECALL_KIND_LABELS[r.kind].toLowerCase()}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Chi avvisare</h3>
      <p className="muted">
        Dalle uscite dei lotti. SinfonIA non avvisa nessuno: segna chi hai avvisato, quando e come.
      </p>
      {r.recipients.length === 0 && <p className="muted">Nessuna uscita registrata.</p>}
      <ul>
        {r.recipients.map((x) => (
          <li key={x.key}>
            <strong>
              {x.kind === 'PUBLIC'
                ? 'Vendita diretta: avviso al pubblico'
                : partner(x.customerName, x.customerVat)}
            </strong>{' '}
            ·{' '}
            {x.shipments
              .map(
                (s) =>
                  `${s.lotCode} il ${dayText(s.shippedOn)}, ${qtyText(s.quantity)} ${LOT_UNIT_LABELS[s.unit]}`,
              )
              .join('; ')}{' '}
            · {x.noticeIds.length > 0 ? 'avvisato' : <em>da avvisare</em>}
            {write && x.noticeIds.length === 0 && telling?.key !== x.key && (
              <>
                {' '}
                <button
                  type="button"
                  onClick={() => {
                    setNotice(emptyNotice(x));
                    setTelling({ kind: x.kind, key: x.key });
                  }}
                >
                  {x.kind === 'PUBLIC' ? 'Segna l’avviso esposto' : 'Segna avvisato'}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {write && telling === null && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setNotice(emptyNotice());
            setTelling({ kind: 'CUSTOMER', key: '' });
          }}
        >
          Segna un altro cliente avvisato
        </button>
      )}
      {write && telling && (
        <form
          aria-label="Registra un avviso"
          onSubmit={(e) => {
            e.preventDefault();
            tell.mutate();
          }}
        >
          {telling.kind === 'CUSTOMER' && (
            <div className="actions">
              <label>
                Cliente
                <input
                  value={notice.customerName}
                  onChange={(e) => setNotice({ ...notice, customerName: e.target.value })}
                  maxLength={200}
                  required
                />
              </label>
              <label>
                P.IVA o CF (facoltativa)
                <input
                  value={notice.customerVat}
                  onChange={(e) => setNotice({ ...notice, customerVat: e.target.value })}
                  maxLength={20}
                />
              </label>
              <label>
                Come
                <select
                  value={notice.channel}
                  onChange={(e) =>
                    setNotice({ ...notice, channel: e.target.value as '' | FoodRecallChannel })
                  }
                  required
                >
                  <option value="">— scegli —</option>
                  {CHANNELS.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="actions">
            <label>
              {telling.kind === 'PUBLIC' ? 'Esposto il' : 'Avvisato il'}
              <input
                type="date"
                value={notice.notifiedOn}
                max={romeToday()}
                onChange={(e) => setNotice({ ...notice, notifiedOn: e.target.value })}
                required
              />
            </label>
            <label>
              {telling.kind === 'PUBLIC' ? 'Esposto da' : 'Avvisato da'}
              <input
                value={notice.notifiedBy}
                onChange={(e) => setNotice({ ...notice, notifiedBy: e.target.value })}
                maxLength={200}
                required
              />
            </label>
          </div>
          <DocPicker
            archive={archive}
            value={notice.documentId}
            onChange={(v) => setNotice({ ...notice, documentId: v })}
          />
          <label>
            Note (facoltative)
            <input
              value={notice.notes}
              onChange={(e) => setNotice({ ...notice, notes: e.target.value })}
              maxLength={2000}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={tell.isPending}>
              Registra
            </button>
            <button type="button" className="secondary" onClick={() => setTelling(null)}>
              Lascia
            </button>
          </div>
        </form>
      )}
      {r.notices.length > 0 && (
        <>
          <h4>Avvisi registrati</h4>
          <ul>
            {r.notices.map((n) => (
              <li key={n.id}>
                {n.kind === 'PUBLIC'
                  ? `Avviso al pubblico esposto il ${dayText(n.notifiedOn)} da ${n.notifiedBy}`
                  : `${partner(n.customerName, n.customerVat)} avvisato il ${dayText(n.notifiedOn)} da ${n.notifiedBy}${n.channel ? ` (${RECALL_CHANNEL_LABELS[n.channel]})` : ''}`}
                {n.document ? ` · ${n.document.title ?? 'documento riservato'}` : ''}
                {n.notes ? ` · ${n.notes}` : ''}
                {byText(n.by)}
                {voided(n)}
                {!n.voidedAt && voidBox('notice', n.id)}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Comunicazione all’autorità</h3>
      <p className="muted">
        SinfonIA non indica autorità né indirizzi e non invia nulla: registra qui cosa hai inviato.
      </p>
      {r.deadline && (
        <p>
          Promemoria in Scadenze:{' '}
          {r.deadlineOn
            ? `termine ${dayText(r.deadlineOn)} (fonte: ${r.deadlineSource})`
            : 'termine da verificare'}{' '}
          · {r.deadline.status === 'OPEN' ? 'aperto' : 'chiuso'}
        </p>
      )}
      {write && term === null && (
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setTerm({ deadlineOn: r.deadlineOn ?? '', source: r.deadlineSource ?? '' })
          }
        >
          {r.deadlineOn ? 'Correggi il termine' : 'Scrivi il termine e la sua fonte'}
        </button>
      )}
      {write && term && (
        <div className="actions confirm">
          <label>
            Termine
            <input
              type="date"
              value={term.deadlineOn}
              onChange={(e) => setTerm({ ...term, deadlineOn: e.target.value })}
            />
          </label>
          <label>
            Fonte (norma, richiesta dell’autorità…)
            <input
              value={term.source}
              onChange={(e) => setTerm({ ...term, source: e.target.value })}
              maxLength={500}
            />
          </label>
          <button
            type="button"
            disabled={!term.deadlineOn || term.source.trim().length < 2 || setDeadline.isPending}
            onClick={() => setDeadline.mutate()}
          >
            Salva il termine
          </button>
          <button type="button" className="secondary" onClick={() => setTerm(null)}>
            Lascia
          </button>
        </div>
      )}
      <ul>
        {r.authorities.map((a) => (
          <li key={a.id}>
            {a.authority} · inviata il {dayText(a.sentOn)} da {a.sentBy}
            {a.document ? ` · ${a.document.title ?? 'documento riservato'}` : ''}
            {a.notes ? ` · ${a.notes}` : ''}
            {byText(a.by)}
            {voided(a)}
            {!a.voidedAt && voidBox('authority', a.id)}
          </li>
        ))}
      </ul>
      {write && !sending && (
        <button type="button" onClick={() => setSending(true)}>
          Registra la comunicazione inviata
        </button>
      )}
      {write && sending && (
        <form
          aria-label="Registra la comunicazione all’autorità"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate();
          }}
        >
          <div className="actions">
            <label>
              Autorità
              <input
                value={authority.authority}
                onChange={(e) => setAuthority({ ...authority, authority: e.target.value })}
                maxLength={300}
                required
              />
            </label>
            <label>
              Inviata il
              <input
                type="date"
                value={authority.sentOn}
                max={romeToday()}
                onChange={(e) => setAuthority({ ...authority, sentOn: e.target.value })}
                required
              />
            </label>
            <label>
              Inviata da
              <input
                value={authority.sentBy}
                onChange={(e) => setAuthority({ ...authority, sentBy: e.target.value })}
                maxLength={200}
                required
              />
            </label>
          </div>
          <DocPicker
            archive={archive}
            value={authority.documentId}
            onChange={(v) => setAuthority({ ...authority, documentId: v })}
          />
          <label>
            Note (facoltative)
            <input
              value={authority.notes}
              onChange={(e) => setAuthority({ ...authority, notes: e.target.value })}
              maxLength={2000}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={send.isPending}>
              Registra
            </button>
            <button type="button" className="secondary" onClick={() => setSending(false)}>
              Lascia
            </button>
          </div>
        </form>
      )}

      {!open && (
        <>
          <h3>Chiusura</h3>
          <p>
            Chiuso il {r.closedAt ? dateTimeText(r.closedAt) : '—'}
            {byText(r.closedBy)} · Esito: {r.outcome} · Prodotto:{' '}
            {r.destination ? RECALL_DESTINATION_LABELS[r.destination] : '—'}
            {r.destinationNotes ? ` (${r.destinationNotes})` : ''}
          </p>
        </>
      )}
      {write && !closing && (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setClosing(true)}>
            Chiudi il {RECALL_KIND_LABELS[r.kind].toLowerCase()}
          </button>
        </div>
      )}
      {write && closing && (
        <form
          aria-label="Chiudi"
          onSubmit={(e) => {
            e.preventDefault();
            closeIt.mutate();
          }}
        >
          <label>
            Esito
            <textarea
              value={close.outcome}
              onChange={(e) => setClose({ ...close, outcome: e.target.value })}
              maxLength={2000}
            />
          </label>
          <label>
            Dove è andato il prodotto rientrato
            <select
              value={close.destination}
              onChange={(e) =>
                setClose({ ...close, destination: e.target.value as '' | FoodRecallDestination })
              }
              required
            >
              <option value="">— scegli —</option>
              {DESTINATIONS.map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note sulla destinazione{close.destination === 'OTHER' ? '' : ' (facoltative)'}
            <input
              value={close.destinationNotes}
              onChange={(e) => setClose({ ...close, destinationNotes: e.target.value })}
              maxLength={2000}
            />
          </label>
          {r.warnings.length > 0 && (
            <p className="muted">Puoi chiudere anche così: gli avvisi restano nella storia.</p>
          )}
          <div className="actions">
            <button
              type="submit"
              disabled={close.outcome.trim().length < 2 || !close.destination || closeIt.isPending}
            >
              Chiudi
            </button>
            <button type="button" className="secondary" onClick={() => setClosing(false)}>
              Lascia
            </button>
          </div>
        </form>
      )}

      <h3>Storia</h3>
      <ul>
        {r.events.map((e) => (
          <li key={e.id}>
            {dateTimeText(e.createdAt)} · {RECALL_EVENT_LABELS[e.eventType] ?? e.eventType}
            {e.note ? `: ${e.note}` : ''}
            {byText(e.by)}
          </li>
        ))}
      </ul>
    </section>
  );
}
