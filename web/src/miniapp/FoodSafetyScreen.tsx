import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import {
  dateTimeText,
  describeFoodSafetyError,
  limitText,
  type FoodEstablishment,
  type FoodNonConformity,
  type FoodPoint,
  type FoodReadingResult,
  type FoodSafetyOverview,
} from '../api/foodSafety';
import { useSession } from '../session/session';

import { BackIcon } from './icons';

import type { Me } from '../api/client';

/**
 * Fase 7C-2 (AGR-07): HACCP in the Mini App. The points whose reading is still due, a reading in
 * a few taps (a value with limits, otherwise conforme / non conforme) and the non-conformities
 * still open. Who manages HACCP sees every point; the others only those given to them. Plans,
 * points, closing a non-conformity and the registers are in the dashboard.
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
            onDone={async (r) => {
              setMessage({
                text: r.nonConformity
                  ? `Fuori limite: aperta la non conformità ${r.nonConformity.number}/${r.nonConformity.year}, da valutare.`
                  : `Registrata, conforme${r.late ? ' (in ritardo)' : ''}.`,
                warn: !!r.nonConformity,
              });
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
    </>
  );
}

/** A reading now, in a few taps. */
function QuickReading({
  point,
  onDone,
}: {
  point: FoodPoint;
  onDone: (r: FoodReadingResult) => Promise<void>;
}) {
  const { api } = useSession();
  const hasLimits = point.minValue !== null || point.maxValue !== null;
  const [value, setValue] = useState('');
  const [notes, setNotes] = useState('');
  const save = useMutation({
    mutationFn: (conform?: boolean) =>
      api<FoodReadingResult>('/food-safety/readings', {
        method: 'POST',
        body: {
          pointId: point.id,
          ...(hasLimits ? { value: value.trim().replace(',', '.') } : { conform }),
          notes: notes.trim() || null,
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
      {hasLimits && (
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
      )}
      <label>
        Note
        <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
      </label>
      {hasLimits ? (
        <button type="submit" disabled={save.isPending}>
          Registra
        </button>
      ) : (
        <>
          <button type="button" disabled={save.isPending} onClick={() => save.mutate(true)}>
            Conforme
          </button>
          <button
            type="button"
            className="secondary"
            disabled={save.isPending}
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
