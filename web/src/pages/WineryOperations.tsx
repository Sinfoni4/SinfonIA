import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { ApiError } from '../api/client';
import { italianDate } from '../api/land';
import {
  DOCUMENT_TYPE_LABELS,
  litersText,
  OPERATION_KIND_LABELS,
  type WineDirection,
  type WineDocumentType,
  type WineOperation,
  type WineOperationKind,
  type Winery,
  type WineryLedger,
  type WineryOverview,
} from '../api/winery';
import { useSession } from '../session/session';

import { orNull, Problem, useWineryRefresh, useWineryScope, Warnings } from './winery-scope';

import type { ArchiveDocument } from '../api/documents';

/**
 * Fase 7D-2a (AGR-04): the operations of the cellar register in liters and the balances replayed
 * from them. An operation never changes: it is voided whole with a reason. The warnings stop the
 * saving until the person reads them and saves anyway.
 */

const KINDS = Object.keys(OPERATION_KIND_LABELS) as WineOperationKind[];
const WITH_DOCUMENT: readonly WineOperationKind[] = ['PURCHASE_IN', 'EXIT'];

const todayInRome = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

type Filters = { from: string; to: string; vesselId: string; kind: string };

export function useLedger(wineryId: string, filters?: Filters) {
  const { base } = useWineryScope();
  const { api } = useSession();
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filters ?? {})) if (v) query.set(k, v);
  const qs = query.toString();
  return useQuery({
    queryKey: ['winery', base, 'ledger', wineryId, qs],
    queryFn: () => api<WineryLedger>(`${base}/wineries/${wineryId}/ledger${qs ? `?${qs}` : ''}`),
  });
}

function useArchive(enabled: boolean) {
  const { base, archive } = useWineryScope();
  const { api } = useSession();
  return useQuery({
    queryKey: ['winery', base, 'documents', archive],
    queryFn: () => api<{ items: ArchiveDocument[] }>(`${archive ?? ''}?state=active&limit=100`),
    enabled: enabled && archive !== null,
    retry: false,
  });
}

function MovementLine({ m }: { m: WineOperation['movements'][number] }) {
  const where = m.vesselId ? `vaso ${m.vesselCode ?? '?'}` : 'confezionato';
  return (
    <li>
      {m.direction === 'IN' ? '+' : '−'} {litersText(m.liters)}{' '}
      {m.direction === 'IN' ? 'nel' : 'dal'} {where} · {m.productName}
    </li>
  );
}

function OperationItem({
  op,
  vesselCodes,
  onVoided,
}: {
  op: WineOperation;
  vesselCodes: Map<string, string>;
  /** The register changed: what an earlier saving warned about may be out of date. */
  onVoided: () => void;
}) {
  const { base, canManage, docLink } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [after, setAfter] = useState<string[]>([]);
  const voidIt = useMutation({
    mutationFn: () =>
      api<{ id: string; warnings: string[] }>(`${base}/operations/${op.id}/void`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: async (res) => {
      setVoiding(false);
      setAfter(res.warnings);
      onVoided();
      await refresh();
    },
  });
  return (
    <li>
      <strong>
        Op. {op.number}/{op.year}
      </strong>{' '}
      · {italianDate(op.occurredOn)} · {OPERATION_KIND_LABELS[op.kind]}
      {op.voidedAt && (
        <>
          {' '}
          <span className="badge">Annullata</span>
        </>
      )}
      {op.viaDelegation && <span className="muted"> · tramite delega</span>}
      {op.movements.length > 0 && (
        <ul>
          {op.movements.map((m, i) => (
            <MovementLine key={i} m={m} />
          ))}
        </ul>
      )}
      {op.practiceSubstance && (
        <div>
          Pratica sul vaso{' '}
          {op.practiceVesselId ? (vesselCodes.get(op.practiceVesselId) ?? '?') : '—'}:{' '}
          {op.practiceSubstance}
          {op.practiceQuantity ? ` (${op.practiceQuantity})` : ''}
        </div>
      )}
      {(op.counterpartyName || op.documentType) && (
        <div className="muted">
          {op.counterpartyName}
          {op.counterpartyVat ? ` · P. IVA ${op.counterpartyVat}` : ''}
          {op.documentType ? ` · ${DOCUMENT_TYPE_LABELS[op.documentType]}` : ''}
          {op.documentNumber ? ` n. ${op.documentNumber}` : ''}
          {op.documentId && (
            <>
              {' · '}
              <Link to={docLink(op.documentId)}>documento</Link>
            </>
          )}
        </div>
      )}
      {op.reason && <div className="muted">Motivo: {op.reason}</div>}
      {op.notes && <div className="muted">{op.notes}</div>}
      {op.recordedOn && (
        <div className="muted">
          Registrata il {italianDate(op.recordedOn)} per il {italianDate(op.occurredOn)}
        </div>
      )}
      {op.voidedAt && <div className="muted">Motivo dell’annullamento: {op.voidReason}</div>}
      <Warnings items={op.warnings} />
      {op.acceptedWarnings.length > 0 && (
        <details>
          <summary>Avvisi accettati al salvataggio ({op.acceptedWarnings.length})</summary>
          <Warnings items={op.acceptedWarnings} />
        </details>
      )}
      <Warnings items={after} />
      {canManage && !op.voidedAt && !voiding && (
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setVoiding(true);
              setReason('');
            }}
          >
            Annulla l’operazione
          </button>
        </div>
      )}
      {voiding && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            voidIt.mutate();
          }}
        >
          <label>
            Motivo dell’annullamento
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              maxLength={500}
            />
          </label>
          {voidIt.isError && <Problem error={voidIt.error} />}
          <div className="actions">
            <button type="submit" disabled={voidIt.isPending}>
              Annulla l’operazione
            </button>
            <button type="button" className="secondary" onClick={() => setVoiding(false)}>
              Lascia
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

type Source = { vesselId: string; liters: string };

type Draft = {
  kind: WineOperationKind;
  occurredOn: string;
  vesselId: string;
  productId: string;
  liters: string;
  fromVesselId: string;
  toVesselId: string;
  sources: Source[];
  practiceDirection: '' | WineDirection;
  practiceSubstance: string;
  practiceQuantity: string;
  counterpartyName: string;
  counterpartyVat: string;
  documentType: '' | WineDocumentType;
  documentNumber: string;
  documentId: string;
  reason: string;
  notes: string;
};

const emptyDraft = (): Draft => ({
  kind: 'PURCHASE_IN',
  occurredOn: todayInRome(),
  vesselId: '',
  productId: '',
  liters: '',
  fromVesselId: '',
  toVesselId: '',
  sources: [
    { vesselId: '', liters: '' },
    { vesselId: '', liters: '' },
  ],
  practiceDirection: '',
  practiceSubstance: '',
  practiceQuantity: '',
  counterpartyName: '',
  counterpartyVat: '',
  documentType: '',
  documentNumber: '',
  documentId: '',
  reason: '',
  notes: '',
});

function bodyOf(d: Draft, acceptWarnings: boolean) {
  const common = { kind: d.kind, occurredOn: d.occurredOn, notes: orNull(d.notes), acceptWarnings };
  const document = {
    counterpartyName: orNull(d.counterpartyName),
    counterpartyVat: orNull(d.counterpartyVat),
    documentType: d.documentType || null,
    documentNumber: orNull(d.documentNumber),
    documentId: d.documentId || null,
  };
  switch (d.kind) {
    case 'PURCHASE_IN':
    case 'EXIT':
      return {
        ...common,
        ...document,
        vesselId: d.vesselId || null,
        productId: d.productId || null,
        liters: d.liters,
      };
    case 'LOSS':
      return {
        ...common,
        vesselId: d.vesselId || null,
        productId: d.productId || null,
        liters: d.liters,
        reason: orNull(d.reason),
      };
    case 'TRANSFER':
      return {
        ...common,
        fromVesselId: d.fromVesselId || null,
        toVesselId: d.toVesselId || null,
        productId: d.productId || null,
        liters: d.liters,
      };
    case 'BLEND':
      return {
        ...common,
        sources: d.sources.filter((s) => s.vesselId),
        toVesselId: d.toVesselId || null,
        productId: d.productId || null,
      };
    case 'PRACTICE':
      return {
        ...common,
        vesselId: d.vesselId || null,
        practiceSubstance: orNull(d.practiceSubstance),
        practiceQuantity: orNull(d.practiceQuantity),
        practiceDirection: d.practiceDirection || null,
        liters: d.practiceDirection ? d.liters : null,
      };
  }
}

function OperationForm({
  winery,
  data,
  onDone,
}: {
  winery: Winery;
  data: WineryOverview;
  onDone: (warnings: string[]) => void;
}) {
  const { base, archive } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [d, setD] = useState<Draft>(emptyDraft);
  const [warnings, setWarnings] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const documents = useArchive(WITH_DOCUMENT.includes(d.kind));
  const vessels = winery.vessels.filter((v) => !v.retiredAt);
  const products = data.products.filter((p) => !p.archivedAt && p.category !== 'GRAPES');
  const save = useMutation({
    mutationFn: () =>
      api<{ id: string; warnings: string[] }>(`${base}/wineries/${winery.id}/operations`, {
        method: 'POST',
        body: bodyOf(d, warnings !== null && accepted),
      }),
    onSuccess: async (res) => {
      onDone(res.warnings);
      await refresh();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'WINERY_OPERATION_WARNINGS') {
        setWarnings(err.message);
        setAccepted(false);
      }
    },
  });
  const change = (patch: Partial<Draft>) => {
    setD((x) => ({ ...x, ...patch }));
    setWarnings(null);
    setAccepted(false);
  };
  const set = (k: keyof Draft) => (e: { target: { value: string } }) =>
    change({ [k]: e.target.value });

  const vesselSelect = (
    label: string,
    key: 'vesselId' | 'fromVesselId' | 'toVesselId',
    packaged: boolean,
  ) => (
    <label>
      {label}
      <select value={d[key]} onChange={set(key)} required={!packaged}>
        {packaged ? (
          <option value="">Confezionato (non in un vaso)</option>
        ) : (
          <option value="">Scegli…</option>
        )}
        {vessels.map((v) => (
          <option key={v.id} value={v.id}>
            {v.code} ({litersText(v.capacityLiters)})
          </option>
        ))}
      </select>
    </label>
  );
  const productSelect = (label: string, required: boolean) => (
    <label>
      {label}
      <select value={d.productId} onChange={set('productId')} required={required}>
        <option value="">{required ? 'Scegli…' : 'Quello che il vaso contiene'}</option>
        {products.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
  const litersInput = (label: string, required = true) => (
    <label>
      {label}
      <input
        value={d.liters}
        onChange={set('liters')}
        required={required}
        inputMode="decimal"
        maxLength={14}
      />
    </label>
  );
  const docTypes = (Object.keys(DOCUMENT_TYPE_LABELS) as WineDocumentType[]).filter(
    (t) => d.kind === 'EXIT' || t !== 'DIRECT_SALE',
  );
  const directSale = d.kind === 'EXIT' && d.documentType === 'DIRECT_SALE';

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <h3>Nuova operazione</h3>
      <label>
        Operazione
        <select
          value={d.kind}
          onChange={(e) =>
            change({ kind: e.target.value as WineOperationKind, documentType: '', productId: '' })
          }
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {OPERATION_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Data in cui è avvenuta
        <input
          type="date"
          value={d.occurredOn}
          min={winery.registerStartOn ?? undefined}
          max={todayInRome()}
          onChange={set('occurredOn')}
          required
        />
      </label>

      {(d.kind === 'PURCHASE_IN' || d.kind === 'EXIT' || d.kind === 'LOSS') && (
        <>
          {vesselSelect(d.kind === 'PURCHASE_IN' ? 'Nel vaso' : 'Dal vaso', 'vesselId', true)}
          {productSelect(
            d.kind === 'PURCHASE_IN' || !d.vesselId
              ? 'Prodotto'
              : 'Prodotto (solo se il vaso è vuoto a quella data)',
            d.kind === 'PURCHASE_IN' || !d.vesselId,
          )}
          {litersInput('Litri')}
        </>
      )}
      {d.kind === 'TRANSFER' && (
        <>
          {vesselSelect('Dal vaso', 'fromVesselId', false)}
          {vesselSelect('Al vaso', 'toVesselId', false)}
          {litersInput('Litri')}
          {productSelect('Prodotto (solo se il vaso di partenza è vuoto a quella data)', false)}
        </>
      )}
      {d.kind === 'BLEND' && (
        <fieldset>
          <legend>Vasi di partenza</legend>
          {d.sources.map((s, i) => (
            <div key={i} className="actions">
              <label>
                Vaso
                <select
                  value={s.vesselId}
                  onChange={(e) =>
                    change({
                      sources: d.sources.map((x, j) =>
                        j === i ? { ...x, vesselId: e.target.value } : x,
                      ),
                    })
                  }
                >
                  <option value="">—</option>
                  {vessels.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.code}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Litri
                <input
                  value={s.liters}
                  inputMode="decimal"
                  maxLength={14}
                  required={Boolean(s.vesselId)}
                  onChange={(e) =>
                    change({
                      sources: d.sources.map((x, j) =>
                        j === i ? { ...x, liters: e.target.value } : x,
                      ),
                    })
                  }
                />
              </label>
            </div>
          ))}
          {d.sources.length < 20 && (
            <button
              type="button"
              className="secondary"
              onClick={() => change({ sources: [...d.sources, { vesselId: '', liters: '' }] })}
            >
              Aggiungi un vaso di partenza
            </button>
          )}
          {vesselSelect('Nel vaso', 'toVesselId', false)}
          {productSelect('Prodotto del taglio', true)}
        </fieldset>
      )}
      {d.kind === 'PRACTICE' && (
        <>
          {vesselSelect('Vaso', 'vesselId', false)}
          <label>
            Pratica o sostanza usata
            <input
              value={d.practiceSubstance}
              onChange={set('practiceSubstance')}
              required
              maxLength={200}
            />
          </label>
          <label>
            Quantità usata
            <input value={d.practiceQuantity} onChange={set('practiceQuantity')} maxLength={100} />
          </label>
          <label>
            Il volume
            <select value={d.practiceDirection} onChange={set('practiceDirection')}>
              <option value="">Non cambia</option>
              <option value="IN">Aumenta</option>
              <option value="OUT">Diminuisce</option>
            </select>
          </label>
          {d.practiceDirection && litersInput('Di quanti litri')}
          <p className="muted">SinfonIA registra la pratica come la scrivi: non la valuta.</p>
        </>
      )}
      {WITH_DOCUMENT.includes(d.kind) && (
        <>
          <label>
            Documento
            <select value={d.documentType} onChange={set('documentType')} required>
              <option value="">Scegli…</option>
              {docTypes.map((t) => (
                <option key={t} value={t}>
                  {DOCUMENT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label>
            {d.kind === 'PURCHASE_IN' ? 'Fornitore' : 'Destinatario'}
            {directSale ? ' (facoltativo)' : ''}
            <input
              value={d.counterpartyName}
              onChange={set('counterpartyName')}
              required={!directSale}
              maxLength={200}
            />
          </label>
          <label>
            Partita IVA
            <input value={d.counterpartyVat} onChange={set('counterpartyVat')} maxLength={30} />
          </label>
          <label>
            Numero del documento{directSale ? ' (facoltativo)' : ''}
            <input
              value={d.documentNumber}
              onChange={set('documentNumber')}
              required={!directSale}
              maxLength={60}
            />
          </label>
          {archive !== null && (
            <label>
              Documento dell’archivio (facoltativo)
              <select value={d.documentId} onChange={set('documentId')}>
                <option value="">Nessuno</option>
                {(documents.data?.items ?? []).map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {directSale && (
            <p className="muted">La vendita diretta si registra come una riga unica per giorno.</p>
          )}
        </>
      )}
      {d.kind === 'LOSS' && (
        <label>
          Motivo del calo
          <input value={d.reason} onChange={set('reason')} required maxLength={500} />
        </label>
      )}
      <label>
        Note
        <textarea value={d.notes} onChange={set('notes')} maxLength={2000} />
      </label>
      {warnings !== null ? (
        <div role="alert">
          <p className="warn">{warnings}</p>
          <label>
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            Ho letto gli avvisi e salvo lo stesso
          </label>
        </div>
      ) : (
        save.isError && <Problem error={save.error} />
      )}
      <div className="actions">
        <button type="submit" disabled={save.isPending || (warnings !== null && !accepted)}>
          Registra l’operazione
        </button>
        <button type="button" className="secondary" onClick={() => onDone([])}>
          Annulla
        </button>
      </div>
    </form>
  );
}

export function OperationsTab({ winery, data }: { winery: Winery; data: WineryOverview }) {
  const { canManage } = useWineryScope();
  const [filters, setFilters] = useState<Filters>({ from: '', to: '', vesselId: '', kind: '' });
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const ledger = useLedger(winery.id, filters);
  const view = ledger.data;
  const codes = new Map(winery.vessels.map((v) => [v.id, v.code]));
  const set = (k: keyof Filters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <section>
      <h2>Operazioni – {winery.name}</h2>
      <p className="muted">
        Ogni operazione ha un numero per cantina e anno e non si modifica: se è sbagliata si annulla
        con il motivo. I saldi si ricalcolano dalla giacenza iniziale e dalle operazioni in vigore.
      </p>
      {!winery.registerStartOn && (
        <p className="warn">
          Scrivi la data di inizio del registro nella scheda «Cantine» per registrare le operazioni.
        </p>
      )}
      <Warnings items={saved} />
      {canManage && winery.registerStartOn && !open && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setSaved([]);
          }}
        >
          Registra un’operazione
        </button>
      )}
      {canManage && open && (
        <OperationForm
          winery={winery}
          data={data}
          onDone={(warnings) => {
            setOpen(false);
            setSaved(warnings);
          }}
        />
      )}

      {view && view.balances.packaged.length > 0 && (
        <>
          <h3>Confezionato</h3>
          <ul className="list">
            {view.balances.packaged.map((p) => (
              <li key={p.productId}>
                {p.productName}: {litersText(p.liters)}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Registro</h3>
      <div className="actions" role="group" aria-label="Filtri delle operazioni">
        <label>
          Dal
          <input type="date" value={filters.from} onChange={set('from')} />
        </label>
        <label>
          Al
          <input type="date" value={filters.to} onChange={set('to')} />
        </label>
        <label>
          Filtra per vaso
          <select value={filters.vesselId} onChange={set('vesselId')}>
            <option value="">Tutti</option>
            {winery.vessels.map((v) => (
              <option key={v.id} value={v.id}>
                {v.code}
              </option>
            ))}
          </select>
        </label>
        <label>
          Filtra per tipo
          <select value={filters.kind} onChange={set('kind')}>
            <option value="">Tutte</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {OPERATION_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {ledger.isError && <Problem error={ledger.error} />}
      {view && view.operations.length === 0 && (
        <p className="muted">Nessuna operazione registrata.</p>
      )}
      {view && view.operations.length > 0 && (
        <ul className="list">
          {view.operations.map((op) => (
            <OperationItem key={op.id} op={op} vesselCodes={codes} onVoided={() => setSaved([])} />
          ))}
        </ul>
      )}
      {view?.truncated && (
        <p className="muted">
          Sono mostrate le ultime 500: restringi il periodo per vedere le altre.
        </p>
      )}
    </section>
  );
}
