import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { LOT_STATE_LABELS, type FoodLot, type FoodTraceNode } from '../api/foodLots';
import { recallName, type FoodRecallToNotify } from '../api/foodRecalls';
import {
  dateTimeText,
  describeFoodSafetyError,
  limitText,
  MAX_READING_PHOTOS,
  type FoodEstablishment,
  type FoodNonConformity,
  type FoodPoint,
  type FoodReadingResult,
  type FoodSafetyOverview,
} from '../api/foodSafety';
import { DictateButton, withDictated } from '../components/DictateButton';
import { SignButton } from '../components/SignButton';
import { LotPicker, TraceTree } from '../pages/FoodLotsTab';
import { useSession } from '../session/session';

import { BackIcon } from './icons';

import type { Me } from '../api/client';
import type { ArchiveDocumentDetail } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7C-2 (AGR-07): HACCP in the Mini App. The points whose reading is still due, a reading in
 * a few taps (a value with limits, otherwise conforme / non conforme) and the non-conformities
 * still open. Who manages HACCP sees every point; the others only those given to them. Plans,
 * points, closing a non-conformity and the registers are in the dashboard.
 * Fase 7C-3a: a point checked «a ogni lotto» asks for the lot; who sees the whole HACCP finds a
 * lot by its code and sees where it comes from and where it went.
 * Fase 7C-3b-1: who sees the whole HACCP reads the open withdrawals and recalls and whom is still
 * to tell; they are recorded in the dashboard.
 * Fase 7C-3b-2: right after a reading, a photo from the camera goes into the archive and is
 * attached to it (only added, never removed).
 */

type Item = { point: FoodPoint; est: FoodEstablishment };

const pointName = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;

function Problem({ error }: { error: unknown }) {
  return (
    <p className="ma-message error" role="alert">
      {describeFoodSafetyError(error)}
    </p>
  );
}

function Head({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <header className="ma-panel-head">
      {onBack ? (
        <button type="button" className="ma-iconbtn" aria-label="Indietro" onClick={onBack}>
          <BackIcon />
        </button>
      ) : (
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
      )}
      <h1>{title}</h1>
      <span style={{ width: 44 }} aria-hidden="true" />
    </header>
  );
}

export function FoodSafetyScreen({ me, label }: { me: Me; label: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['miniapp', 'food-safety', me.current.orgId];
  const [chosen, setChosen] = useState<Item | null>(null);
  const [message, setMessage] = useState<{ text: string; warn: boolean } | null>(null);
  const [last, setLast] = useState<{ id: string; name: string } | null>(null);
  const overview = useQuery({
    queryKey: [...key, 'overview'],
    queryFn: () => api<FoodSafetyOverview>('/food-safety'),
  });
  const ncs = useQuery({
    queryKey: [...key, 'nc'],
    queryFn: () => api<FoodNonConformity[]>('/food-safety/non-conformities'),
    select: (all) => all.filter((n) => n.state !== 'CLOSED'),
    retry: false,
  });

  if (chosen) {
    return (
      <>
        <Head title={pointName(chosen.point)} onBack={() => setChosen(null)} />
        <section className="ma-list">
          <p className="ma-muted">
            {chosen.est.name}
            {limitText(chosen.point) ? ` · limiti ${limitText(chosen.point)}` : ''}
          </p>
          <QuickReading
            point={chosen.point}
            establishmentId={chosen.est.id}
            onDone={async (r) => {
              setMessage({
                text: r.nonConformity
                  ? `Fuori limite: aperta la non conformità ${r.nonConformity.number}/${r.nonConformity.year}, da valutare.${
                      r.proposeBlock && r.lot
                        ? ` Valuta se bloccare il lotto ${r.lot.code} dalla dashboard.`
                        : ''
                    }`
                  : `Registrata, conforme${r.late ? ' (in ritardo)' : ''}.`,
                warn: !!r.nonConformity,
              });
              setLast({ id: r.id, name: pointName(chosen.point) });
              setChosen(null);
              await queryClient.invalidateQueries({ queryKey: key });
            }}
          />
        </section>
      </>
    );
  }

  const items: Item[] = (overview.data?.establishments ?? [])
    .filter((e) => !e.archivedAt)
    .flatMap((est) =>
      est.points.filter((p) => !p.archivedAt && p.canRecord).map((point) => ({ point, est })),
    )
    .sort((a, b) => Number(b.point.due) - Number(a.point.due));
  const due = items.filter((i) => i.point.due);
  const others = items.filter((i) => !i.point.due);
  const row = (i: Item) => (
    <button
      key={i.point.id}
      type="button"
      className="ma-row"
      onClick={() => {
        setMessage(null);
        setLast(null);
        setChosen(i);
      }}
    >
      <span className="ma-row-title">
        {pointName(i.point)}
        <small className="ma-row-sub">
          {i.est.name}
          {limitText(i.point) ? ` · ${limitText(i.point)}` : ''}
        </small>
      </span>
      <span className={`ma-row-when${i.point.lastReading?.conform === false ? ' error' : ''}`}>
        {i.point.lastReading ? dateTimeText(i.point.lastReading.measuredAt) : 'mai'}
      </span>
    </button>
  );

  return (
    <>
      <Head title={label} />
      {message && (
        <p className={`ma-message${message.warn ? ' error' : ''}`} role="status">
          {message.text}
        </p>
      )}
      {last && <ReadingPhoto key={last.id} reading={last} />}
      <section className="ma-list" aria-label="Rilevazioni da fare">
        <div className="ma-list-head">
          <h2>Da rilevare</h2>
        </div>
        {overview.isError && <Problem error={overview.error} />}
        {overview.isPending && <p className="ma-muted">Caricamento…</p>}
        {overview.data && due.length === 0 && (
          <p className="ma-muted">
            {items.length === 0
              ? 'Nessun punto di controllo affidato a te.'
              : 'Nessuna rilevazione in attesa.'}
          </p>
        )}
        {due.map(row)}
      </section>
      {others.length > 0 && (
        <section className="ma-list" aria-label="Altri punti">
          <div className="ma-list-head">
            <h2>Altri punti</h2>
          </div>
          {others.map(row)}
        </section>
      )}
      <section className="ma-list" aria-label="Non conformità aperte">
        <div className="ma-list-head">
          <h2>Non conformità aperte</h2>
        </div>
        {ncs.isError && <Problem error={ncs.error} />}
        {ncs.data?.length === 0 && <p className="ma-muted">Nessuna non conformità aperta.</p>}
        {(ncs.data ?? []).map((n) => (
          <div key={n.id} className="ma-row">
            <span className="ma-row-title">
              {n.number}/{n.year} · {n.description}
              <small className="ma-row-sub">
                {n.point ? pointName(n.point) : 'senza punto'} ·{' '}
                {overview.data?.catalog.ncStates[n.state] ?? n.state}
              </small>
            </span>
            <span className="ma-row-when error">
              {dateTimeText(n.reading?.measuredAt ?? n.openedAt)}
            </span>
          </div>
        ))}
        <p className="ma-muted">Si gestiscono e si chiudono dalla dashboard, pagina HACCP.</p>
      </section>
      {overview.data?.access.seesAll && <OpenRecalls orgId={me.current.orgId} />}
      {overview.data?.access.seesAll && <LotSearch />}
    </>
  );
}

/** Fase 7C-3b-2: a photo from the camera, into the archive and attached to the reading. */
function ReadingPhoto({ reading }: { reading: { id: string; name: string } }) {
  const { api } = useSession();
  const [photo, setPhoto] = useState<File | null>(null);
  const [added, setAdded] = useState(0);
  // A photo already in the archive is not uploaded again when attaching is tried once more.
  const [uploaded, setUploaded] = useState<{ file: File; id: string } | null>(null);
  const save = useMutation({
    mutationFn: async (file: File) => {
      let documentId: string;
      if (uploaded?.file === file) {
        documentId = uploaded.id;
      } else {
        const upload = new FormData();
        upload.append('file', file);
        upload.append('hint', `Foto della rilevazione ${reading.name}`);
        documentId = (
          await api<ArchiveDocumentDetail>('/documents', { method: 'POST', form: upload })
        ).id;
        setUploaded({ file, id: documentId });
      }
      return api(`/food-safety/readings/${reading.id}/photos`, {
        method: 'POST',
        body: { documentIds: [documentId] },
      });
    },
    onSuccess: () => {
      setAdded((n) => n + 1);
      setPhoto(null);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (photo) save.mutate(photo);
  };
  if (added >= MAX_READING_PHOTOS) {
    return <p className="ma-muted">Allegate {added} foto: è il massimo per una rilevazione.</p>;
  }
  return (
    <form className="ma-form" onSubmit={submit} aria-label="Foto della rilevazione">
      {added > 0 && (
        <p className="ma-message" role="status">
          ✅ {added === 1 ? 'Foto allegata' : `${added} foto allegate`} alla rilevazione.
        </p>
      )}
      <label>
        {photo ? `📎 ${photo.name}` : '📷 Aggiungi una foto alla rilevazione (facoltativa)'}
        <input
          type="file"
          accept="image/*,application/pdf"
          capture="environment"
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
        />
      </label>
      {save.isError && <Problem error={save.error} />}
      {photo && (
        <button type="submit" className="ma-primary" disabled={save.isPending}>
          {save.isPending ? 'Allego…' : 'Allega la foto'}
        </button>
      )}
      <p className="ma-muted">
        La foto va nell’archivio dei documenti, collegata alla rilevazione: non si toglie.
      </p>
    </form>
  );
}

/** Fase 7C-3b-1: the open withdrawals and recalls, and whom is still to tell (read only). */
function OpenRecalls({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const recalls = useQuery({
    queryKey: ['miniapp', 'food-safety', orgId, 'recalls-to-notify'],
    queryFn: () => api<FoodRecallToNotify[]>('/food-safety/recalls/to-notify'),
    retry: false,
  });
  if (!recalls.data || recalls.data.length === 0) return null;
  return (
    <section className="ma-list" aria-label="Ritiri e richiami aperti">
      <div className="ma-list-head">
        <h2>Ritiri e richiami aperti ({recalls.data.length})</h2>
      </div>
      {recalls.data.map((r) => (
        <div key={r.id} className="ma-row">
          <span className="ma-row-title">
            {recallName(r)} · {r.lots.join(', ')}
            <small className="ma-row-sub">{r.reason}</small>
            <small className="ma-row-sub">
              {r.toNotify.length === 0
                ? 'Tutti avvisati'
                : `Da avvisare: ${r.toNotify
                    .map((x) => (x.kind === 'PUBLIC' ? 'avviso al pubblico' : x.customerName))
                    .join(', ')}`}
            </small>
          </span>
        </div>
      ))}
      <p className="ma-muted">Gli avvisi si registrano dalla dashboard, pagina HACCP → Richiami.</p>
    </section>
  );
}

/** Fase 7C-3a: a lot by its code, and its traceability. */
function LotSearch() {
  const { api } = useSession();
  const [code, setCode] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const found = useMutation({
    mutationFn: () =>
      api<FoodLot[]>(`/food-safety/lots?${new URLSearchParams({ q: code.trim() })}`),
    onSuccess: (lots) => setChosen(lots.length === 1 ? lots[0].id : null),
  });
  const trace = useQuery({
    queryKey: ['miniapp', 'food-safety', 'lot-trace', chosen],
    queryFn: () => api<FoodTraceNode>(`/food-safety/lots/${chosen ?? ''}/trace`),
    enabled: chosen !== null,
    retry: false,
  });
  return (
    <section className="ma-list" aria-label="Cerca un lotto">
      <div className="ma-list-head">
        <h2>Cerca un lotto</h2>
      </div>
      <form
        className="ma-form"
        onSubmit={(e) => {
          e.preventDefault();
          setChosen(null);
          found.mutate();
        }}
      >
        <label>
          Codice del lotto
          <input value={code} onChange={(e) => setCode(e.target.value)} required maxLength={60} />
        </label>
        <button type="submit" disabled={found.isPending}>
          Cerca
        </button>
      </form>
      {found.isError && <Problem error={found.error} />}
      {found.data?.length === 0 && <p className="ma-muted">Nessun lotto con questo codice.</p>}
      {found.data &&
        found.data.length > 1 &&
        !chosen &&
        found.data.map((l) => (
          <button key={l.id} type="button" className="ma-row" onClick={() => setChosen(l.id)}>
            <span className="ma-row-title">
              {l.code}
              <small className="ma-row-sub">{l.product}</small>
            </span>
            <span className="ma-row-when">{LOT_STATE_LABELS[l.state]}</span>
          </button>
        ))}
      {trace.isError && <Problem error={trace.error} />}
      {trace.data && <TraceTree node={trace.data} />}
    </section>
  );
}

/** A reading now, in a few taps. */
function QuickReading({
  point,
  establishmentId,
  onDone,
}: {
  point: FoodPoint;
  establishmentId: string;
  onDone: (r: FoodReadingResult) => Promise<void>;
}) {
  const { api } = useSession();
  const hasLimits = point.minValue !== null || point.maxValue !== null;
  const batch = point.frequency === 'BATCH';
  const [value, setValue] = useState('');
  const [notes, setNotes] = useState('');
  const [lotId, setLotId] = useState('');
  const save = useMutation({
    mutationFn: (conform?: boolean) =>
      api<FoodReadingResult>('/food-safety/readings', {
        method: 'POST',
        body: {
          pointId: point.id,
          ...(hasLimits ? { value: value.trim().replace(',', '.') } : { conform }),
          notes: notes.trim() || null,
          ...(batch ? { lotId } : {}),
        },
      }),
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined);
  };
  return (
    <form className="ma-form" onSubmit={submit}>
      {batch && (
        <LotPicker
          base="/food-safety"
          establishmentId={establishmentId}
          value={lotId}
          onChange={setLotId}
          id={`ma-lot-${point.id}`}
        />
      )}
      {hasLimits && (
        <div className="sign-row">
          <label>
            Valore{point.unit ? ` (${point.unit})` : ''}
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              inputMode="decimal"
              required
              maxLength={12}
              autoFocus
            />
          </label>
          {point.kind === 'TEMPERATURE' && (
            <SignButton value={value} onChange={setValue} className="" />
          )}
        </div>
      )}
      <label>
        Note
        <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        <DictateButton
          variant="miniapp"
          onText={(heard) => setNotes((n) => withDictated(n, heard, 2000))}
        />
      </label>
      {hasLimits ? (
        <button type="submit" disabled={save.isPending}>
          Registra
        </button>
      ) : (
        <>
          <button
            type="button"
            disabled={save.isPending || (batch && !lotId)}
            onClick={() => save.mutate(true)}
          >
            Conforme
          </button>
          <button
            type="button"
            className="secondary"
            disabled={save.isPending || (batch && !lotId)}
            onClick={() => save.mutate(false)}
          >
            Non conforme
          </button>
        </>
      )}
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}
