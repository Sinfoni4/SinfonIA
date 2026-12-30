import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';

import { LeaveGuard } from './leave';
import { ModuleFrame, registerKey, useBack } from './ModuleScreen';
import {
  FilePicker,
  Notice,
  Problem,
  quantityProblem,
  Row,
  Rows,
  Section,
  Uncertain,
} from './parts';
import { canArchive, useArchive } from './useArchive';

import type { ModulePageProps } from './parts';
import type { Me } from '@/api/http';

import { daysLabel, deadlinesQuery, type Deadline } from '@/api/compliance';
import { featureOn } from '@/api/http';
import { allows, dayLabel, momentLabel } from '@/api/practices';
import { todayInRome } from '@/api/sector';
import { fileProblem, isDuplicate, uncertain } from '@/api/send-file';
import {
  describeWasteError,
  WASTE_UNIT_LABELS,
  type RegisterEntry,
  type StockLine,
  type WasteForm,
  type WasteOverview,
  type WasteType,
  type WasteUnit,
} from '@/api/waste';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useSend } from '@/lib/useSend';
import { useMe, useSession } from '@/session/session';

/**
 * Rifiuti: che cosa è in deposito ed entro quando deve uscire, le scadenze, un carico in pochi
 * tocchi, la quarta copia di un FIR quando torna. FIR, conferimenti ed esportazioni stanno nella
 * dashboard.
 */

const PATH = '/moduli/waste_records';

/** Chi può scrivere: per il server un collaboratore legge soltanto. */
const canManage = (me: Me) => me.current.role !== 'MEMBER' && allows(me, 'waste_records.manage');

const amount = (q: string) => Number(q).toLocaleString('it-IT', { maximumFractionDigits: 3 });

function useWaste<T>(part: string, path: string, enabled = true) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  return useQuery({
    queryKey: [...registerKey(orgId, 'waste_records'), part],
    queryFn: () => api<T>(path),
    enabled,
  });
}
const useForms = () => useWaste<WasteForm[]>('forms', '/waste/forms');

export function WastePage({ module }: ModulePageProps) {
  const me = useMe();
  const manages = canManage(me);
  const withDeadlines = featureOn(me, 'deadlines') && allows(me, 'compliance.read');
  const stock = useWaste<StockLine[]>('stock', '/waste/stock');
  const forms = useForms();
  const deadlines = useWaste<Deadline[]>(
    'deadlines',
    deadlinesQuery({ status: 'OPEN', category: 'RIFIUTI' }),
    withDeadlines,
  );
  const inStock = (stock.data ?? []).filter((s) => Number(s.balance) > 0);
  const awaited = (forms.data ?? []).filter((f) => f.state === 'OPEN');
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      {manages && (
        <Link className="documenti-open module__link" to={`${PATH}/nuova`}>
          Nuovo carico
        </Link>
      )}
      {withDeadlines && (
        <Section
          title="Da fare"
          query={deadlines}
          empty={deadlines.data?.length === 0 && 'Nessuna scadenza aperta.'}
        >
          {deadlines.data && deadlines.data.length > 0 && (
            <Rows label="Da fare">
              {deadlines.data.slice(0, 10).map((d) => (
                <Row
                  key={d.id}
                  title={d.title}
                  side={daysLabel(d.daysLeft)}
                  alert={d.daysLeft < 0}
                />
              ))}
            </Rows>
          )}
        </Section>
      )}
      <Section
        title="In deposito"
        query={stock}
        describe={describeWasteError}
        empty={inStock.length === 0 && 'Nessun rifiuto in deposito.'}
      >
        {inStock.length > 0 && (
          <Rows label="In deposito">
            {inStock.map((s) => (
              <Row
                key={`${s.siteId}-${s.typeId}-${s.unit}`}
                title={s.typeDescription}
                notes={[
                  [s.eerCode, s.siteName].filter(Boolean).join(' · '),
                  s.leaveBy && `Da avviare entro il ${dayLabel(s.leaveBy)}`,
                  ...s.warnings,
                ]}
                side={`${amount(s.balance)} ${s.unitLabel}`}
                alert={s.warnings.length > 0}
              />
            ))}
          </Rows>
        )}
      </Section>
      <Section
        title="Quarta copia attesa"
        query={forms}
        describe={describeWasteError}
        empty={awaited.length === 0 && 'Nessun FIR in attesa della quarta copia.'}
      >
        {awaited.length > 0 && (
          <Rows label="Quarta copia attesa">
            {awaited.map((f) => (
              <Row
                key={f.id}
                to={manages ? `${PATH}/${f.id}` : undefined}
                title={`FIR n. ${f.number}`}
                notes={[
                  `${f.typeDescription} · ${amount(f.quantity)} ${f.unitLabel} · ${f.plant.name}`,
                ]}
                side={`entro il ${dayLabel(f.returnDueOn)}`}
                alert={f.overdue}
              />
            ))}
          </Rows>
        )}
      </Section>
    </ModuleFrame>
  );
}

/** Un carico: solo per i rifiuti col codice EER confermato. */
export function WasteLoadPage({ module }: ModulePageProps) {
  const me = useMe();
  const back = useBack(PATH);
  const [saved, setSaved] = useState<{ year: number; number: number } | null>(null);
  const overview = useWaste<WasteOverview>('overview', '/waste');
  const types = useWaste<WasteType[]>('types', '/waste/types');
  if (!canManage(me)) return <Navigate to={PATH} replace />;
  const failed = [overview, types].find((q) => q.isError && !q.data);
  return (
    <ModuleFrame module={module} title="Nuovo carico" backTo={PATH}>
      {saved ? (
        <>
          <Notice>
            Carico scritto nel registro, numero {saved.number}/{saved.year}.
          </Notice>
          <button type="button" className="documenti-open" onClick={back}>
            Torna ai rifiuti
          </button>
          <button type="button" className="documenti-back" onClick={() => setSaved(null)}>
            Scrivi un altro carico
          </button>
        </>
      ) : failed ? (
        <LoadProblem
          error={failed.error}
          describe={describeWasteError}
          onRetry={() => void failed.refetch()}
        />
      ) : overview.data && types.data ? (
        <LoadForm overview={overview.data} types={types.data} onSaved={setSaved} />
      ) : (
        <p className="documenti__status">Caricamento…</p>
      )}
    </ModuleFrame>
  );
}

function LoadForm({
  overview,
  types,
  onSaved,
}: {
  overview: WasteOverview;
  types: WasteType[];
  onSaved: (entry: { year: number; number: number }) => void;
}) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const sites = overview.sites.filter((s) => !s.archivedAt);
  const [siteId, setSiteId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [on, setOn] = useState(todayInRome());
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState<WasteUnit>('KG');
  const [problem, setProblem] = useState<string | null>(null);
  const done = useRef(false);
  const site = siteId || (sites.length === 1 ? sites[0].id : '');
  const choices = types.filter(
    (t) => t.eerCode && t.confirmedAt && !t.archivedAt && (!t.siteId || t.siteId === site),
  );
  const register = useWaste<RegisterEntry[]>('register', '/waste/register', false);
  const save = useSend({
    mutationFn: () =>
      api<{ year: number; number: number }>('/waste/register', {
        method: 'POST',
        body: { siteId: site, typeId, movement: 'LOAD', operationOn: on, quantity, unit },
      }),
    onSuccess: (entry) => {
      done.current = true;
      onSaved(entry);
      void queryClient.invalidateQueries({
        queryKey: registerKey(me.current.orgId, 'waste_records'),
      });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = !site
      ? 'Scegli la sede.'
      : !typeId
        ? 'Scegli il rifiuto.'
        : !on
          ? 'Scegli la data.'
          : quantityProblem(quantity, 'Quantità');
    setProblem(wrong);
    if (wrong) save.reset();
    else save.mutate();
  };
  const latest = [...(register.data ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  if (sites.length === 0) {
    return <p className="documenti-empty">Nessuna sede: si aggiunge dalla dashboard.</p>;
  }
  return (
    <form className="entry-form" noValidate aria-busy={save.isPending} onSubmit={submit}>
      <LeaveGuard when={Boolean(typeId || quantity) || save.isPending} done={done} />
      <fieldset disabled={save.isPending}>
        {sites.length > 1 && (
          <label>
            Sede *
            <select
              value={siteId}
              onChange={(e) => {
                setSiteId(e.target.value);
                setTypeId('');
              }}
            >
              <option value="">—</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Rifiuto *
          <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">—</option>
            {choices.map((t) => (
              <option key={t.id} value={t.id}>
                {t.description} · {t.eerCode}
              </option>
            ))}
          </select>
          {site && choices.length === 0 && (
            <small>Nessun rifiuto con il codice EER confermato: si conferma dalla dashboard.</small>
          )}
        </label>
        <label>
          Data *
          <input
            type="date"
            max={todayInRome()}
            value={on}
            onChange={(e) => setOn(e.target.value)}
          />
        </label>
        <label>
          Quantità *
          <input
            inputMode="decimal"
            autoComplete="off"
            maxLength={20}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </label>
        <label>
          Unità
          <select value={unit} onChange={(e) => setUnit(e.target.value as WasteUnit)}>
            {(Object.keys(WASTE_UNIT_LABELS) as WasteUnit[]).map((u) => (
              <option key={u} value={u}>
                {WASTE_UNIT_LABELS[u]}
              </option>
            ))}
          </select>
        </label>
        {problem ? (
          <Problem>{problem}</Problem>
        ) : (
          save.isError &&
          (uncertain(save.error) ? (
            <Uncertain
              key={save.submittedAt}
              message="Non so se il carico è arrivato: guarda gli ultimi scritti prima di mandarlo di nuovo."
              query={register}
            >
              <ul className="entry-form__latest" aria-label="Ultimi movimenti">
                {latest.map((r) => (
                  <li key={r.id}>
                    {r.number}/{r.year}: {r.movementLabel.toLowerCase()} di {amount(r.quantity)}{' '}
                    {r.unitLabel}, {r.typeDescription}, scritto il {momentLabel(r.createdAt)}
                  </li>
                ))}
                {latest.length === 0 && <li>Il registro è vuoto.</li>}
              </ul>
            </Uncertain>
          ) : (
            <Problem>{describeWasteError(save.error)}</Problem>
          ))
        )}
        <button type="submit" className="documenti-open">
          {save.isPending ? 'Salvataggio…' : 'Scrivi il carico'}
        </button>
        <p className="documenti-note">
          Il carico va nel registro con il suo numero: non si modifica, si annulla con un motivo.
        </p>
      </fieldset>
    </form>
  );
}

/** La quarta copia di un FIR: quando è tornata, il peso accettato, una sua foto. */
export function WasteFormPage({ module, id }: ModulePageProps) {
  const me = useMe();
  const back = useBack(PATH);
  const forms = useForms();
  if (!canManage(me)) return <Navigate to={PATH} replace />;
  const form = forms.data?.find((f) => f.id === id);
  return (
    <ModuleFrame
      module={module}
      title={form ? `FIR n. ${form.number}` : 'Quarta copia'}
      backTo={PATH}
    >
      {forms.isPending && <p className="documenti__status">Caricamento…</p>}
      {forms.isError && !forms.data && (
        <LoadProblem
          error={forms.error}
          describe={describeWasteError}
          onRetry={() => void forms.refetch()}
        />
      )}
      {forms.data && !form && <p className="documenti-empty">Questo FIR non si trova.</p>}
      {form && (
        <p className="documenti__subtitle">
          {form.typeDescription} · {amount(form.quantity)} {form.unitLabel} · trasporto del{' '}
          {dayLabel(form.transportOn)} · {form.plant.name}
        </p>
      )}
      {form?.state === 'OPEN' && <ReturnForm form={form} />}
      {form && form.state !== 'OPEN' && (
        <>
          <Notice>
            {form.state === 'RETURNED'
              ? `Quarta copia registrata${form.returnedOn ? `, tornata il ${dayLabel(form.returnedOn)}` : ''}.${
                  form.quantityDiffers ? ' Il peso accettato è diverso da quello spedito.' : ''
                }`
              : `Questo FIR è «${form.stateLabel}».`}
          </Notice>
          <button type="button" className="documenti-open" onClick={back}>
            Torna ai rifiuti
          </button>
        </>
      )}
    </ModuleFrame>
  );
}

function ReturnForm({ form }: { form: WasteForm }) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const archive = useArchive(`Quarta copia del FIR n. ${form.number}`);
  const [on, setOn] = useState(todayInRome());
  const [accepted, setAccepted] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const done = useRef(false);
  const save = useSend({
    mutationFn: async (again: boolean) => {
      const documentId = photo ? await archive(photo, again) : null;
      return api(`/waste/forms/${form.id}/return`, {
        method: 'POST',
        body: {
          returnedOn: on,
          ...(accepted.trim() ? { acceptedQuantity: accepted.trim() } : {}),
          documentId,
        },
      });
    },
    onSuccess: () => {
      done.current = true;
    },
    // Anche dopo un esito incerto: se è arrivata, la pagina lo mostra da sola.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [me.current.orgId] }),
  });
  const duplicate = isDuplicate(save.error);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = !on
      ? 'Scegli la data.'
      : accepted.trim()
        ? quantityProblem(accepted, 'Quantità accettata')
        : null;
    setProblem(wrong);
    if (wrong) save.reset();
    else save.mutate(duplicate);
  };
  return (
    <form className="entry-form" noValidate aria-busy={save.isPending} onSubmit={submit}>
      <LeaveGuard when={Boolean(accepted || photo) || save.isPending} done={done} />
      <fieldset disabled={save.isPending}>
        <label>
          Tornata il *
          <input
            type="date"
            min={form.transportOn.slice(0, 10)}
            max={todayInRome()}
            value={on}
            onChange={(e) => setOn(e.target.value)}
          />
        </label>
        <label>
          Quantità accettata dall’impianto, se diversa ({form.unitLabel})
          <input
            inputMode="decimal"
            autoComplete="off"
            maxLength={20}
            value={accepted}
            onChange={(e) => setAccepted(e.target.value)}
          />
        </label>
        {canArchive(me) && (
          <div>
            <p className="documenti-note">
              Foto o PDF della quarta copia: va nell’archivio dei documenti, collegata al FIR.
            </p>
            <FilePicker
              busy={save.isPending}
              onFiles={([file]) => {
                const wrong = fileProblem(file);
                setProblem(wrong);
                save.reset();
                if (!wrong) setPhoto(file);
              }}
            />
            {photo && (
              <p className="documenti-note module__wrap" role="status">
                Scelto: {photo.name}{' '}
                <button type="button" className="documenti-back" onClick={() => setPhoto(null)}>
                  Togli
                </button>
              </p>
            )}
          </div>
        )}
        {(problem || save.isError) && (
          <Problem>
            {problem ??
              (uncertain(save.error)
                ? 'Non so se la quarta copia è arrivata. Riprova: non si registra due volte.'
                : describeWasteError(save.error))}
          </Problem>
        )}
        <button type="submit" className="documenti-open">
          {save.isPending
            ? 'Salvataggio…'
            : duplicate
              ? 'Registra comunque con questo file'
              : 'Registra la quarta copia'}
        </button>
      </fieldset>
    </form>
  );
}
