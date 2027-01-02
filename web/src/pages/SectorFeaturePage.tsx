import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useMemo, useState, type FormEvent } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';

import {
  dashboardSectorFeatures,
  describeError,
  SECTOR_PAGES,
  type Me,
  allows,
  allowsAll,
} from '../api/client';
import { daysLabel, isoToItalian } from '../api/compliance';
import { romeDay } from '../api/delegations';
import {
  dataToForm,
  fieldValueLabel,
  fileSizeLabel,
  formToData,
  linkedChoice,
  missingRequired,
  NOTIFY_KEY,
  PRODUCT_KEY,
  productChoiceLabel,
  productChoicesPath,
  reasonProblem,
  registryChoice,
  saveBlob,
  sectorExportPath,
  sectorFilePath,
  sectorPath,
  sectorRecordsQuery,
  sectorVersionsPath,
  sectorVoidPath,
  sectorReviewPath,
  maxDateOf,
  reviewable,
  REVIEW_STATE_LABELS,
  type ReviewState,
  VERSION_ACTIONS,
  versionChanges,
  writeProduct,
  type ProductChoice,
  type SectorChannel,
  type SectorExportFormat,
  type SectorField,
  type SectorFilters,
  type SectorPerson,
  type SectorPlot,
  type SectorRecord,
  type SectorRecordKind,
  type SectorRecordState,
  type SectorRecordVersion,
  type SectorRegisterPage,
} from '../api/sector';
import { DataTable, type DataColumn } from '../components/DataTable';
import { DictateButton, isDictatable, withDictated } from '../components/DictateButton';
import { fromLabel, LabelInUse, readsLabel } from '../components/LabelInUse';
import { LabelReader } from '../components/LabelReader';
import { SignButton } from '../components/SignButton';
import { useSession } from '../session/session';

import { RegisterControls, ReviewBadge, ReviewForm } from './RegisterReview';
import { UploadLinksBox } from './UploadLinks';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useMutation } from '@/hooks/use-mutation';

/**
 * A function of the organization's sector turned on from the console. A built function is a
 * register (entries with the fields the server declares); one still being built says what it will
 * do; a function not on in the dashboard goes back home.
 */
export function SectorFeaturePage({ me }: { me: Me }) {
  const { featureId } = useParams();
  const feature = dashboardSectorFeatures(me).find((f) => f.id === featureId);
  if (!feature) return <Navigate to="/" replace />;
  // A page of its own, not a register: the phone app links every module here (M10c).
  if (feature.id in SECTOR_PAGES) return <Navigate to={SECTOR_PAGES[feature.id]} replace />;
  if (feature.ready) return <SectorRegister key={feature.id} me={me} featureId={feature.id} />;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-2xl font-semibold tracking-tight">{feature.label}</h1>
        <Badge variant="outline" className="px-1.5 text-muted-foreground">
          in preparazione
        </Badge>
      </div>
      <p className="m-0">{feature.description}</p>
      <p className="m-0 text-muted-foreground">
        Questa funzione è stata attivata per la tua organizzazione ed è in preparazione: comparirà
        qui, e nella Mini App di Telegram, appena sarà pronta.
      </p>
    </div>
  );
}

/**
 * MF8: a register of another organization through a delegation received, with the name of that
 * organization always in view and only the delegated operations offered.
 */
export function DelegatedRegisterPage({ me }: { me: Me }) {
  const { grantId = '', featureId = '' } = useParams();
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0">
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      <SectorRegister
        key={`${grantId}:${featureId}`}
        me={me}
        featureId={featureId}
        channel={{ grantId }}
      />
    </div>
  );
}

type Editing = { mode: 'new'; kind: string } | { mode: 'edit'; record: SectorRecord } | null;

function SectorRegister({
  me,
  featureId,
  channel = 'dashboard',
}: {
  me: Me;
  featureId: string;
  channel?: SectorChannel;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  // M10e-1: «Dati raccolti» opens the register on the entries that wait (?revisione=DRAFT).
  const [params] = useSearchParams();
  const asked = params.get('revisione');
  const [filters, setFilters] = useState<
    Required<Pick<SectorFilters, 'page' | 'limit'>> & SectorFilters
  >({
    page: 1,
    limit: 20,
    kind: '',
    state: '',
    search: '',
    from: '',
    to: '',
    ...(asked && asked in REVIEW_STATE_LABELS ? { review: asked as ReviewState } : {}),
  });
  const [editing, setEditing] = useState<Editing>(null);
  // Fase 1A: an entry is voided with a reason, never deleted; its history can always be read.
  const [voiding, setVoiding] = useState<SectorRecord | null>(null);
  const [history, setHistory] = useState<SectorRecord | null>(null);
  // Fase 4B: approving an entry or sending it back.
  const [reviewing, setReviewing] = useState<{
    record: SectorRecord;
    mode: 'approve' | 'send-back';
  } | null>(null);
  const key = [
    'sector',
    me.current.orgId,
    featureId,
    typeof channel === 'object' ? `grant:${channel.grantId}` : channel,
  ];

  const query = useQuery({
    queryKey: [...key, filters],
    queryFn: () => api<SectorRegisterPage>(sectorRecordsQuery(channel, featureId, filters)),
    placeholderData: keepPreviousData,
  });
  const register = query.data;
  const kinds = register?.kinds ?? [];
  // Through a delegation, only what it allows (voiding with its DELETE); files are never removed
  // there.
  const ops = register?.delegation?.operations;
  const can = {
    create: ops ? ops.includes('CREATE') : register?.canManage === true,
    edit: ops ? ops.includes('UPDATE') : register?.canManage === true,
    void: register?.canVoid === true,
    removeFile: ops ? false : register?.canManage === true,
    export: ops ? ops.includes('EXPORT') : register?.canExport !== false,
    review: register?.review?.canReview === true,
  };
  const open = (
    panel: 'edit' | 'void' | 'history' | 'approve' | 'send-back',
    record: SectorRecord,
  ) => {
    setEditing(panel === 'edit' ? { mode: 'edit', record } : null);
    setVoiding(panel === 'void' ? record : null);
    setHistory(panel === 'history' ? record : null);
    setReviewing(panel === 'approve' || panel === 'send-back' ? { record, mode: panel } : null);
  };
  const submit = useMutation({
    mutationFn: (record: SectorRecord) =>
      api(sectorReviewPath(channel, featureId, record.id, 'submit'), { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const hasExpiry = kinds.some((k) => k.dueField);
  const expiring = useQuery({
    queryKey: [...key, 'expiring'],
    queryFn: () =>
      api<SectorRegisterPage>(
        sectorRecordsQuery(channel, featureId, { expiringWithinDays: 60, limit: 5 }),
      ),
    enabled: hasExpiry,
  });

  const columns = useMemo<Array<DataColumn<SectorRecord>>>(
    () => [
      {
        id: 'date',
        header: 'Data',
        meta: { label: 'Data', className: 'whitespace-nowrap' },
        cell: ({ row }) => (row.original.occurredOn ? isoToItalian(row.original.occurredOn) : '—'),
      },
      {
        id: 'kind',
        header: 'Tipo',
        meta: { label: 'Tipo' },
        cell: ({ row }) => row.original.kindLabel,
      },
      {
        id: 'title',
        header: 'Voce',
        enableHiding: false,
        meta: { label: 'Voce' },
        cell: ({ row }) => <EntrySummary record={row.original} kinds={kinds} />,
      },
      ...(hasExpiry
        ? [
            {
              id: 'due',
              header: 'Scadenza',
              meta: { label: 'Scadenza', className: 'whitespace-nowrap' },
              cell: ({ row }: { row: { original: SectorRecord } }) =>
                row.original.dueDate ? (
                  <span>
                    {isoToItalian(row.original.dueDate)}
                    <br />
                    <span
                      className={
                        (row.original.daysLeft ?? 0) < 0
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                      }
                    >
                      {daysLabel(row.original.daysLeft ?? 0)}
                    </span>
                  </span>
                ) : (
                  '—'
                ),
            } satisfies DataColumn<SectorRecord>,
          ]
        : []),
      {
        id: 'author',
        header: 'Inserita da',
        meta: { label: 'Inserita da' },
        cell: ({ row }) => row.original.author?.email ?? '—',
      },
      {
        id: 'actions',
        header: 'Azioni',
        enableHiding: false,
        meta: { label: 'Azioni', className: 'whitespace-nowrap' },
        cell: ({ row }) => {
          const record = row.original;
          const state = record.voided ? null : record.review?.state;
          return (
            <span className="flex flex-wrap gap-2">
              {can.review && reviewable(record) && (
                <Button
                  type="button"
                  size="sm"
                  aria-label={`Approva ${record.title}`}
                  onClick={() => open('approve', record)}
                >
                  Approva
                </Button>
              )}
              {can.review && state && state !== 'DRAFT' && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Rimanda indietro ${record.title}`}
                  onClick={() => open('send-back', record)}
                >
                  Rimanda indietro
                </Button>
              )}
              {can.edit && state === 'DRAFT' && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Invia in revisione ${record.title}`}
                  disabled={submit.isPending}
                  onClick={() => submit.mutate(record)}
                >
                  Invia in revisione
                </Button>
              )}
              {can.edit && !record.voided && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Rettifica ${record.title}`}
                  onClick={() => open('edit', record)}
                >
                  Rettifica
                </Button>
              )}
              {can.void && !record.voided && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Annulla ${record.title}`}
                  onClick={() => open('void', record)}
                >
                  Annulla voce
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Storico di ${record.title}`}
                onClick={() => open('history', record)}
              >
                Storico
              </Button>
            </span>
          );
        },
      },
    ],
    // `open` only sets state: not a dependency.
    [hasExpiry, kinds, can.edit, can.void, can.review, submit.isPending],
  );

  const set = (patch: Partial<SectorFilters>) => setFilters((f) => ({ ...f, page: 1, ...patch }));

  return (
    <div className="flex flex-col gap-4">
      {register?.delegation && (
        <p className="notice banner m-0" role="note">
          Stai lavorando sul registro di <strong>{register.delegation.grantorName}</strong> per
          delega, fino al {isoToItalian(romeDay(register.delegation.validUntil))}. Ogni operazione
          resta nel suo registro attività.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-2xl font-semibold tracking-tight">
            {register?.feature.label ?? 'Registro'}
            {register?.delegation ? ` di ${register.delegation.grantorName}` : ''}
          </h1>
          {register && <p className="m-0 text-muted-foreground">{register.feature.description}</p>}
          {/* Fase 4A-1: the products to choose in the entries of the field book. */}
          {featureId === 'field_book' && channel === 'dashboard' && (
            <p className="m-0 flex gap-3">
              <Link to="/prodotti">Prodotti del quaderno</Link>
              <Link to="/attrezzature">Attrezzature e operatori</Link>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {register && register.total > 0 && can.export && (
            <ExportButtons
              channel={channel}
              featureId={featureId}
              filters={filters}
              // Fase 4B: a recorded export shows in the list of the register.
              onExported={() => queryClient.invalidateQueries({ queryKey: [...key, 'exports'] })}
            />
          )}
          {can.create && kinds.length > 0 && (
            <Button type="button" onClick={() => setEditing({ mode: 'new', kind: kinds[0].kind })}>
              Nuova voce
            </Button>
          )}
        </div>
      </div>

      {query.isError && (
        <p className="error m-0" role="alert">
          {describeError(query.error)}
        </p>
      )}

      {editing && register && (
        <EntryForm
          channel={channel}
          featureId={featureId}
          kinds={kinds}
          people={register.people}
          plots={register.plots ?? []}
          registry={{ operators: register.operators, equipment: register.equipment }}
          editing={editing}
          onDone={async () => {
            setEditing(null);
            await queryClient.invalidateQueries({ queryKey: key });
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {voiding && (
        <VoidForm
          channel={channel}
          featureId={featureId}
          record={voiding}
          onDone={async () => {
            setVoiding(null);
            await queryClient.invalidateQueries({ queryKey: key });
          }}
          onCancel={() => setVoiding(null)}
        />
      )}
      {reviewing && (
        <ReviewForm
          channel={channel}
          featureId={featureId}
          record={reviewing.record}
          mode={reviewing.mode}
          onDone={async () => {
            setReviewing(null);
            await queryClient.invalidateQueries({ queryKey: key });
          }}
          onCancel={() => setReviewing(null)}
        />
      )}
      {submit.isError && (
        <p className="error m-0" role="alert">
          {describeError(submit.error)}
        </p>
      )}
      {register?.review && channel === 'dashboard' && (
        <RegisterControls featureId={featureId} review={register.review} registerKey={key} />
      )}
      {history && (
        <EntryHistory
          channel={channel}
          featureId={featureId}
          record={history}
          kind={kinds.find((k) => k.kind === history.kind)}
          onClose={() => setHistory(null)}
        />
      )}
      {editing?.mode === 'edit' && register && (
        <EntryFiles
          channel={channel}
          featureId={featureId}
          record={editing.record}
          canManage={can.edit}
          canRemove={can.removeFile}
          onChange={async (record) => {
            setEditing({ mode: 'edit', record });
            await queryClient.invalidateQueries({ queryKey: key });
          }}
        />
      )}
      {/* Fase b: links for external people, by staff, on the organization's own register. */}
      {editing?.mode === 'edit' &&
        register &&
        channel === 'dashboard' &&
        allows(me, 'document.create') &&
        allowsAll(me, 'document.manage') &&
        !editing.record.voided && (
          <UploadLinksBox
            target={{ kind: 'record', feature: featureId, recordId: editing.record.id }}
            title={editing.record.title}
          />
        )}

      {hasExpiry && expiring.data && expiring.data.total > 0 && (
        <section aria-labelledby="expiring" className="rounded-lg border p-4">
          <h2 id="expiring" className="m-0 mb-2 text-base font-semibold">
            In scadenza nei prossimi 60 giorni ({expiring.data.total})
          </h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {expiring.data.items.map((r) => (
              <li key={r.id}>
                <span className="font-medium">{r.title}</span> —{' '}
                {r.dueDate && isoToItalian(r.dueDate)}{' '}
                <span
                  className={(r.daysLeft ?? 0) < 0 ? 'text-destructive' : 'text-muted-foreground'}
                >
                  ({daysLabel(r.daysLeft ?? 0)})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {query.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {register && (
        <DataTable
          label={`Registro: ${register.feature.label}`}
          columns={columns}
          data={register.items}
          rowKey={(r) => r.id}
          empty="Nessuna voce. Aggiungi la prima con «Nuova voce»."
          toolbar={
            <>
              <Label className="w-full sm:w-56">
                Cerca
                <Input
                  type="search"
                  value={filters.search}
                  onChange={(e) => set({ search: e.target.value })}
                />
              </Label>
              <Label>
                Stato
                <NativeSelect
                  className="w-auto"
                  value={filters.state}
                  onChange={(e) => set({ state: e.target.value as SectorRecordState | '' })}
                >
                  <option value="">Valide</option>
                  <option value="voided">Annullate</option>
                  <option value="all">Tutte</option>
                </NativeSelect>
              </Label>
              {register.review && (
                <Label>
                  Revisione
                  <NativeSelect
                    className="w-auto"
                    value={filters.review ?? ''}
                    onChange={(e) => set({ review: e.target.value as ReviewState | '' })}
                  >
                    <option value="">Tutte</option>
                    {(Object.keys(REVIEW_STATE_LABELS) as ReviewState[]).map((s) => (
                      <option key={s} value={s}>
                        {REVIEW_STATE_LABELS[s]}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              )}
              {kinds.length > 1 && (
                <Label>
                  Tipo
                  <NativeSelect
                    className="w-auto"
                    value={filters.kind}
                    onChange={(e) => set({ kind: e.target.value })}
                  >
                    <option value="">Tutti</option>
                    {kinds.map((k) => (
                      <option key={k.kind} value={k.kind}>
                        {k.label}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              )}
              <Label>
                Dal
                <Input
                  type="date"
                  className="w-auto"
                  value={filters.from}
                  onChange={(e) => set({ from: e.target.value })}
                />
              </Label>
              <Label>
                Al
                <Input
                  type="date"
                  className="w-auto"
                  value={filters.to}
                  onChange={(e) => set({ to: e.target.value })}
                />
              </Label>
            </>
          }
          pagination={{
            page: register.page,
            totalPages: register.totalPages,
            total: register.total,
            noun: ['voce', 'voci'],
            limit: filters.limit,
            onPage: (page) => setFilters((f) => ({ ...f, page })),
            onLimit: (limit) => setFilters((f) => ({ ...f, limit, page: 1 })),
          }}
        />
      )}
    </div>
  );
}

/** The title of an entry and its other filled fields, in one cell. */
function EntrySummary({
  record,
  kinds,
}: {
  record: SectorRecord;
  kinds: readonly SectorRecordKind[];
}) {
  const kind = kinds.find((k) => k.kind === record.kind);
  const details = (kind?.fields ?? [])
    .filter(
      (f) =>
        !kind?.titleFields.includes(f.key) &&
        f.key !== kind?.dateField &&
        f.key !== kind?.dueField &&
        f.key !== 'notes',
    )
    .map((f) => [f.label, fieldValueLabel(f, record.data[f.key])] as const)
    .filter(([, v]) => v !== '');
  return (
    <div className="flex flex-col gap-0.5">
      {record.voided && (
        <span className="text-sm text-destructive">
          <Badge variant="outline" className="mr-2 px-1.5 text-destructive">
            Annullata
          </Badge>
          il {isoToItalian(record.voided.at.slice(0, 10))}: {record.voided.reason}
        </span>
      )}
      <ReviewBadge record={record} />
      <span className={record.voided ? 'font-medium line-through' : 'font-medium'}>
        {record.title}
        {record.attachments.length > 0 && (
          <span className="ml-2 text-sm font-normal text-muted-foreground" title="File allegati">
            📎 {record.attachments.length}
          </span>
        )}
      </span>
      {details.length > 0 && (
        <span className="text-sm text-muted-foreground">
          {details.map(([label, value]) => `${label}: ${value}`).join(' · ')}
        </span>
      )}
      {record.notify && (
        <span className="text-sm text-muted-foreground">Avvisa: {record.notify.label}</span>
      )}
      {(record.version ?? 1) > 1 && !record.voided && (
        <span className="text-sm text-muted-foreground">
          {/* Fase 4B: an approval is a version too, not a correction. */}
          {record.review
            ? `Versione ${record.version}`
            : `Rettificata (versione ${record.version})`}
        </span>
      )}
    </div>
  );
}

function EntryForm({
  channel,
  featureId,
  kinds,
  people,
  plots,
  registry,
  editing,
  onDone,
  onCancel,
}: {
  channel: SectorChannel;
  featureId: string;
  kinds: readonly SectorRecordKind[];
  people: readonly SectorPerson[];
  /** Fase 3D: the plots of the company, for the field book. */
  plots: readonly SectorPlot[];
  /** Fase 4A-2: the operators and equipment of the company, for the treatments. */
  registry: {
    operators?: SectorRegisterPage['operators'];
    equipment?: SectorRegisterPage['equipment'];
  };
  editing: Exclude<Editing, null>;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { api } = useSession();
  const [kindId, setKindId] = useState(
    editing.mode === 'edit' ? editing.record.kind : editing.kind,
  );
  const kind = kinds.find((k) => k.kind === kindId) ?? kinds[0];
  const [values, setValues] = useState<Record<string, string>>(() =>
    editing.mode === 'edit' ? dataToForm(kind, editing.record.data) : {},
  );
  const [problem, setProblem] = useState<string | null>(null);
  // A correction says why; the previous content stays in the history of the entry.
  const [reason, setReason] = useState('');
  // SPE F8b: the label the form was filled in from, closed by the save of the entry.
  const [readingId, setReadingId] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (draft: boolean) => {
      const data = formToData(kind, values);
      return editing.mode === 'edit'
        ? api(sectorPath(channel, featureId, editing.record.id), {
            method: 'PATCH',
            body: {
              data,
              reason: reason.trim(),
              ...(editing.record.version ? { expectedVersion: editing.record.version } : {}),
              ...(kind.review ? { draft } : {}),
            },
          })
        : api(sectorPath(channel, featureId), {
            method: 'POST',
            body: {
              kind: kind.kind,
              data,
              ...(kind.review ? { draft } : {}),
              ...(readingId ? { perceptionDraftId: readingId } : {}),
            },
          });
    },
    onSuccess: onDone,
  });

  // Fase 4B: «Salva come bozza» keeps an entry of the field book out of the review.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(false);
  };
  const send = (draft: boolean) => {
    const missing = missingRequired(kind, values);
    if (missing) {
      setProblem(`Compila «${missing.label}».`);
      return;
    }
    const noReason = editing.mode === 'edit' ? reasonProblem(reason, 'rettifica') : null;
    if (noReason) {
      setProblem(noReason);
      return;
    }
    setProblem(null);
    save.mutate(draft);
  };

  const title = editing.mode === 'edit' ? `Rettifica: ${editing.record.title}` : 'Nuova voce';
  return (
    <form
      className="flex max-w-3xl flex-col gap-3 rounded-lg border p-4"
      onSubmit={submit}
      aria-labelledby="entry-form"
    >
      <h2 id="entry-form" className="m-0 text-lg font-semibold">
        {title}
      </h2>
      {editing.mode === 'new' && kinds.length > 1 && (
        <Label>
          Tipo di voce
          <NativeSelect
            value={kindId}
            onChange={(e) => {
              setKindId(e.target.value);
              setValues({});
              setReadingId(null);
            }}
          >
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </NativeSelect>
        </Label>
      )}
      {editing.mode === 'new' &&
        channel === 'dashboard' &&
        readsLabel(featureId, kind) &&
        (readingId ? (
          <LabelInUse onRemove={() => setReadingId(null)} />
        ) : (
          <LabelReader
            title="Fotografa l’etichetta"
            channel="web"
            doneLabel="Usa nel trattamento"
            onUse={(draft) => {
              setValues((old) => fromLabel(old, draft));
              setReadingId(draft.id);
            }}
          />
        ))}
      <div className="grid gap-3 sm:grid-cols-2">
        {kind.fields.map((field) => {
          const input = (
            <FieldInput
              key={field.key}
              field={field}
              max={maxDateOf(kind, field.key)}
              value={values[field.key] ?? ''}
              onChange={(v) => setValues((old) => ({ ...old, [field.key]: v }))}
            />
          );
          // Fase 4A-1: the product from the catalog, or written by hand.
          if (field.key === 'product' && kind.productLink) {
            return (
              <ProductField
                key={field.key}
                channel={channel}
                kind={kind}
                label={`${field.label}${field.required ? ' *' : ''}`}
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
          if (!linked) return input;
          return (
            <Fragment key={field.key}>
              <Label>
                {`${field.label}${field.required ? ' *' : ''}`}
                <NativeSelect
                  value={linked.value}
                  onChange={(e) => setValues(linked.choose(e.target.value))}
                >
                  <option value="">—</option>
                  {linked.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </Label>
              {linked.other && (
                <FieldInput
                  field={{ ...field, label: `${field.label} (scritto a mano)` }}
                  value={values[field.key] ?? ''}
                  onChange={(v) => setValues((old) => ({ ...old, [field.key]: v }))}
                />
              )}
            </Fragment>
          );
        })}
        {kind.notify && people.length > 0 && (
          <Label>
            {kind.notify}
            <NativeSelect
              value={values[NOTIFY_KEY] ?? ''}
              onChange={(e) => setValues((old) => ({ ...old, [NOTIFY_KEY]: e.target.value }))}
            >
              <option value="">Nessuna (solo gli amministratori)</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </Label>
        )}
      </div>
      {editing.mode === 'edit' && (
        <Label>
          Motivo della rettifica *
          <textarea
            className="min-h-16 w-full rounded-md border bg-transparent px-3 py-2 text-sm"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Label>
      )}
      {editing.mode === 'edit' && (
        <p className="m-0 text-sm text-muted-foreground">
          Il contenuto di prima resta nello storico della voce.
        </p>
      )}
      {(problem || save.isError) && (
        <p className="error m-0" role="alert">
          {problem ?? describeError(save.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Salvataggio…' : kind.review ? 'Salva e invia in revisione' : 'Salva'}
        </Button>
        {kind.review && (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => send(true)}
          >
            Salva come bozza
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel}>
          Annulla
        </Button>
      </div>
    </form>
  );
}

/** Voiding an entry: why, then confirmed. The entry stays in the register, marked as voided. */
function VoidForm({
  channel,
  featureId,
  record,
  onDone,
  onCancel,
}: {
  channel: SectorChannel;
  featureId: string;
  record: SectorRecord;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { api } = useSession();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const voidIt = useMutation({
    mutationFn: () =>
      api(sectorVoidPath(channel, featureId, record.id), {
        method: 'POST',
        body: {
          reason: reason.trim(),
          ...(record.version ? { expectedVersion: record.version } : {}),
        },
      }),
    onSuccess: onDone,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const noReason = reasonProblem(reason, 'annullamento');
    setProblem(noReason);
    if (!noReason) voidIt.mutate();
  };
  return (
    <form
      className="flex max-w-3xl flex-col gap-3 rounded-lg border p-4"
      onSubmit={submit}
      aria-labelledby="void-form"
    >
      <h2 id="void-form" className="m-0 text-lg font-semibold">
        Annulla: {record.title}
      </h2>
      <p className="m-0 text-muted-foreground">
        La voce non viene cancellata: resta nel registro come annullata, con i suoi file e il suo
        storico, e la sua scadenza viene chiusa.
      </p>
      <Label>
        Motivo dell’annullamento *
        <textarea
          className="min-h-16 w-full rounded-md border bg-transparent px-3 py-2 text-sm"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Label>
      {(problem || voidIt.isError) && (
        <p className="error m-0" role="alert">
          {problem ?? describeError(voidIt.error)}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="destructive" disabled={voidIt.isPending}>
          {voidIt.isPending ? 'Annullamento…' : 'Conferma annullamento'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Chiudi
        </Button>
      </div>
    </form>
  );
}

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const CHANNELS: Record<string, string> = {
  dashboard: 'dashboard',
  miniapp: 'Mini App',
  // Fase 4E-1: written step by step in chat.
  telegram: 'chat Telegram',
  whatsapp: 'chat WhatsApp',
  app: 'assistente della Mini App',
  mobile: 'app per il telefono',
};

/** The history of an entry: every version, who and why, and what each correction changed. */
function EntryHistory({
  channel,
  featureId,
  record,
  kind,
  onClose,
}: {
  channel: SectorChannel;
  featureId: string;
  record: SectorRecord;
  kind: SectorRecordKind | undefined;
  onClose: () => void;
}) {
  const { api } = useSession();
  const versions = useQuery({
    queryKey: ['sector-versions', channel, featureId, record.id, record.version],
    queryFn: () => api<SectorRecordVersion[]>(sectorVersionsPath(channel, featureId, record.id)),
  });
  return (
    <section
      aria-labelledby="entry-history"
      className="flex max-w-3xl flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="entry-history" className="m-0 text-lg font-semibold">
          Storico: {record.title}
        </h2>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Chiudi
        </Button>
      </div>
      {versions.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {versions.isError && (
        <p className="error m-0" role="alert">
          {describeError(versions.error)}
        </p>
      )}
      {versions.data && (
        <ol className="m-0 flex list-none flex-col gap-3 p-0">
          {versions.data.map((v, i) => {
            const changes =
              i > 0 && v.action === 'CORRECTED'
                ? versionChanges(kind, versions.data[i - 1].data, v.data)
                : [];
            return (
              <li key={v.version} className="flex flex-col gap-0.5 border-l-2 pl-3">
                <span className="font-medium">
                  Versione {v.version} · {VERSION_ACTIONS[v.action]} il {dateTime(v.changedAt)}
                </span>
                <span className="text-sm text-muted-foreground">
                  {v.author ?? 'persona non più presente'}
                  {v.channel ? ` · ${CHANNELS[v.channel] ?? v.channel}` : ''}
                </span>
                {v.reason && <span className="text-sm">Motivo: {v.reason}</span>}
                {changes.length > 0 && (
                  <ul className="m-0 pl-4 text-sm">
                    {changes.map((c) => (
                      <li key={c.label}>
                        {c.label}: {c.before || '—'} → {c.after || '—'}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * Fase 4A-1: «Prodotto» with the products of the catalog that match what is written (at least two
 * letters); a product chosen from the list is linked, anything else is written by hand and shown
 * «da verificare».
 */
function ProductField({
  channel,
  kind,
  label,
  values,
  onChange,
}: {
  channel: SectorChannel;
  kind: SectorRecordKind;
  label: string;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { api } = useSession();
  const text = values.product ?? '';
  const q = text.trim();
  const choices = useQuery({
    queryKey: ['product-choices', typeof channel === 'object' ? channel.grantId : channel, q],
    queryFn: () => api<ProductChoice[]>(productChoicesPath(channel, q, kind.productLink ?? [])),
    enabled: q.length >= 2,
    retry: false,
  });
  const list = choices.data ?? [];
  const linked = values[PRODUCT_KEY];
  const chosen = list.find((c) => c.id === linked);
  const listId = `products-${kind.kind}`;
  return (
    <Label>
      {label}
      <Input
        list={listId}
        maxLength={160}
        value={text}
        onChange={(e) => onChange(writeProduct(values, e.target.value, list))}
      />
      <datalist id={listId}>
        {list.map((c) => (
          <option key={c.id} value={productChoiceLabel(c)} />
        ))}
      </datalist>
      <span className="text-xs text-muted-foreground">
        {linked
          ? chosen && !chosen.verified
            ? 'Dal catalogo, non verificato'
            : 'Dal catalogo'
          : q
            ? 'Non scelto dal catalogo: sarà da verificare'
            : 'Scrivi almeno 2 lettere per cercare nel catalogo'}
      </span>
    </Label>
  );
}

function FieldInput({
  field,
  max,
  value,
  onChange,
}: {
  field: SectorField;
  /** Fase 4D: the latest day of a date (today, for what has been done). */
  max?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const label = `${field.label}${field.required ? ' *' : ''}`;
  const wide = field.key === 'notes' ? 'sm:col-span-2' : '';
  if (field.type === 'choice') {
    return (
      <Label className={wide}>
        {label}
        <NativeSelect value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      </Label>
    );
  }
  if (field.key === 'notes') {
    return (
      <Label className={wide}>
        {label}
        <textarea
          className="min-h-20 w-full rounded-md border bg-transparent px-3 py-2 text-sm"
          maxLength={field.maxLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <DictateButton onText={(heard) => onChange(withDictated(value, heard, field.maxLength))} />
      </Label>
    );
  }
  const input = (
    <Label className={wide}>
      {label}
      <Input
        type={field.type === 'date' ? 'date' : 'text'}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        maxLength={field.type === 'text' ? field.maxLength : undefined}
        max={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {isDictatable(field) && (
        <DictateButton onText={(heard) => onChange(withDictated(value, heard, field.maxLength))} />
      )}
    </Label>
  );
  // A temperature may be below zero, and the keyboard of an iPhone has no minus sign (M11).
  return field.type === 'number' && (field.min ?? 0) < 0 ? (
    <div className="sign-row">
      {input}
      <SignButton value={value} onChange={onChange} label={`Sotto zero: ${field.label}`} />
    </div>
  ) : (
    input
  );
}

const FORMATS: Array<{ format: SectorExportFormat; label: string }> = [
  { format: 'csv', label: 'CSV' },
  { format: 'xlsx', label: 'Excel' },
  { format: 'pdf', label: 'PDF' },
];

/** The register as a file, with the filters of the page; saved, never opened in the page. */
function ExportButtons({
  channel,
  featureId,
  filters,
  onExported,
}: {
  channel: SectorChannel;
  featureId: string;
  filters: SectorFilters;
  onExported?: () => Promise<void>;
}) {
  const { download } = useSession();
  const [busy, setBusy] = useState<SectorExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (format: SectorExportFormat) => {
    setBusy(format);
    setError(null);
    try {
      const { blob, fileName } = await download(
        sectorExportPath(channel, featureId, format, filters),
      );
      saveBlob(blob, fileName);
      await onExported?.();
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center gap-1"
      role="group"
      aria-label="Esporta il registro"
    >
      <span className="text-sm text-muted-foreground">Esporta:</span>
      {FORMATS.map(({ format, label }) => (
        <Button
          key={format}
          type="button"
          size="sm"
          variant="outline"
          disabled={busy !== null}
          aria-label={`Esporta in ${label}`}
          onClick={() => void run(format)}
        >
          {busy === format ? '…' : label}
        </Button>
      ))}
      {error && (
        <p className="error m-0 w-full" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The files of an entry: download, add (PDF or photo), remove. */
function EntryFiles({
  channel,
  featureId,
  record,
  canManage,
  canRemove = canManage,
  onChange,
}: {
  channel: SectorChannel;
  featureId: string;
  record: SectorRecord;
  canManage: boolean;
  /** Whether files can be removed (never through a delegation). */
  canRemove?: boolean;
  onChange: (record: SectorRecord) => Promise<void>;
}) {
  const { api, download } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<SectorRecord>(sectorFilePath(channel, featureId, record.id), {
        method: 'POST',
        form,
      });
    },
    onSuccess: async (updated) => {
      setFile(null);
      setInputKey((k) => k + 1);
      await onChange(updated);
    },
  });
  const remove = useMutation({
    mutationFn: (attachmentId: string) =>
      api<SectorRecord>(sectorFilePath(channel, featureId, record.id, attachmentId), {
        method: 'DELETE',
      }),
    onSuccess: onChange,
  });
  const save = async (attachmentId: string) => {
    setError(null);
    try {
      const { blob, fileName } = await download(
        `${sectorFilePath(channel, featureId, record.id, attachmentId)}/download`,
      );
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };
  const failure =
    error ??
    (upload.isError ? describeError(upload.error) : null) ??
    (remove.isError ? describeError(remove.error) : null);

  return (
    <section
      aria-labelledby="entry-files"
      className="flex max-w-3xl flex-col gap-3 rounded-lg border p-4"
    >
      <h2 id="entry-files" className="m-0 text-lg font-semibold">
        File allegati
      </h2>
      {record.attachments.length === 0 ? (
        <p className="m-0 text-muted-foreground">Nessun file allegato a questa voce.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {record.attachments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{a.fileName}</span>
              <span className="text-sm text-muted-foreground">{fileSizeLabel(a.fileSize)}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Scarica ${a.fileName}`}
                onClick={() => void save(a.id)}
              >
                Scarica
              </Button>
              {canRemove && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Rimuovi ${a.fileName}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(a.id)}
                >
                  Rimuovi
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <div className="flex flex-wrap items-end gap-2">
          <Label>
            Aggiungi un file (PDF o foto)
            <Input
              key={inputKey}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Label>
          <Button
            type="button"
            disabled={!file || upload.isPending}
            onClick={() => file && upload.mutate(file)}
          >
            {upload.isPending ? 'Caricamento…' : 'Carica'}
          </Button>
        </div>
      )}
      {failure && (
        <p className="error m-0" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
