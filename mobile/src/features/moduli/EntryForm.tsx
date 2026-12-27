import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { useBlocker } from 'react-router';

import { Dictate } from './Dictate';
import { registerKey } from './ModuleScreen';

import type { RefObject } from 'react';

import { describeError } from '@/api/http';
import { momentLabel } from '@/api/practices';
import {
  dataToForm,
  formToData,
  linkedChoice,
  maxDateOf,
  missingRequired,
  NOTIFY_KEY,
  PRODUCT_KEY,
  productChoiceLabel,
  productChoicesPath,
  reasonProblem,
  registryChoice,
  sectorPath,
  sectorRecordsQuery,
  todayInRome,
  writeProduct,
  type ProductChoice,
  type SectorField,
  type SectorRecord,
  type SectorRecordKind,
  type SectorRegisterPage,
} from '@/api/sector';
import { uncertain } from '@/api/send-file';
import { ModalDialog } from '@/design-system/ModalDialog';
import { useSettled } from '@/features/documenti/lists';
import { useMe, useSession } from '@/session/session';

type Values = Record<string, string>;

/** Una voce nuova parte dal giorno di oggi. */
const blank = (kind: SectorRecordKind): Values =>
  kind.dateField ? { [kind.dateField]: todayInRome() } : {};

/** Una voce nuova, o la rettifica di una scritta: i campi li dichiara il server. */
export function EntryForm({
  feature,
  register,
  record,
  onSaved,
  onCancel,
}: {
  feature: string;
  register: SectorRegisterPage;
  record?: SectorRecord;
  onSaved: (saved: SectorRecord) => void;
  onCancel: () => void;
}) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const { kinds, people } = register;
  const [kindId, setKindId] = useState(record?.kind ?? kinds[0].kind);
  const kind = kinds.find((k) => k.kind === kindId) ?? kinds[0];
  const [start, setStart] = useState<Values>(() =>
    record ? dataToForm(kind, record.data) : blank(kind),
  );
  const [values, setValues] = useState(start);
  const firstReason = record?.review?.state === 'DRAFT' ? 'Completamento della bozza' : '';
  const [reason, setReason] = useState(firstReason);
  const [problem, setProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Salvato, o lasciato di proposito: da qui in poi uscire non chiede più nulla.
  const done = useRef(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const save = useMutation({
    mutationFn: (draft: boolean) => {
      const data = formToData(kind, values);
      const review = kind.review ? { draft } : {};
      return record
        ? api<SectorRecord>(sectorPath('mobile', feature, record.id), {
            method: 'PATCH',
            body: {
              data,
              reason: reason.trim(),
              ...(record.version ? { expectedVersion: record.version } : {}),
              ...review,
            },
          })
        : api<SectorRecord>(sectorPath('mobile', feature), {
            method: 'POST',
            body: { kind: kind.kind, data, ...review },
          });
    },
    onSuccess: (saved) => {
      done.current = true;
      void queryClient.invalidateQueries({ queryKey: registerKey(me.current.orgId, feature) });
      // Chi è già andato altrove non viene riportato qui.
      if (shown.current) onSaved(saved);
    },
  });
  const lost = save.isError && uncertain(save.error);

  const changed =
    reason !== firstReason ||
    Object.keys({ ...start, ...values }).some((k) => (values[k] ?? '') !== (start[k] ?? ''));
  const unsaved = (changed || save.isPending) && !save.isSuccess;

  const send = (draft: boolean) => {
    const missing = missingRequired(kind, values);
    const wrong = missing
      ? `Compila «${missing.label}».`
      : record
        ? reasonProblem(reason, 'rettifica')
        : null;
    setProblem(wrong);
    if (wrong) save.reset();
    else save.mutate(draft);
  };

  return (
    <form
      className="entry-form"
      noValidate
      aria-busy={save.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        send(false);
      }}
    >
      <LeaveGuard when={unsaved} done={done} />
      {leaving && (
        <LeaveSheet
          onStay={() => setLeaving(false)}
          onLeave={() => {
            done.current = true;
            onCancel();
          }}
        />
      )}
      <fieldset disabled={save.isPending}>
        {!record && kinds.length > 1 && (
          <label>
            Tipo di voce
            <select
              value={kind.kind}
              onChange={(e) => {
                const next = kinds.find((k) => k.kind === e.target.value) ?? kind;
                // Ciò che i due tipi hanno in comune (giorno, appezzamento…) non si riscrive.
                const kept = Object.fromEntries(
                  next.fields.flatMap((f) =>
                    values[f.key] && kind.fields.some((k) => k.key === f.key && k.type === f.type)
                      ? [[f.key, values[f.key]]]
                      : [],
                  ),
                );
                setKindId(next.kind);
                setStart(blank(next));
                setValues({ ...blank(next), ...dataToForm(next, kept) });
                setProblem(null);
                save.reset();
              }}
            >
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind.fields.map((field) => {
          const set = (value: string) => setValues((old) => ({ ...old, [field.key]: value }));
          if (field.key === 'product' && kind.productLink) {
            return (
              <ProductField
                key={field.key}
                kind={kind}
                field={field}
                values={values}
                onChange={setValues}
              />
            );
          }
          const linked =
            registryChoice(kind, field.key, register, values) ??
            linkedChoice(kind, field.key, register.plots ?? [], values);
          if (!linked) {
            return (
              <Field
                key={field.key}
                field={field}
                value={values[field.key] ?? ''}
                max={maxDateOf(kind, field.key)}
                onChange={set}
              />
            );
          }
          return (
            <Fragment key={field.key}>
              <label>
                {nameOf(field)}
                <select
                  value={linked.value}
                  onChange={(e) => setValues(linked.choose(e.target.value))}
                >
                  <option value="">—</option>
                  {linked.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              {linked.other && (
                <Field
                  field={{ ...field, label: `${field.label} (scritto a mano)` }}
                  value={values[field.key] ?? ''}
                  onChange={set}
                />
              )}
            </Fragment>
          );
        })}
        {kind.notify && people.length > 0 && (
          <label>
            {kind.notify}
            <select
              value={values[NOTIFY_KEY] ?? ''}
              onChange={(e) => setValues((old) => ({ ...old, [NOTIFY_KEY]: e.target.value }))}
            >
              <option value="">Nessuna (solo gli amministratori)</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {record && (
          <label>
            Motivo della rettifica *
            <textarea
              value={reason}
              maxLength={500}
              rows={2}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        )}
        {(problem || save.isError) && (
          <p className="access__error" role="alert">
            {problem ??
              (lost
                ? record
                  ? 'Non so se la rettifica è arrivata. Riprova: non si registra due volte.'
                  : 'Non so se la voce è arrivata: controlla qui sotto prima di salvarla di nuovo.'
                : describeError(save.error))}
          </p>
        )}
        {lost && !record && <LatestEntries feature={feature} attempt={save.submittedAt} />}
        <button type="submit" className="documenti-open">
          {save.isPending
            ? 'Salvataggio…'
            : lost
              ? 'Salva di nuovo'
              : kind.review
                ? 'Salva e manda in revisione'
                : 'Salva'}
        </button>
        <div className="file-opener__actions">
          {kind.review && (
            <button type="button" className="documenti-back" onClick={() => send(true)}>
              Salva come bozza
            </button>
          )}
          <button
            type="button"
            className="documenti-back"
            onClick={() => (unsaved ? setLeaving(true) : onCancel())}
          >
            Annulla
          </button>
        </div>
        {kind.review && (
          <p className="documenti-note">
            Una bozza si completa dopo, da qui o dalla dashboard. I campi con * servono comunque.
          </p>
        )}
      </fieldset>
    </form>
  );
}

const nameOf = (field: SectorField) => `${field.label}${field.required ? ' *' : ''}`;

function Field({
  field,
  value,
  max,
  onChange,
}: {
  field: SectorField;
  value: string;
  max?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const long = field.key === 'notes' || (field.type === 'text' && (field.maxLength ?? 0) >= 300);
  return (
    <div className="entry-form__field">
      <label htmlFor={id}>{nameOf(field)}</label>
      {field.type === 'choice' ? (
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : long ? (
        <textarea
          id={id}
          value={value}
          rows={3}
          maxLength={field.maxLength}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          id={id}
          type={field.type === 'date' ? 'date' : 'text'}
          inputMode={field.type === 'number' ? 'decimal' : undefined}
          maxLength={field.type === 'text' ? field.maxLength : undefined}
          max={max}
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {long && (
        <Dictate
          label={field.label}
          onText={(heard) => {
            const joined = value.trim() ? `${value.trimEnd()} ${heard}` : heard;
            onChange(field.maxLength ? joined.slice(0, field.maxLength) : joined);
          }}
        />
      )}
    </div>
  );
}

/** Il prodotto dal catalogo, o scritto a mano. */
function ProductField({
  kind,
  field,
  values,
  onChange,
}: {
  kind: SectorRecordKind;
  field: SectorField;
  values: Values;
  onChange: (values: Values) => void;
}) {
  const { api } = useSession();
  const text = values.product ?? '';
  const q = useSettled(text);
  const listId = useId();
  const chosen = Boolean(values[PRODUCT_KEY]);
  const choices = useQuery({
    queryKey: ['product-choices', kind.kind, q],
    queryFn: () => api<ProductChoice[]>(productChoicesPath('mobile', q, kind.productLink ?? [])),
    enabled: q.length >= 2 && !chosen,
    retry: false,
  });
  const list = choices.data ?? [];
  return (
    <label>
      {nameOf(field)}
      <input
        type="text"
        list={listId}
        maxLength={field.maxLength}
        autoComplete="off"
        value={text}
        onChange={(e) => onChange(writeProduct(values, e.target.value, list))}
      />
      <datalist id={listId}>
        {list.map((c) => (
          <option key={c.id} value={productChoiceLabel(c)} />
        ))}
      </datalist>
      <small>
        {chosen
          ? 'Dal catalogo'
          : text.trim()
            ? 'Non scelto dal catalogo: sarà da verificare'
            : 'Scrivi almeno 2 lettere per cercare'}
      </small>
    </label>
  );
}

/** Dopo un salvataggio dall'esito incerto: le ultime voci scritte, per vedere se c'è già. */
function LatestEntries({ feature, attempt }: { feature: string; attempt: number }) {
  const me = useMe();
  const { api } = useSession();
  const latest = useQuery({
    queryKey: [...registerKey(me.current.orgId, feature), 'latest', attempt],
    queryFn: () =>
      api<SectorRegisterPage>(sectorRecordsQuery('mobile', feature, { limit: 100 })).then((page) =>
        page.items
          .filter((r) => r.mine)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 3),
      ),
    staleTime: 0,
  });
  if (!latest.data) {
    return (
      <div className="documenti-note">
        {latest.isError ? 'Non riesco a leggere le tue ultime voci.' : 'Leggo le tue ultime voci…'}
        {latest.isError && (
          <button type="button" className="documenti-back" onClick={() => void latest.refetch()}>
            Controlla di nuovo
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="documenti-note">
      <p>Le tue ultime voci salvate:</p>
      <ul className="entry-form__latest" aria-label="Le tue ultime voci">
        {latest.data.map((r) => (
          <li key={r.id}>
            {r.title}, {r.kindLabel.toLowerCase()}, scritta il {momentLabel(r.createdAt)} alle{' '}
            {new Date(r.createdAt).toLocaleTimeString('it-IT', {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </li>
        ))}
        {latest.data.length === 0 && <li>Nessuna.</li>}
      </ul>
    </div>
  );
}

/** Lasciando la pagina con dati non salvati si chiede prima, anche con «indietro» del telefono. */
function LeaveGuard({ when, done }: { when: boolean; done: RefObject<boolean> }) {
  const blocker = useBlocker(() => when && !done.current);
  useEffect(() => {
    if (!when) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [when]);
  if (blocker.state !== 'blocked') return null;
  return <LeaveSheet onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} />;
}

function LeaveSheet({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  return (
    <ModalDialog labelledBy="uscita-titolo" variant="sheet" onClose={onStay}>
      <h2 id="uscita-titolo" className="modal__title">
        Esci senza salvare?
      </h2>
      <p className="modal__note">Quello che hai scritto si perde.</p>
      <button type="button" className="documenti-open" onClick={onStay}>
        Resta qui
      </button>
      <button type="button" className="documenti-back" onClick={onLeave}>
        Esci senza salvare
      </button>
    </ModalDialog>
  );
}
