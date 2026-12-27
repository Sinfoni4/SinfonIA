import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';

import { Dictate } from './Dictate';
import { LeaveGuard } from './leave';
import { ModuleFrame, registerKey, useBack } from './ModuleScreen';
import { FilePicker, Notice, Problem, Row, Rows, Section, Uncertain } from './parts';
import { canArchive, useArchive } from './useArchive';

import type { ModulePageProps } from './parts';

import {
  dayText,
  LOT_STATE_LABELS,
  LOT_UNIT_LABELS,
  qtyText,
  type FoodLot,
  type FoodTraceNode,
} from '@/api/foodLots';
import { recallName, type FoodRecallToNotify } from '@/api/foodRecalls';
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
} from '@/api/foodSafety';
import { fileProblem, isDuplicate, uncertain } from '@/api/send-file';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useMe, useSession } from '@/session/session';

/**
 * HACCP: le rilevazioni da fare, una rilevazione in pochi tocchi, le non conformità aperte. Chi
 * vede tutto trova anche ritiri e richiami da avvisare e la storia di un lotto. Piani, punti e
 * chiusura delle non conformità stanno nella dashboard.
 */

const PATH = '/moduli/food_safety';

const nameOf = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;

function useOverview() {
  const { api } = useSession();
  const { orgId } = useMe().current;
  return useQuery({
    queryKey: [...registerKey(orgId, 'food_safety'), 'overview'],
    queryFn: () => api<FoodSafetyOverview>('/food-safety'),
  });
}

/** I punti che la persona può rilevare, prima quelli in attesa. */
function pointsOf(overview: FoodSafetyOverview | undefined) {
  return (overview?.establishments ?? [])
    .filter((e) => !e.archivedAt)
    .flatMap((est) =>
      est.points.filter((p) => !p.archivedAt && p.canRecord).map((point) => ({ point, est })),
    );
}

export function FoodSafetyPage({ module }: ModulePageProps) {
  const { api } = useSession();
  const me = useMe();
  const overview = useOverview();
  const ncs = useQuery({
    queryKey: [...registerKey(me.current.orgId, 'food_safety'), 'nc'],
    queryFn: () => api<FoodNonConformity[]>('/food-safety/non-conformities'),
    select: (all) => all.filter((n) => n.state !== 'CLOSED'),
  });
  const items = pointsOf(overview.data);
  const due = items.filter((i) => i.point.due);
  const others = items.filter((i) => !i.point.due);
  const row = ({ point, est }: { point: FoodPoint; est: FoodEstablishment }) => (
    <Row
      key={point.id}
      to={`${PATH}/${point.id}`}
      title={nameOf(point)}
      notes={[[est.name, limitText(point)].filter(Boolean).join(' · ')]}
      side={point.lastReading ? dateTimeText(point.lastReading.measuredAt) : 'mai'}
      alert={point.lastReading?.conform === false}
    />
  );
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      <Section
        title="Da rilevare"
        query={overview}
        describe={describeFoodSafetyError}
        empty={
          due.length === 0 &&
          (items.length === 0
            ? 'Nessun punto di controllo affidato a te.'
            : 'Nessuna rilevazione in attesa.')
        }
      >
        {due.length > 0 && <Rows label="Da rilevare">{due.map(row)}</Rows>}
      </Section>
      {others.length > 0 && (
        <Section title="Altri punti">
          <Rows label="Altri punti">{others.map(row)}</Rows>
        </Section>
      )}
      <Section
        title="Non conformità aperte"
        query={ncs}
        describe={describeFoodSafetyError}
        empty={ncs.data?.length === 0 && 'Nessuna non conformità aperta.'}
      >
        {ncs.data && ncs.data.length > 0 && (
          <Rows label="Non conformità aperte">
            {ncs.data.map((n) => (
              <Row
                key={n.id}
                title={`${n.number}/${n.year} · ${n.description}`}
                notes={[
                  `${n.point ? nameOf(n.point) : 'senza punto'} · ${
                    overview.data?.catalog.ncStates[n.state] ?? 'aperta'
                  }`,
                ]}
                side={dateTimeText(n.reading?.measuredAt ?? n.openedAt)}
                alert
              />
            ))}
          </Rows>
        )}
        <p className="documenti-note">Si gestiscono e si chiudono dalla dashboard.</p>
      </Section>
      {overview.data?.access.seesAll && <OpenRecalls />}
      {overview.data?.access.seesAll && <LotSearch />}
    </ModuleFrame>
  );
}

/** I ritiri e i richiami aperti, e chi resta da avvisare. Sola lettura. */
function OpenRecalls() {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const recalls = useQuery({
    queryKey: [...registerKey(orgId, 'food_safety'), 'recalls'],
    queryFn: () => api<FoodRecallToNotify[]>('/food-safety/recalls/to-notify'),
  });
  // Un richiamo che non si riesce a leggere va detto: tacere sembrerebbe «nessuno».
  if (recalls.data?.length === 0 || recalls.isPending) return null;
  return (
    <Section title="Ritiri e richiami aperti" query={recalls} describe={describeFoodSafetyError}>
      <Rows label="Ritiri e richiami aperti">
        {(recalls.data ?? []).map((r) => (
          <Row
            key={r.id}
            title={`${recallName(r)} · ${r.lots.join(', ')}`}
            notes={[
              r.reason,
              r.toNotify.length === 0
                ? 'Tutti avvisati'
                : `Da avvisare: ${r.toNotify
                    .map((x) => (x.kind === 'PUBLIC' ? 'avviso al pubblico' : x.customerName))
                    .join(', ')}`,
            ]}
          />
        ))}
      </Rows>
      <p className="documenti-note">Gli avvisi si registrano dalla dashboard.</p>
    </Section>
  );
}

/** Un lotto dal suo codice: da dove viene e dove è andato. */
function LotSearch() {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const [code, setCode] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const found = useMutation({
    mutationFn: (q: string) => api<FoodLot[]>(`/food-safety/lots?${new URLSearchParams({ q })}`),
    onSuccess: (lots) => setChosen(lots.length === 1 ? lots[0].id : null),
  });
  const trace = useQuery({
    queryKey: [...registerKey(orgId, 'food_safety'), 'trace', chosen],
    queryFn: () => api<FoodTraceNode>(`/food-safety/lots/${chosen ?? ''}/trace`),
    enabled: chosen !== null,
  });
  return (
    <Section title="Cerca un lotto">
      <form
        className="entry-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setChosen(null);
          if (code.trim()) found.mutate(code.trim());
        }}
      >
        <fieldset disabled={found.isPending}>
          <label>
            Codice del lotto
            <input
              type="search"
              value={code}
              maxLength={60}
              autoComplete="off"
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button type="submit" className="documenti-back">
            {found.isPending ? 'Cerco…' : 'Cerca'}
          </button>
        </fieldset>
      </form>
      {found.isError && <Problem>{describeFoodSafetyError(found.error)}</Problem>}
      {found.data?.length === 0 && (
        <p className="documenti-note" role="status">
          Nessun lotto con questo codice.
        </p>
      )}
      {found.data && found.data.length > 1 && !chosen && (
        <ul className="documenti-list" aria-label="Lotti trovati">
          {found.data.map((l) => (
            <li key={l.id}>
              <button type="button" className="documenti-doc" onClick={() => setChosen(l.id)}>
                <span className="module__wrap">
                  {l.code} · {l.product}
                </span>
                <span className="documenti-status">{LOT_STATE_LABELS[l.state]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen && trace.isPending && <p className="documenti-note">Caricamento…</p>}
      {trace.isError && !trace.data && (
        <LoadProblem
          error={trace.error}
          describe={describeFoodSafetyError}
          onRetry={() => void trace.refetch()}
        />
      )}
      {trace.data && (
        <div className="documenti-panel">
          <Trace node={trace.data} />
        </div>
      )}
    </Section>
  );
}

const partner = (name: string | null, vat: string | null) =>
  `${name ?? 'senza nome'}${vat ? ` (P. IVA ${vat})` : ''}`;

function Trace({ node }: { node: FoodTraceNode }) {
  const { lot } = node;
  const line = (parts: Array<string | null | false>) => parts.filter(Boolean).join(' · ');
  const amount = (q: string | null, unit: keyof typeof LOT_UNIT_LABELS | null) =>
    q && `${qtyText(q)}${unit ? ` ${LOT_UNIT_LABELS[unit]}` : ''}`;
  return (
    <div className="lot-trace">
      <p>
        {lot.code} · {lot.product}
        <small>
          prodotto il {dayText(lot.producedOn)} · {LOT_STATE_LABELS[lot.state]}
        </small>
      </p>
      {node.from.length > 0 && (
        <>
          <p>Da dove viene</p>
          <ul>
            {node.from.map((f, i) => (
              <li key={i}>
                {f.kind === 'SUPPLIER' ? (
                  line([
                    partner(f.supplierName, f.supplierVat),
                    f.supplierLot && `lotto fornitore ${f.supplierLot}`,
                    `ricevuto il ${dayText(f.receivedOn)}`,
                    amount(f.quantity, f.unit),
                  ])
                ) : (
                  <>
                    {line(['Lotto interno', amount(f.quantity, f.node.lot.unit)])}
                    <Trace node={f.node} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {node.to.length > 0 && (
        <>
          <p>Dove è andato</p>
          <ul>
            {node.to.map((t, i) => (
              <li key={i}>
                {t.kind === 'LOT' ? (
                  <>
                    {line(['Entrato nel lotto', amount(t.quantity, lot.unit)])}
                    <Trace node={t.node} />
                  </>
                ) : (
                  line([
                    t.kind === 'DIRECT_SALE'
                      ? 'Vendita diretta'
                      : partner(t.customerName, t.customerVat),
                    `il ${dayText(t.shippedOn)}`,
                    amount(t.quantity, lot.unit),
                  ])
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {node.truncated && <p>La catena continua oltre: si vede nella dashboard.</p>}
    </div>
  );
}

/** Una rilevazione adesso, e poi la sua foto. */
export function FoodReadingPage({ module, id }: ModulePageProps) {
  const me = useMe();
  const overview = useOverview();
  const back = useBack(PATH);
  const [saved, setSaved] = useState<FoodReadingResult | null>(null);
  const item = pointsOf(overview.data).find((i) => i.point.id === id);
  return (
    <ModuleFrame
      module={module}
      title={item ? nameOf(item.point) : 'Punto di controllo'}
      backTo={PATH}
    >
      {overview.isPending && <p className="documenti__status">Caricamento…</p>}
      {overview.isError && !overview.data && (
        <LoadProblem
          error={overview.error}
          describe={describeFoodSafetyError}
          onRetry={() => void overview.refetch()}
        />
      )}
      {overview.data && !item && !saved && (
        <p className="documenti-empty">Questo punto non c’è più, o non è affidato a te.</p>
      )}
      {item && (
        <p className="documenti__subtitle">
          {item.est.name}
          {limitText(item.point) ? ` · limiti ${limitText(item.point)}` : ''}
        </p>
      )}
      {item && !saved && (
        <ReadingForm
          point={item.point}
          establishmentId={item.est.id}
          overview={overview}
          onSaved={setSaved}
        />
      )}
      {saved && (
        <>
          {saved.nonConformity ? (
            <Problem>
              Rilevazione registrata, non conforme: aperta la non conformità{' '}
              {saved.nonConformity.number}/{saved.nonConformity.year}, da valutare.
              {saved.proposeBlock && saved.lot
                ? ` Valuta se bloccare il lotto ${saved.lot.code} dalla dashboard.`
                : ''}
            </Problem>
          ) : (
            <Notice>
              Rilevazione registrata, {saved.conform ? 'conforme' : 'non conforme'}
              {saved.late ? ' (in ritardo)' : ''}.
            </Notice>
          )}
          {saved.nonConformity && item?.point.correctiveAction && (
            <p className="documenti-note">Che cosa fare: {item.point.correctiveAction}</p>
          )}
          {canArchive(me) && (
            <ReadingPhoto readingId={saved.id} name={item ? nameOf(item.point) : ''} />
          )}
          <button type="button" className="documenti-open" onClick={back}>
            Torna ai punti
          </button>
        </>
      )}
    </ModuleFrame>
  );
}

function ReadingForm({
  point,
  establishmentId,
  overview,
  onSaved,
}: {
  point: FoodPoint;
  establishmentId: string;
  overview: ReturnType<typeof useOverview>;
  onSaved: (result: FoodReadingResult) => void;
}) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const hasLimits = point.minValue !== null || point.maxValue !== null;
  const batch = point.frequency === 'BATCH';
  const [value, setValue] = useState('');
  const [notes, setNotes] = useState('');
  const [lotId, setLotId] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const done = useRef(false);
  const key = registerKey(me.current.orgId, 'food_safety');
  const lots = useQuery({
    queryKey: [...key, 'lots', establishmentId],
    queryFn: () => api<FoodLot[]>(`/food-safety/lots?${new URLSearchParams({ establishmentId })}`),
    select: (all) => all.filter((l) => l.state !== 'CLOSED'),
    enabled: batch,
  });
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
    onSuccess: (result) => {
      done.current = true;
      onSaved(result);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const send = (conform?: boolean) => {
    const wrong =
      batch && !lotId
        ? 'Scegli il lotto.'
        : hasLimits && !/^-?\d+([.,]\d+)?$/.test(value.trim())
          ? 'Scrivi il valore misurato, per esempio 3,5.'
          : null;
    setProblem(wrong);
    if (wrong) save.reset();
    else save.mutate(conform);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (hasLimits) send();
  };
  const last = point.lastReading;
  return (
    <form className="entry-form" noValidate aria-busy={save.isPending} onSubmit={submit}>
      <LeaveGuard when={Boolean(value || notes || lotId) || save.isPending} done={done} />
      <fieldset disabled={save.isPending}>
        {batch && (
          <label>
            Lotto *
            <select value={lotId} onChange={(e) => setLotId(e.target.value)}>
              <option value="">—</option>
              {(lots.data ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.product}
                  {l.state === 'BLOCKED' ? ' (bloccato)' : ''}
                </option>
              ))}
            </select>
            {lots.isPending && <small>Leggo i lotti…</small>}
            {lots.data?.length === 0 && (
              <small>Nessun lotto aperto: si crea dalla dashboard.</small>
            )}
          </label>
        )}
        {batch && lots.isError && !lots.data && (
          <LoadProblem
            error={lots.error}
            describe={describeFoodSafetyError}
            onRetry={() => void lots.refetch()}
          />
        )}
        {hasLimits && (
          <div className="entry-form__field">
            <label htmlFor="valore">Valore{point.unit ? ` (${point.unit})` : ''} *</label>
            <div className="reading-value">
              <input
                id="valore"
                value={value}
                inputMode="decimal"
                autoComplete="off"
                maxLength={12}
                onChange={(e) => setValue(e.target.value)}
              />
              {/* La tastiera dei numeri dell'iPhone non ha il segno meno. */}
              {point.kind === 'TEMPERATURE' && (
                <button
                  type="button"
                  className="documenti-back"
                  aria-label="Sotto zero"
                  aria-pressed={value.trim().startsWith('-')}
                  onClick={() =>
                    setValue((v) => (v.trim().startsWith('-') ? v.trim().slice(1) : `-${v.trim()}`))
                  }
                >
                  −
                </button>
              )}
            </div>
          </div>
        )}
        <div className="entry-form__field">
          <label htmlFor="note">Note</label>
          <textarea
            id="note"
            rows={2}
            value={notes}
            maxLength={2000}
            onChange={(e) => setNotes(e.target.value)}
          />
          <Dictate
            label="Note"
            onText={(heard) =>
              setNotes((n) => (n.trim() ? `${n.trimEnd()} ${heard}` : heard).slice(0, 2000))
            }
          />
        </div>
        {problem ? (
          <Problem>{problem}</Problem>
        ) : (
          save.isError &&
          (uncertain(save.error) ? (
            <Uncertain
              key={save.submittedAt}
              message="Non so se la rilevazione è arrivata: guarda l’ultima che risulta prima di registrarla di nuovo."
              query={overview}
            >
              {last
                ? `L’ultima di questo punto è del ${dateTimeText(last.measuredAt)}, ${
                    last.conform ? 'conforme' : 'non conforme'
                  }.`
                : 'Per questo punto non risulta nessuna rilevazione.'}
            </Uncertain>
          ) : (
            <Problem>{describeFoodSafetyError(save.error)}</Problem>
          ))
        )}
        {hasLimits ? (
          <button type="submit" className="documenti-open">
            {save.isPending ? 'Registro…' : 'Registra'}
          </button>
        ) : (
          <div className="file-opener__actions">
            <button type="button" className="documenti-open" onClick={() => send(true)}>
              Conforme
            </button>
            <button type="button" className="documenti-back" onClick={() => send(false)}>
              Non conforme
            </button>
          </div>
        )}
      </fieldset>
    </form>
  );
}

/** Le foto di una rilevazione: nell'archivio e collegate, si aggiungono soltanto. */
function ReadingPhoto({ readingId, name }: { readingId: string; name: string }) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const archive = useArchive(`Foto della rilevazione ${name}`);
  const [added, setAdded] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async ({ file, again }: { file: File; again: boolean }) => {
      const documentId = await archive(file, again);
      await api(`/food-safety/readings/${readingId}/photos`, {
        method: 'POST',
        body: { documentIds: [documentId] },
      });
    },
    onSuccess: () => {
      setAdded((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: [me.current.orgId] });
    },
  });
  const duplicate = isDuplicate(save.error);
  return (
    <Section title="Foto della rilevazione">
      <p className="documenti-note">
        Facoltativa. Va nell’archivio dei documenti, collegata alla rilevazione: non si toglie.
      </p>
      {added > 0 && (
        <Notice>
          {added === 1 ? 'Foto allegata' : `${added} foto allegate`} alla rilevazione.
        </Notice>
      )}
      {added < MAX_READING_PHOTOS ? (
        <FilePicker
          busy={save.isPending}
          onFiles={([file]) => {
            const wrong = fileProblem(file);
            setProblem(wrong);
            if (wrong) save.reset();
            else save.mutate({ file, again: false });
          }}
        />
      ) : (
        <p className="documenti-note">È il massimo per una rilevazione.</p>
      )}
      {save.isPending && (
        <p className="documenti-note" role="status">
          Invio in corso: tieni aperta l’app…
        </p>
      )}
      {(problem || save.isError) && (
        <Problem>
          {problem ??
            (uncertain(save.error)
              ? 'La foto forse non è arrivata: riprova.'
              : describeFoodSafetyError(save.error))}
        </Problem>
      )}
      {save.isError && !problem && (
        <button
          type="button"
          className="documenti-back"
          onClick={() => save.mutate({ file: save.variables.file, again: duplicate })}
        >
          {duplicate ? 'Allega comunque' : 'Riprova'}
        </button>
      )}
    </Section>
  );
}
