import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { Link, Navigate, useParams } from 'react-router';

import { describeError, miniAppSectorFeatures, type Me } from '../api/client';
import {
  dataToForm,
  fileSizeLabel,
  formToData,
  linkedChoice,
  missingRequired,
  NOTIFY_KEY,
  PRODUCT_KEY,
  productChoiceLabel,
  maxDateOf,
  productChoicesPath,
  reasonProblem,
  registryChoice,
  REVIEW_STATE_LABELS,
  sectorFilePath,
  sectorPath,
  sectorRecordsQuery,
  sectorVoidPath,
  writeProduct,
  type ProductChoice,
  type SectorPerson,
  type SectorPlot,
  type SectorRecord,
  type SectorRecordKind,
  type SectorRegisterPage,
} from '../api/sector';
import { DictateButton, isDictatable, withDictated } from '../components/DictateButton';
import { fromLabel, LabelInUse, readsLabel } from '../components/LabelInUse';
import { LabelReader } from '../components/LabelReader';
import { SignButton } from '../components/SignButton';
import { useSession } from '../session/session';

import { ExciseScreen } from './ExciseScreen';
import { FoodSafetyScreen } from './FoodSafetyScreen';
import { BackIcon, DocIcon, PlusIcon } from './icons';
import { WasteScreen } from './WasteScreen';
import { WineryScreen } from './WineryScreen';

import { useMutation } from '@/hooks/use-mutation';

type View = { mode: 'list' } | { mode: 'new' } | { mode: 'edit'; record: SectorRecord };

/** dd/mm from an ISO date, for the short lines of the list. */
const shortDate = (iso: string) => iso.slice(0, 10).split('-').reverse().slice(0, 2).join('/');

function whenLabel(record: SectorRecord): string {
  if (record.dueDate && record.daysLeft !== null) {
    if (record.daysLeft < 0) return 'scaduta';
    if (record.daysLeft === 0) return 'scade oggi';
    if (record.daysLeft <= 60) return `tra ${record.daysLeft} gg`;
    return `scade ${shortDate(record.dueDate)}`;
  }
  return record.occurredOn ? shortDate(record.occurredOn) : '';
}

/**
 * A function of the sector in the Mini App: a function still being built says so; a built one is
 * its register, short, with a quick entry from the phone (e.g. a treatment just done in the field).
 */
export function SectorScreen({ me }: { me: Me }) {
  const { featureId } = useParams();
  const feature = miniAppSectorFeatures(me).find((f) => f.id === featureId);
  if (!feature) return <Navigate to="/tg" replace />;
  // Fase 7B-3: waste has a screen of its own (stock, deadlines, loads, fourth copies).
  if (feature.ready && feature.id === 'waste_records') {
    return <WasteScreen me={me} label={feature.label} />;
  }
  // Fase 7C-2: HACCP has a screen of its own (readings due, a quick reading, open NCs).
  if (feature.ready && feature.id === 'food_safety') {
    return <FoodSafetyScreen me={me} label={feature.label} />;
  }
  // Fase 7D-3b: the cellar has a screen of its own, read only.
  if (feature.ready && feature.id === 'winery') {
    return <WineryScreen me={me} label={feature.label} />;
  }
  // Fase ART-A4b: the excise refund has a screen of its own (invoices, photos, vehicles, km).
  if (feature.ready && feature.id === 'excise_refund') {
    return <ExciseScreen me={me} label={feature.label} />;
  }
  if (feature.ready)
    return <SectorRegisterScreen key={feature.id} me={me} featureId={feature.id} />;
  return (
    <>
      <Head title={feature.label} />
      <section className="ma-list" aria-label={feature.label}>
        <p>{feature.description}</p>
        <p className="ma-muted">
          In preparazione: la tua organizzazione l’ha attivata e comparirà qui appena pronta.
        </p>
      </section>
    </>
  );
}

function Head({
  title,
  onBack,
  action,
}: {
  title: string;
  onBack?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <header className="ma-panel-head">
      {onBack ? (
        <button type="button" className="ma-iconbtn" aria-label="Torna all’elenco" onClick={onBack}>
          <BackIcon />
        </button>
      ) : (
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
      )}
      <h1>{title}</h1>
      {action ?? <span style={{ width: 44 }} aria-hidden="true" />}
    </header>
  );
}

function SectorRegisterScreen({ me, featureId }: { me: Me; featureId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>({ mode: 'list' });
  const key = ['miniapp', 'sector', me.current.orgId, featureId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<SectorRegisterPage>(sectorRecordsQuery('miniapp', featureId, { limit: 30 })),
  });
  const register = query.data;
  const label =
    register?.feature.label ?? miniAppSectorFeatures(me).find((f) => f.id === featureId)?.label;
  const back = () => setView({ mode: 'list' });
  const saved = async () => {
    back();
    await queryClient.invalidateQueries({ queryKey: key });
  };

  if (register && view.mode !== 'list') {
    return (
      <>
        <Head title={view.mode === 'new' ? 'Nuova voce' : view.record.kindLabel} onBack={back} />
        <section className="ma-list">
          <EntryForm
            featureId={featureId}
            kinds={register.kinds}
            people={register.people}
            plots={register.plots ?? []}
            registry={{ operators: register.operators, equipment: register.equipment }}
            record={view.mode === 'edit' ? view.record : undefined}
            canManage={register.canManage}
            canVoid={register.canVoid ?? register.canManage}
            onDone={saved}
          />
          {view.mode === 'edit' && (
            <EntryFiles
              featureId={featureId}
              record={view.record}
              canManage={register.canManage}
              onChange={async (record) => {
                setView({ mode: 'edit', record });
                await queryClient.invalidateQueries({ queryKey: key });
              }}
            />
          )}
        </section>
      </>
    );
  }

  return (
    <>
      <Head
        title={label ?? 'Registro'}
        action={
          register?.canManage ? (
            <button
              type="button"
              className="ma-iconbtn"
              aria-label="Nuova voce"
              onClick={() => setView({ mode: 'new' })}
            >
              <PlusIcon />
            </button>
          ) : undefined
        }
      />
      {query.isError && (
        <p className="ma-message error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="ma-muted">Caricamento…</p>}
      {register && (
        <section className="ma-list" aria-label={register.feature.label}>
          {register.items.map((r) => (
            <button
              key={r.id}
              type="button"
              className="ma-row"
              onClick={() => setView({ mode: 'edit', record: r })}
            >
              <DocIcon size={20} />
              <span className="ma-row-title">
                {r.title}
                <small className="ma-row-sub">
                  {r.kindLabel}
                  {r.review && !r.voided ? ` · ${REVIEW_STATE_LABELS[r.review.state]}` : ''}
                </small>
              </span>
              <span className={`ma-row-when${(r.daysLeft ?? 0) < 0 ? ' error' : ''}`}>
                {whenLabel(r)}
              </span>
            </button>
          ))}
          {register.items.length === 0 && (
            <p className="ma-muted">
              {register.canManage
                ? 'Nessuna voce: aggiungi la prima con +.'
                : 'Nessuna voce da mostrare.'}
            </p>
          )}
          {register.total > register.items.length && (
            <p className="ma-muted">
              Qui vedi le ultime {register.items.length} voci su {register.total}: l’elenco completo
              è nella dashboard.
            </p>
          )}
        </section>
      )}
    </>
  );
}

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

/** Fase 4A-1: «Prodotto» with the matching products of the catalog (see the dashboard). */
function MiniProductField({
  kind,
  label,
  disabled,
  values,
  onChange,
}: {
  kind: SectorRecordKind;
  label: string;
  disabled: boolean;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { api } = useSession();
  const text = values.product ?? '';
  const q = text.trim();
  const choices = useQuery({
    queryKey: ['product-choices', 'miniapp', q],
    queryFn: () => api<ProductChoice[]>(productChoicesPath('miniapp', q, kind.productLink ?? [])),
    enabled: q.length >= 2 && !disabled,
    retry: false,
  });
  const list = choices.data ?? [];
  const listId = `ma-products-${kind.kind}`;
  return (
    <label>
      {label}
      <input
        type="text"
        list={listId}
        maxLength={160}
        value={text}
        readOnly={disabled}
        onChange={(e) => onChange(writeProduct(values, e.target.value, list))}
      />
      <datalist id={listId}>
        {list.map((c) => (
          <option key={c.id} value={productChoiceLabel(c)} />
        ))}
      </datalist>
      <small>
        {values[PRODUCT_KEY]
          ? 'Dal catalogo'
          : q
            ? 'Non scelto dal catalogo: sarà da verificare'
            : 'Scrivi almeno 2 lettere per cercare'}
      </small>
    </label>
  );
}

function EntryForm({
  featureId,
  kinds,
  people,
  plots,
  registry,
  record,
  canManage,
  canVoid,
  onDone,
}: {
  featureId: string;
  kinds: readonly SectorRecordKind[];
  people: readonly SectorPerson[];
  /** Fase 3D: the plots of the company, for the field book. */
  plots: readonly SectorPlot[];
  registry: {
    operators?: SectorRegisterPage['operators'];
    equipment?: SectorRegisterPage['equipment'];
  };
  record?: SectorRecord;
  canManage: boolean;
  canVoid: boolean;
  onDone: () => Promise<void>;
}) {
  const { api } = useSession();
  const [kindId, setKindId] = useState(record?.kind ?? kinds[0]?.kind ?? '');
  const kind = kinds.find((k) => k.kind === kindId) ?? kinds[0];
  const initial = (k: SectorRecordKind) =>
    record ? dataToForm(k, record.data) : k.dateField ? { [k.dateField]: today() } : {};
  const [values, setValues] = useState<Record<string, string>>(() => initial(kind));
  const [problem, setProblem] = useState<string | null>(null);
  // A correction and a voiding say why: the entry keeps its history, it is never deleted.
  const [reason, setReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  // SPE F8b: the label the form was filled in from, closed by the save of the entry.
  const [readingId, setReadingId] = useState<string | null>(null);
  const expected = record?.version ? { expectedVersion: record.version } : {};

  const save = useMutation({
    mutationFn: () => {
      const data = formToData(kind, values);
      return record
        ? api(sectorPath('miniapp', featureId, record.id), {
            method: 'PATCH',
            body: { data, reason: reason.trim(), ...expected },
          })
        : api(sectorPath('miniapp', featureId), {
            method: 'POST',
            body: {
              kind: kind.kind,
              data,
              ...(readingId ? { perceptionDraftId: readingId } : {}),
            },
          });
    },
    onSuccess: onDone,
  });
  const voidIt = useMutation({
    mutationFn: () =>
      api(sectorVoidPath('miniapp', featureId, record!.id), {
        method: 'POST',
        body: { reason: reason.trim(), ...expected },
      }),
    onSuccess: onDone,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const missing = missingRequired(kind, values);
    if (missing) {
      setProblem(`Compila «${missing.label}».`);
      return;
    }
    const noReason = record ? reasonProblem(reason, 'rettifica') : null;
    if (noReason) {
      setProblem(noReason);
      return;
    }
    setProblem(null);
    save.mutate();
  };
  const confirmVoid = () => {
    const noReason = reasonProblem(reason, 'annullamento');
    setProblem(noReason);
    if (!noReason) voidIt.mutate();
  };

  return (
    <form className="ma-form" onSubmit={submit}>
      {!record && kinds.length > 1 && (
        <label>
          Tipo di voce
          <select
            value={kindId}
            onChange={(e) => {
              const next = kinds.find((k) => k.kind === e.target.value) ?? kind;
              setKindId(next.kind);
              setValues(initial(next));
              setReadingId(null);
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
      {!record &&
        canManage &&
        readsLabel(featureId, kind) &&
        (readingId ? (
          <LabelInUse mini onRemove={() => setReadingId(null)} />
        ) : (
          <LabelReader
            title="Fotografa l’etichetta"
            channel="tma"
            doneLabel="Usa nel trattamento"
            onUse={(draft) => {
              setValues((old) => fromLabel(old, draft));
              setReadingId(draft.id);
            }}
          />
        ))}
      {kind.fields.map((field) => {
        const value = values[field.key] ?? '';
        const set = (v: string) => setValues((old) => ({ ...old, [field.key]: v }));
        const label = `${field.label}${field.required ? ' *' : ''}`;
        // Fase 4A-1: the product from the catalog, or written by hand.
        if (field.key === 'product' && kind.productLink) {
          return (
            <MiniProductField
              key={field.key}
              kind={kind}
              label={label}
              disabled={!canManage}
              values={values}
              onChange={setValues}
            />
          );
        }
        // Fase 3D: plot and crop from the land and the crop plan; Fase 4A-2: operator and
        // equipment of the company; or written by hand.
        const linked =
          registryChoice(kind, field.key, registry, values) ??
          linkedChoice(kind, field.key, plots, values);
        if (linked) {
          return (
            <Fragment key={field.key}>
              <label>
                {label}
                <select
                  value={linked.value}
                  disabled={!canManage}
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
                <label>
                  {`${field.label} (scritto a mano)`}
                  <input
                    type="text"
                    maxLength={field.maxLength}
                    value={value}
                    readOnly={!canManage}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
              )}
            </Fragment>
          );
        }
        const control = (
          <label key={field.key}>
            {label}
            {field.type === 'choice' ? (
              <select value={value} disabled={!canManage} onChange={(e) => set(e.target.value)}>
                <option value="">—</option>
                {(field.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : field.key === 'notes' ? (
              <textarea
                value={value}
                maxLength={field.maxLength}
                readOnly={!canManage}
                onChange={(e) => set(e.target.value)}
              />
            ) : (
              <input
                type={field.type === 'date' ? 'date' : 'text'}
                inputMode={field.type === 'number' ? 'decimal' : undefined}
                maxLength={field.type === 'text' ? field.maxLength : undefined}
                max={maxDateOf(kind, field.key)}
                value={value}
                readOnly={!canManage}
                onChange={(e) => set(e.target.value)}
              />
            )}
            {canManage && isDictatable(field) && (
              <DictateButton
                variant="miniapp"
                onText={(heard) => set(withDictated(value, heard, field.maxLength))}
              />
            )}
          </label>
        );
        // A temperature may be below zero, and the keyboard of an iPhone has no minus sign (M11).
        return canManage && field.type === 'number' && (field.min ?? 0) < 0 ? (
          <div key={field.key} className="sign-row">
            {control}
            <SignButton
              value={value}
              onChange={set}
              label={`Sotto zero: ${field.label}`}
              className=""
            />
          </div>
        ) : (
          control
        );
      })}
      {kind.notify && people.length > 0 && (
        <label>
          {kind.notify}
          <select
            value={values[NOTIFY_KEY] ?? ''}
            disabled={!canManage}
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
      {canManage && record && (
        <label>
          {voiding ? 'Motivo dell’annullamento *' : 'Motivo della rettifica *'}
          <textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      {(problem || save.isError || voidIt.isError) && (
        <p className="ma-message error" role="alert">
          {problem ?? describeError(save.error ?? voidIt.error)}
        </p>
      )}
      {canManage && !voiding && (
        <button type="submit" className="ma-primary" disabled={save.isPending}>
          {save.isPending ? 'Salvataggio…' : record ? 'Salva la rettifica' : 'Salva'}
        </button>
      )}
      {canVoid &&
        record &&
        (voiding ? (
          <div className="ma-actions-row">
            <button
              type="button"
              className="ma-primary danger"
              disabled={voidIt.isPending}
              onClick={confirmVoid}
            >
              Annulla la voce
            </button>
            <button
              type="button"
              className="ma-link"
              onClick={() => {
                setVoiding(false);
                setProblem(null);
              }}
            >
              Indietro
            </button>
          </div>
        ) : (
          <button type="button" className="ma-link" onClick={() => setVoiding(true)}>
            Annulla questa voce
          </button>
        ))}
      {canVoid && record && voiding && (
        <p className="ma-muted">
          La voce resta nel registro come annullata, con i suoi file e il suo storico.
        </p>
      )}
    </form>
  );
}

/**
 * The files of an entry in the Mini App: what is attached, and a photo or a PDF to add (the
 * camera opens on the phone). Downloading is in the dashboard.
 */
function EntryFiles({
  featureId,
  record,
  canManage,
  onChange,
}: {
  featureId: string;
  record: SectorRecord;
  canManage: boolean;
  onChange: (record: SectorRecord) => Promise<void>;
}) {
  const { api } = useSession();
  const [inputKey, setInputKey] = useState(0);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api<SectorRecord>(sectorFilePath('miniapp', featureId, record.id), {
        method: 'POST',
        form,
      });
    },
    onSuccess: async (updated) => {
      setInputKey((k) => k + 1);
      await onChange(updated);
    },
  });
  return (
    <div className="ma-form" aria-label="File allegati">
      <h2>File allegati</h2>
      {record.attachments.length === 0 ? (
        <p className="ma-muted">Nessun file.</p>
      ) : (
        record.attachments.map((a) => (
          <p key={a.id} className="ma-message">
            📎 {a.fileName} · {fileSizeLabel(a.fileSize)}
          </p>
        ))
      )}
      {canManage && (
        <label>
          {upload.isPending ? 'Caricamento…' : 'Aggiungi una foto o un PDF'}
          <input
            key={inputKey}
            type="file"
            accept="image/*,application/pdf"
            disabled={upload.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
            }}
          />
        </label>
      )}
      {upload.isError && (
        <p className="ma-message error" role="alert">
          {describeError(upload.error)}
        </p>
      )}
    </div>
  );
}
