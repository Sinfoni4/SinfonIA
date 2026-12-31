import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useMemo, useState } from 'react';
import { Link } from 'react-router';

import { describeError } from '../api/client';
import {
  FEATURE_LABELS,
  FEATURE_SHORT_LABELS,
  FEATURES,
  MODULE_LABELS,
  MODULES,
  moduleLabel,
  organizationsQuery,
  TYPE_LABELS,
  TYPES,
  type FeatureCatalog,
  type ModuleId,
  type OrganizationPage,
  type OrganizationRow,
  type OrganizationType,
  type Verification,
} from '../api/platform';
import { DataTable, type DataColumn } from '../components/DataTable';
import { useSession } from '../session/session';

import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useMutation } from '@/hooks/use-mutation';

/** Functions of a sector only: where it is turned on. */
type Channel = 'dashboard' | 'miniapp';
type Toggle = { orgId: string; feature: string; enabled: boolean; channel?: Channel | 'access' };

/** As many as the server takes at once. */
const MAX_CHANGES = 50;

const CHANNEL_LABELS: Record<Channel, string> = {
  dashboard: 'nella dashboard',
  miniapp: 'nella Mini App',
};

const keyOf = (t: Omit<Toggle, 'enabled'>) => `${t.orgId}:${t.feature}:${t.channel ?? ''}`;

const DraftContext = createContext<{
  draft: Record<string, Toggle>;
  choose: (change: Toggle, saved: boolean) => void;
  saving: boolean;
} | null>(null);

/**
 * One box, as chosen here or as it is on the server. It reads the changes by itself: with them in
 * the columns every box would be drawn anew at each click, and the keyboard would lose its place.
 */
function DraftBox({
  of,
  saved,
  label,
}: {
  of: Omit<Toggle, 'enabled'>;
  saved: boolean;
  label: string;
}) {
  const page = useContext(DraftContext);
  return (
    <input
      type="checkbox"
      className="size-4 accent-primary"
      checked={page?.draft[keyOf(of)]?.enabled ?? saved}
      disabled={!page || page.saving}
      aria-label={label}
      onChange={(e) => page?.choose({ ...of, enabled: e.target.checked }, saved)}
    />
  );
}

/**
 * The functions of every organization in one table: the common ones (on unless turned off) in a
 * column each, those of the organization's sector in the last column (off until turned on).
 * The changes are saved together, with one code (A3-2); the backend refuses a function turned off, whatever the menu shows.
 */
export function PlatformFeaturesPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<{
    page: number;
    search: string;
    type: OrganizationType | '';
    module: ModuleId | '';
    limit: number;
  }>({ page: 1, search: '', type: '', module: '', limit: 20 });
  const catalog = useQuery({
    queryKey: ['platform', 'features'],
    queryFn: () => api<FeatureCatalog>('/platform/features'),
    staleTime: Infinity,
  });
  const query = useQuery({
    queryKey: ['platform', 'organizations', 'features', filters],
    queryFn: () => api<OrganizationPage>(organizationsQuery({ ...filters, status: '' })),
    placeholderData: keepPreviousData,
  });
  // What was changed and not saved yet, on every page of the table, in the order it was chosen.
  const [draft, setDraft] = useState<Record<string, Toggle>>({});
  const changes = Object.values(draft);
  const confirm = useConfirmationCode();
  const save = useMutation({
    mutationFn: (verification: Verification) =>
      api('/platform/features', {
        method: 'PATCH',
        body: {
          changes: changes.map(({ enabled, channel, ...change }) =>
            channel === 'access'
              ? { ...change, allowed: enabled }
              : { ...change, enabled, ...(channel ? { channel } : {}) },
          ),
          verification,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
      setDraft({});
    },
    onSettled: () => confirm.reset(),
  });
  const { reset: forgetOutcome, isPending: saving } = save;
  const choose = (change: Toggle, saved: boolean) => {
    forgetOutcome();
    setDraft((d) => {
      // Taken out first: a box changed again goes last, in the order it was chosen.
      const rest = Object.fromEntries(Object.entries(d).filter(([key]) => key !== keyOf(change)));
      return change.enabled === saved ? rest : { ...rest, [keyOf(change)]: change };
    });
  };
  const sector = catalog.data?.sector;

  const columns = useMemo<Array<DataColumn<OrganizationRow>>>(() => {
    const box = (
      o: OrganizationRow,
      feature: string,
      on: boolean,
      label: string,
      channel?: Channel,
    ) => (
      <DraftBox
        of={{ orgId: o.id, feature, channel }}
        saved={on}
        label={`${label}${channel ? ` ${CHANNEL_LABELS[channel]}` : ''} per ${o.name}`}
      />
    );
    /** M10b-2: whether the administrator of the organization may turn it on and off. */
    const access = (o: OrganizationRow, feature: string, allowed: boolean, label: string) => (
      <DraftBox
        of={{ orgId: o.id, feature, channel: 'access' }}
        saved={allowed}
        label={`${label}: la gestisce anche l’amministratore di ${o.name}`}
      />
    );
    return [
      {
        id: 'name',
        header: 'Organizzazione',
        enableHiding: false,
        meta: { label: 'Organizzazione' },
        cell: ({ row: { original: o } }) => (
          <Link to={`/piattaforma/organizzazioni/${o.id}`} className="font-medium">
            {o.name}
          </Link>
        ),
      },
      {
        id: 'module',
        header: 'Settore',
        meta: { label: 'Settore', className: 'whitespace-nowrap' },
        cell: ({ row }) => moduleLabel(row.original.module),
      },
      ...FEATURES.map<DataColumn<OrganizationRow>>((f) => ({
        id: f,
        header: () => <span title={FEATURE_LABELS[f]}>{FEATURE_SHORT_LABELS[f]}</span>,
        meta: { label: FEATURE_LABELS[f], className: 'text-center' },
        cell: ({ row: { original: o } }) => (
          <span className="inline-flex flex-col items-start gap-1 whitespace-nowrap">
            <label className="flex items-center gap-1.5">
              {box(o, f, !(o.disabledFeatures ?? []).includes(f), FEATURE_LABELS[f])}
              Accesa
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              {access(o, f, !(o.lockedFeatures ?? []).includes(f), FEATURE_LABELS[f])}
              Admin
            </label>
          </span>
        ),
      })),
      {
        id: 'sector',
        header: 'Funzioni di settore',
        meta: { label: 'Funzioni di settore' },
        cell: ({ row: { original: o } }) => {
          const own = (sector ?? []).filter((f) => f.modules.includes(o.module));
          if (own.length === 0) return <span className="text-muted-foreground">—</span>;
          return (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {own.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{f.label}</span>
                  {!f.ready && (
                    <Badge variant="outline" className="px-1.5 text-muted-foreground">
                      in preparazione
                    </Badge>
                  )}
                  <span className="flex items-center gap-3 whitespace-nowrap">
                    <label className="flex items-center gap-1.5">
                      {box(o, f.id, (o.enabledFeatures ?? []).includes(f.id), f.label, 'dashboard')}
                      Dashboard
                    </label>
                    <label className="flex items-center gap-1.5">
                      {box(o, f.id, (o.miniAppFeatures ?? []).includes(f.id), f.label, 'miniapp')}
                      Mini App
                    </label>
                    <label className="flex items-center gap-1.5 text-muted-foreground">
                      {access(o, f.id, (o.availableFeatures ?? []).includes(f.id), f.label)}
                      Admin
                    </label>
                  </span>
                </li>
              ))}
            </ul>
          );
        },
      },
    ];
  }, [sector]);

  const data = query.data;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="m-0 text-2xl font-semibold tracking-tight">Funzioni</h1>
      <p className="m-0 max-w-3xl text-muted-foreground">
        Le funzioni comuni sono accese per tutti finché non le spegni. Quelle di settore compaiono
        solo per le organizzazioni di quel settore, partono spente e si accendono a parte nella
        dashboard e nella Mini App di Telegram (nel menu). Cambia le caselle che servono, poi
        salvale insieme con un codice: valgono dalla richiesta successiva. Spegnere non cancella i
        dati.
      </p>
      <p className="m-0 max-w-3xl text-muted-foreground">
        <strong>Admin</strong> dice se la può accendere e spegnere anche l&apos;amministratore
        dell&apos;organizzazione, dalle sue Impostazioni. Una funzione comune spenta da qui passa
        alla sola piattaforma; una di settore accesa da qui resta affidata anche
        all&apos;amministratore. Togliere «Admin» non spegne nulla.
      </p>
      {(query.isError || catalog.isError) && (
        <p className="error m-0" role="alert">
          {describeError(query.error ?? catalog.error)}
        </p>
      )}
      {save.isSuccess && changes.length === 0 && (
        <p className="notice m-0" role="status">
          Modifiche salvate.
        </p>
      )}
      {query.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {data && (
        <DraftContext value={{ draft, choose, saving }}>
          <DataTable
            label="Funzioni delle organizzazioni"
            columns={columns}
            data={data.items}
            rowKey={(o) => o.id}
            empty="Nessuna organizzazione."
            toolbar={
              <>
                <Label className="w-full sm:w-64">
                  Cerca
                  <Input
                    type="search"
                    value={filters.search}
                    onChange={(e) => setFilters((f) => ({ ...f, page: 1, search: e.target.value }))}
                  />
                </Label>
                <Label>
                  Settore
                  <NativeSelect
                    className="w-auto"
                    value={filters.module}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        page: 1,
                        module: e.target.value as ModuleId | '',
                      }))
                    }
                  >
                    <option value="">Tutti</option>
                    {MODULES.map((m) => (
                      <option key={m} value={m}>
                        {MODULE_LABELS[m]}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
                <Label>
                  Tipo
                  <NativeSelect
                    className="w-auto"
                    value={filters.type}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        page: 1,
                        type: e.target.value as OrganizationType | '',
                      }))
                    }
                  >
                    <option value="">Tutti</option>
                    {TYPES.map((t) => (
                      <option key={t} value={t}>
                        {TYPE_LABELS[t]}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              </>
            }
            pagination={{
              page: data.page,
              totalPages: data.totalPages,
              total: data.total,
              noun: ['organizzazione', 'organizzazioni'],
              limit: filters.limit,
              onPage: (page) => setFilters((f) => ({ ...f, page })),
              onLimit: (limit) => setFilters((f) => ({ ...f, limit, page: 1 })),
            }}
          />
        </DraftContext>
      )}
      {changes.length > 0 && (
        <form
          className="card form"
          aria-labelledby="features-save-title"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirm.verification) save.mutate(confirm.verification);
          }}
        >
          <h2 id="features-save-title">
            {changes.length === 1
              ? 'Una modifica da salvare'
              : `${changes.length} modifiche da salvare`}
          </h2>
          {changes.length > MAX_CHANGES && (
            <p className="error" role="alert">
              Si salvano al massimo {MAX_CHANGES} modifiche alla volta: togline qualcuna.
            </p>
          )}
          <ConfirmationCode confirm={confirm} idPrefix="features" />
          <button
            type="submit"
            disabled={!confirm.verification || saving || changes.length > MAX_CHANGES}
          >
            Salva le modifiche
          </button>
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={() => {
              setDraft({});
              forgetOutcome();
            }}
          >
            Annulla le modifiche
          </button>
          {save.isError && (
            <p className="error" role="alert">
              {describeError(save.error)}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
