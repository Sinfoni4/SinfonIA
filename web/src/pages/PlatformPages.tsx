import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Building2,
  ChartColumn,
  CircleCheck,
  CirclePause,
  CirclePlus,
  FlaskConical,
  Fuel,
  Grape,
  HeartPulse,
  KeyRound,
  Landmark,
  LogOut,
  Plus,
  Recycle,
  Scale,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Truck,
  Users,
  Wheat,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';

import { describeError, type PlatformAdmin } from '../api/client';
import { invitationLink } from '../api/members';
import { formatDateTime } from '../api/organization';
import {
  describePlatformAction,
  FEATURE_LABELS,
  FEATURES,
  LINK_STATUS_LABELS,
  MODULE_LABELS,
  MODULES,
  moduleLabel,
  organizationsQuery,
  STATUS_LABELS,
  TYPE_LABELS,
  TYPES,
  type ExciseReading,
  type OrganizationDetail,
  type OrganizationLinks,
  type OrganizationPage,
  type OrganizationRow,
  type OrganizationStatus,
  type OrganizationType,
  type Feature,
  type FeatureCatalog,
  type ModuleId,
  type PlatformAuditPage,
  type Verification,
} from '../api/platform';
import { formatDate } from '../api/practices';
import { AppFrame } from '../components/AppFrame';
import { DataTable, TablePagination, type DataColumn } from '../components/DataTable';
import { LogoCard } from '../components/LogoCard';
import { QuotasCard } from '../components/QuotasCard';
import { useSession } from '../session/session';

import { ManagedCallPage, ManagedCallsPage } from './CallsPages';
import { ConsoleAccessNotice, ConsoleAccessPage, RequestAccessCard } from './ConsoleAccessPages';
import { ExciseRatePage, ExciseRatesPage, ExciseSuppliersPage } from './ExciseConsolePages';
import { MemberImportCard } from './MemberImport';
import { PlatformPacInterventionsPage } from './PacPage';
import { PacRulePage, PacRulesPage } from './PacRulesPage';
import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';
import { PlatformFeaturesPage } from './PlatformFeaturesPage';
import { AiUsagePage, HealthPage } from './PlatformHealthPages';
import { PlatformSecurityPage } from './PlatformSecurityPage';
import { PlatformStaffPage } from './PlatformStaffPage';
import { PlatformProductsPage } from './ProductsPage';
import { PlatformUsagePage } from './UsagePages';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { SidebarMenuButton } from '@/components/ui/sidebar';
import { useMutation } from '@/hooks/use-mutation';

/** Fase 7A-1: the calls for grants of the platform. */
const PLATFORM_CALLS = { base: '/piattaforma/bandi', apiPrefix: '/platform/calls', platform: true };

/**
 * FE7: the platform console (docs/PROGETTO_FRONTEND_V2.md §5): organizations, new organization,
 * suspension, platform audit log. It manages organizations and shows their data only while one of
 * their administrators lets it (G3, A3-4).
 */
/** A3-1: the owner («Titolare»), as the server says; anybody else is a technician («Tecnico»). */
const isOwner = (admin: PlatformAdmin) => admin.staff === 'OWNER';

export function PlatformApp({ admin }: { admin: PlatformAdmin }) {
  return (
    <Routes>
      <Route element={<PlatformLayout admin={admin} />}>
        <Route path="piattaforma" element={<OrganizationsPage />} />
        <Route path="piattaforma/nuova" element={<NewOrganizationPage />} />
        <Route path="piattaforma/organizzazioni/:id" element={<OrganizationPage />} />
        {/* A3-4: what a company lets the platform read, while it does. */}
        <Route path="piattaforma/accessi/:accessId" element={<ConsoleAccessPage />} />
        <Route path="piattaforma/accessi/:accessId/:part" element={<ConsoleAccessPage />} />
        <Route
          path="piattaforma/accessi/:accessId/:part/:objectId"
          element={<ConsoleAccessPage />}
        />
        <Route path="piattaforma/funzioni" element={<PlatformFeaturesPage />} />
        <Route path="piattaforma/prodotti" element={<PlatformProductsPage />} />
        <Route path="piattaforma/interventi-pac" element={<PlatformPacInterventionsPage />} />
        <Route path="piattaforma/regole-pac" element={<PacRulesPage />} />
        <Route path="piattaforma/regole-pac/:id" element={<PacRulePage />} />
        <Route path="piattaforma/regole-rifiuti" element={<PacRulesPage domain="WASTE" />} />
        <Route path="piattaforma/regole-rifiuti/:id" element={<PacRulePage domain="WASTE" />} />
        <Route path="piattaforma/regole-vitivinicole" element={<PacRulesPage domain="WINE" />} />
        <Route path="piattaforma/regole-vitivinicole/:id" element={<PacRulePage domain="WINE" />} />
        <Route path="piattaforma/accise" element={<ExciseRatesPage />} />
        <Route path="piattaforma/accise/:id" element={<ExciseRatePage />} />
        <Route path="piattaforma/fornitori-carburante" element={<ExciseSuppliersPage />} />
        <Route path="piattaforma/bandi" element={<ManagedCallsPage {...PLATFORM_CALLS} />} />
        <Route path="piattaforma/bandi/:callId" element={<ManagedCallPage {...PLATFORM_CALLS} />} />
        <Route path="piattaforma/registro" element={<AuditPage own={!isOwner(admin)} />} />
        <Route path="piattaforma/salute" element={<HealthPage />} />
        <Route path="piattaforma/sicurezza" element={<PlatformSecurityPage />} />
        <Route path="piattaforma/consumi-ia" element={<AiUsagePage />} />
        {/* A3-1: the owner's area; the server refuses it to a technician in any case. */}
        {isOwner(admin) && (
          <>
            <Route path="piattaforma/tecnici" element={<PlatformStaffPage />} />
            <Route path="piattaforma/consumi" element={<PlatformUsagePage />} />
          </>
        )}
        <Route path="*" element={<Navigate to="/piattaforma" replace />} />
      </Route>
    </Routes>
  );
}

/**
 * The console in the same frame as the dashboard (dashboard-01 of shadcn/ui), told apart by its
 * own sections, «Nuova organizzazione» and the «Console» badge in the bar on top.
 */
function PlatformLayout({ admin }: { admin: PlatformAdmin }) {
  const owner = isOwner(admin);
  const { leavePlatform, logout } = useSession();
  const [error, setError] = useState<string | null>(null);

  const back = async () => {
    setError(null);
    try {
      await leavePlatform();
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };

  return (
    <AppFrame
      sidebarLabel="Menu della console"
      navLabel="Sezioni della console"
      brand={{
        to: '/piattaforma',
        icon: <ShieldCheck aria-hidden className="size-5!" />,
        name: 'SinfonIA',
      }}
      context={
        <span className="truncate text-sm font-medium">
          {owner ? 'Console del Titolare' : 'Console tecnica'}
        </span>
      }
      action={{
        to: '/piattaforma/nuova',
        label: 'Nuova organizzazione',
        icon: <CirclePlus aria-hidden />,
      }}
      groups={[
        {
          label: 'Gestione',
          items: [
            {
              to: '/piattaforma',
              label: 'Organizzazioni',
              icon: <Building2 aria-hidden />,
              end: true,
            },
            {
              to: '/piattaforma/funzioni',
              label: 'Funzioni',
              icon: <SlidersHorizontal aria-hidden />,
            },
            {
              to: '/piattaforma/prodotti',
              label: 'Catalogo prodotti',
              icon: <FlaskConical aria-hidden />,
            },
            {
              to: '/piattaforma/interventi-pac',
              label: 'Interventi PAC',
              icon: <Wheat aria-hidden />,
            },
            {
              to: '/piattaforma/regole-pac',
              label: 'Regole PAC',
              icon: <Scale aria-hidden />,
            },
            {
              to: '/piattaforma/regole-rifiuti',
              label: 'Regole rifiuti',
              icon: <Recycle aria-hidden />,
            },
            {
              to: '/piattaforma/regole-vitivinicole',
              label: 'Regole vitivinicole',
              icon: <Grape aria-hidden />,
            },
            {
              to: '/piattaforma/accise',
              label: 'Aliquote accise',
              icon: <Fuel aria-hidden />,
            },
            {
              to: '/piattaforma/fornitori-carburante',
              label: 'Fornitori carburante',
              icon: <Truck aria-hidden />,
            },
            { to: '/piattaforma/bandi', label: 'Bandi', icon: <Landmark aria-hidden /> },
            { to: '/piattaforma/registro', label: 'Registro', icon: <ScrollText aria-hidden /> },
          ],
        },
        {
          label: 'Sistema',
          items: [
            { to: '/piattaforma/salute', label: 'Salute', icon: <HeartPulse aria-hidden /> },
            { to: '/piattaforma/consumi-ia', label: 'Consumi IA', icon: <Sparkles aria-hidden /> },
            { to: '/piattaforma/sicurezza', label: 'Sicurezza', icon: <KeyRound aria-hidden /> },
          ],
        },
        ...(owner
          ? [
              {
                label: 'Titolare',
                items: [
                  { to: '/piattaforma/tecnici', label: 'Tecnici', icon: <Users aria-hidden /> },
                  {
                    to: '/piattaforma/consumi',
                    label: 'Consumi',
                    icon: <ChartColumn aria-hidden />,
                  },
                ],
              },
            ]
          : []),
      ]}
      switcher={
        admin.organizations.length > 0 && (
          <SidebarMenuButton onClick={() => void back()}>
            <ArrowLeftRight aria-hidden />
            <span>Le mie aziende</span>
          </SidebarMenuButton>
        )
      }
      account={{
        email: admin.email,
        detail: owner ? 'Titolare' : 'Tecnico',
        menu: (
          <DropdownMenuItem
            onSelect={() => void logout().catch((err: unknown) => setError(describeError(err)))}
          >
            <LogOut aria-hidden />
            Esci
          </DropdownMenuItem>
        ),
      }}
      badge={{ label: 'Console', tone: 'console' }}
      titles={{ '/piattaforma/nuova': 'Nuova organizzazione' }}
      error={error}
      notice={<ConsoleAccessNotice />}
    />
  );
}

// --- A1 -----------------------------------------------------------------------------------------

function OrganizationsPage() {
  const { api } = useSession();
  const [filters, setFilters] = useState<{
    page: number;
    search: string;
    type: OrganizationType | '';
    status: OrganizationStatus | '';
    module: ModuleId | '';
    limit: number;
  }>({ page: 1, search: '', type: '', status: '', module: '', limit: 20 });
  const query = useQuery({
    queryKey: ['platform', 'organizations', filters],
    queryFn: () => api<OrganizationPage>(organizationsQuery(filters)),
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  const columns = useMemo<Array<DataColumn<OrganizationRow>>>(
    () => [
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
        id: 'type',
        header: 'Tipo',
        meta: { label: 'Tipo', className: 'hidden md:table-cell' },
        cell: ({ row }) => (
          <Badge variant="outline" className="px-1.5 text-muted-foreground">
            {TYPE_LABELS[row.original.type]}
          </Badge>
        ),
      },
      {
        id: 'module',
        header: 'Settore',
        meta: { label: 'Settore', className: 'hidden md:table-cell' },
        cell: ({ row }) => moduleLabel(row.original.module),
      },
      {
        id: 'status',
        header: 'Stato',
        meta: { label: 'Stato' },
        cell: ({ row: { original: o } }) => (
          <Badge variant="outline" className="px-1.5 text-muted-foreground">
            {o.status === 'ACTIVE' ? (
              <CircleCheck aria-hidden className="fill-green-600 text-white" />
            ) : (
              <CirclePause aria-hidden />
            )}
            <span className="text-foreground">{STATUS_LABELS[o.status]}</span>
          </Badge>
        ),
      },
      {
        id: 'members',
        header: 'Membri',
        meta: { label: 'Membri', className: 'text-right tabular-nums' },
        cell: ({ row }) => row.original.members,
      },
      {
        id: 'practices',
        header: 'Pratiche',
        meta: { label: 'Pratiche', className: 'text-right tabular-nums' },
        cell: ({ row }) => row.original.practices,
      },
      {
        id: 'lastActivityAt',
        header: 'Ultima attività',
        meta: { label: 'Ultima attività', className: 'whitespace-nowrap' },
        cell: ({ row }) =>
          row.original.lastActivityAt ? formatDate(row.original.lastActivityAt) : '—',
      },
    ],
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="m-0 text-2xl font-semibold tracking-tight">Organizzazioni</h1>
        <Button asChild>
          <Link to="/piattaforma/nuova">
            <Plus aria-hidden />
            Nuova organizzazione
          </Link>
        </Button>
      </div>
      {query.isError && (
        <p className="error m-0" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {data && (
        <DataTable
          label="Elenco delle organizzazioni"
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
              <Label>
                Stato
                <NativeSelect
                  className="w-auto"
                  value={filters.status}
                  onChange={(e) =>
                    setFilters((f) => ({
                      ...f,
                      page: 1,
                      status: e.target.value as OrganizationStatus | '',
                    }))
                  }
                >
                  <option value="">Tutti</option>
                  {(Object.keys(STATUS_LABELS) as OrganizationStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s]}
                    </option>
                  ))}
                </NativeSelect>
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
      )}
      <p className="m-0 text-sm text-muted-foreground">
        La console mostra numeri, stati e i contatti degli amministratori: mai pratiche, documenti o
        scadenze delle organizzazioni.
      </p>
    </div>
  );
}

// --- A2 -----------------------------------------------------------------------------------------

function NewOrganizationPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirmationCode();
  const [name, setName] = useState('');
  const [type, setType] = useState<OrganizationType>('COMPANY');
  const [module, setModule] = useState<ModuleId>('generic');
  const [email, setEmail] = useState('');

  const create = useMutation({
    mutationFn: (verification: Verification) =>
      api<{ orgId: string; devToken?: string }>('/platform/organizations', {
        method: 'POST',
        body: { name: name.trim(), type, module, firstAdminEmail: email.trim(), verification },
      }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
      void navigate(`/piattaforma/organizzazioni/${data.orgId}`, {
        state: { invited: email.trim(), devToken: data.devToken },
      });
    },
    // A used or wrong code cannot be retried: a new one is needed.
    onError: () => confirm.reset(),
  });

  const ready = name.trim().length >= 2 && email.includes('@');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (confirm.verification) create.mutate(confirm.verification);
  };

  return (
    <>
      <h1>Nuova organizzazione</h1>
      <form className="card form" onSubmit={submit} aria-labelledby="new-org-title">
        <h2 id="new-org-title">Dati</h2>
        <label htmlFor="org-name">Nome</label>
        <input
          id="org-name"
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label htmlFor="org-type">Tipo</label>
        <select
          id="org-type"
          value={type}
          onChange={(e) => setType(e.target.value as OrganizationType)}
        >
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <label htmlFor="org-module">Settore</label>
        <select
          id="org-module"
          value={module}
          onChange={(e) => setModule(e.target.value as ModuleId)}
        >
          {MODULES.map((m) => (
            <option key={m} value={m}>
              {MODULE_LABELS[m]}
            </option>
          ))}
        </select>
        <label htmlFor="org-admin">Email del primo amministratore</label>
        <input
          id="org-admin"
          type="email"
          autoComplete="off"
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <p className="muted">
          Riceverà un invito per email: la piattaforma non crea account e non entra
          nell&apos;organizzazione.
        </p>
        <h2>Conferma</h2>
        <ConfirmationCode confirm={confirm} idPrefix="new-org" />
        <button type="submit" disabled={!ready || !confirm.verification || create.isPending}>
          Crea e invia l&apos;invito
        </button>
        {create.isError && (
          <p className="error" role="alert">
            {describeError(create.error)}
          </p>
        )}
      </form>
    </>
  );
}

// --- A3 -----------------------------------------------------------------------------------------

function OrganizationPage() {
  const { id = '' } = useParams();
  const { api } = useSession();
  // Just created here: who was invited (and, in development only, the acceptance link).
  const created = useLocation().state as { invited?: string; devToken?: string } | null;
  const queryClient = useQueryClient();
  const confirm = useConfirmationCode();
  const [reason, setReason] = useState('');
  const [changing, setChanging] = useState(false);

  const query = useQuery({
    queryKey: ['platform', 'organization', id],
    queryFn: () => api<OrganizationDetail>(`/platform/organizations/${id}`),
  });

  const change = useMutation({
    mutationFn: (input: { suspend: boolean; verification: Verification }) =>
      api(`/platform/organizations/${id}/${input.suspend ? 'suspend' : 'reactivate'}`, {
        method: 'POST',
        body: input.suspend
          ? { reason: reason.trim(), verification: input.verification }
          : { verification: input.verification },
      }),
    onSuccess: async () => {
      setChanging(false);
      setReason('');
      confirm.reset();
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: () => confirm.reset(),
  });

  const org = query.data;
  const suspend = org?.status === 'ACTIVE';

  return (
    <>
      <p>
        <Link to="/piattaforma">← Organizzazioni</Link>
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {org && (
        <>
          <h1>{org.name}</h1>
          {created?.invited && (
            <p className="notice" role="status">
              Organizzazione creata: invito inviato a <strong>{created.invited}</strong>.
            </p>
          )}
          {created?.devToken && (
            <p className="dev-code" role="note">
              Ambiente di sviluppo: link di accettazione da aprire in una finestra anonima{' '}
              <code className="dev-link">
                {invitationLink(window.location.origin, created.devToken)}
              </code>
            </p>
          )}
          <dl className="facts card">
            <dt>Tipo</dt>
            <dd>{TYPE_LABELS[org.type]}</dd>
            <dt>Stato</dt>
            <dd>
              <span className={`state ${org.status === 'ACTIVE' ? '' : 'state-failed'}`}>
                {STATUS_LABELS[org.status]}
              </span>
            </dd>
            <dt>Creata il</dt>
            <dd>{formatDate(org.createdAt)}</dd>
            <dt>Membri attivi</dt>
            <dd>{org.members}</dd>
            <dt>Pratiche</dt>
            <dd>{org.practices}</dd>
            <dt>Ultima attività</dt>
            <dd>{org.lastActivityAt ? formatDateTime(org.lastActivityAt) : '—'}</dd>
            <dt>Inviti in attesa</dt>
            <dd>{org.pendingInvitations}</dd>
            <dt>Export pianificato</dt>
            <dd>{org.scheduledExport ? 'attivo' : 'non attivo'}</dd>
            <dt>Integrazione esterna</dt>
            <dd>{org.webhook ? 'sì' : 'no'}</dd>
            <dt>Settore</dt>
            <dd>{moduleLabel(org.module)}</dd>
          </dl>

          <ModulesCard
            key={[
              org.module,
              (org.disabledFeatures ?? []).join(','),
              (org.enabledFeatures ?? []).join(','),
              (org.miniAppFeatures ?? []).join(','),
            ].join(':')}
            org={org}
          />

          <QuotasCard orgId={org.id} />

          <LogoCard
            path={`/platform/organizations/${org.id}/logo`}
            queryKey={['platform', 'organization', org.id, 'logo']}
            invalidate={['platform', 'organization', org.id]}
          />

          {org.identifiers && (
            <IdentifiersCard
              key={JSON.stringify(org.identifiers)}
              orgId={org.id}
              identifiers={org.identifiers}
            />
          )}

          {org.profileActivities && (
            <section className="card" aria-labelledby="profile-activities-title">
              <h2 id="profile-activities-title">Attività dichiarate</h2>
              {org.profileActivities.length === 0 ? (
                <p className="muted">Il profilo aziendale non è ancora stato compilato.</p>
              ) : (
                <p>{org.profileActivities.map((a) => a.label).join(', ')}</p>
              )}
              <p className="muted">Dal profilo aziendale: qui solo le attività, mai i dettagli.</p>
            </section>
          )}

          {org.moduleSuggestions && org.moduleSuggestions.length > 0 && (
            <section className="card" aria-labelledby="module-suggestions-title">
              <h2 id="module-suggestions-title">Moduli suggeriti</h2>
              <ul>
                {org.moduleSuggestions.map((m) => (
                  <li key={m.code}>
                    <strong>
                      {m.code} · {m.title}
                    </strong>
                    {m.becauseOf.length > 0
                      ? ` — per: ${m.becauseOf.join(', ')}`
                      : ' — da valutare per ogni azienda'}
                    {m.on ? ' (funzioni già attive)' : ''}
                  </li>
                ))}
              </ul>
              <p className="muted">
                Solo suggerimenti dal profilo: non attivano nulla. Le funzioni si accendono qui
                sotto, una per una.
              </p>
            </section>
          )}

          {(org.enabledFeatures ?? []).includes('excise_refund') && (
            <ExciseReadingCard orgId={org.id} />
          )}
          {(org.enabledFeatures ?? []).includes('field_book') && (
            <PhotoReadingCard orgId={org.id} />
          )}
          <NetworkLinksCard org={org} />
          <PlatformMemberImport org={org} />

          <section className="card" aria-labelledby="admins-title">
            <h2 id="admins-title">Amministratori</h2>
            {org.administrators.length === 0 ? (
              <p className="muted">
                Nessun amministratore attivo
                {org.pendingInvitations > 0 ? ': l’invito è in attesa di essere accettato.' : '.'}
              </p>
            ) : (
              <ul className="plain">
                {org.administrators.map((a, i) => (
                  <li key={`${a.email ?? 'chat'}-${i}`}>
                    {a.email ?? <span className="muted">account della chat, senza email</span>}
                    <div className="muted">dal {formatDate(a.since)}</div>
                  </li>
                ))}
              </ul>
            )}
            {org.status === 'ACTIVE' && <InviteAdministrator orgId={org.id} />}
          </section>

          <RequestAccessCard orgId={org.id} />

          {(org.status === 'ACTIVE' || org.status === 'SUSPENDED') && (
            <section className="card form" aria-labelledby="status-title">
              <h2 id="status-title">
                {suspend ? 'Sospendi l’organizzazione' : 'Riattiva l’organizzazione'}
              </h2>
              <p className="muted">
                {suspend
                  ? 'I membri perdono subito l’accesso da dashboard, API e chat e le attività pianificate si fermano. I dati restano intatti.'
                  : 'I membri ritrovano l’accesso alla prossima richiesta.'}
              </p>
              {!changing ? (
                <button
                  type="button"
                  className={suspend ? 'danger' : 'secondary'}
                  onClick={() => setChanging(true)}
                >
                  {suspend ? 'Sospendi…' : 'Riattiva…'}
                </button>
              ) : (
                <>
                  {suspend && (
                    <>
                      <label htmlFor="suspend-reason">Motivo</label>
                      <input
                        id="suspend-reason"
                        maxLength={500}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </>
                  )}
                  <ConfirmationCode confirm={confirm} idPrefix="status" />
                  <span className="actions">
                    <button
                      type="button"
                      className={suspend ? 'danger' : undefined}
                      disabled={
                        !confirm.verification ||
                        (suspend && reason.trim().length < 3) ||
                        change.isPending
                      }
                      onClick={() =>
                        confirm.verification &&
                        change.mutate({ suspend, verification: confirm.verification })
                      }
                    >
                      {suspend ? 'Conferma sospensione' : 'Conferma riattivazione'}
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setChanging(false);
                        confirm.reset();
                      }}
                    >
                      Annulla
                    </button>
                  </span>
                </>
              )}
              {change.isError && (
                <p className="error" role="alert">
                  {describeError(change.error)}
                </p>
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}

/** A3-3: another administrator of the company; the others are told by the server. */
function InviteAdministrator({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const confirm = useConfirmationCode();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const invite = useMutation({
    mutationFn: (input: { email: string; verification: Verification }) =>
      api<{ invitationId: string; devToken?: string }>(
        `/platform/organizations/${orgId}/administrators`,
        { method: 'POST', body: input },
      ),
    onSuccess: async () => {
      setOpen(false);
      setEmail('');
      confirm.reset();
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: () => confirm.reset(),
  });
  const close = () => {
    setOpen(false);
    setEmail('');
    confirm.reset();
    invite.reset();
  };
  return (
    <div className="form">
      {invite.isSuccess && (
        <p className="notice" role="status">
          Invito inviato a <strong>{invite.variables.email}</strong>.
        </p>
      )}
      {invite.data?.devToken && (
        <p className="dev-code" role="note">
          Ambiente di sviluppo: link di accettazione da aprire in una finestra anonima{' '}
          <code className="dev-link">
            {invitationLink(window.location.origin, invite.data.devToken)}
          </code>
        </p>
      )}
      {!open ? (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            invite.reset();
            setOpen(true);
          }}
        >
          Invita un amministratore…
        </button>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (confirm.verification) {
              invite.mutate({ email: email.trim(), verification: confirm.verification });
            }
          }}
        >
          <p className="muted">
            Gli amministratori attuali ricevono un avviso adesso e quando la persona entra, e
            possono revocare l’invito. L’invito vale 7 giorni.
          </p>
          <label htmlFor="invite-admin-email">Email del nuovo amministratore</label>
          <input
            id="invite-admin-email"
            type="email"
            maxLength={254}
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <ConfirmationCode confirm={confirm} idPrefix="invite-admin" />
          <span className="actions">
            <button
              type="submit"
              disabled={!confirm.verification || !email.trim() || invite.isPending}
            >
              Invia l’invito
            </button>
            <button type="button" className="link" onClick={close}>
              Annulla
            </button>
          </span>
          {invite.isError && (
            <p className="error" role="alert">
              {describeError(invite.error)}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

/** A03 (voce 16): the sector module and the functions on for one organization. */
function ModulesCard({ org }: { org: OrganizationDetail }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [module, setModule] = useState<ModuleId>(
    (MODULES as readonly string[]).includes(org.module) ? (org.module as ModuleId) : 'generic',
  );
  const [off, setOff] = useState<Feature[]>(
    FEATURES.filter((f) => (org.disabledFeatures ?? []).includes(f)),
  );
  const [sectorOn, setSectorOn] = useState<string[]>(org.enabledFeatures ?? []);
  const [appOn, setAppOn] = useState<string[]>(org.miniAppFeatures ?? []);
  const catalog = useQuery({
    queryKey: ['platform', 'features'],
    queryFn: () => api<FeatureCatalog>('/platform/features'),
    staleTime: Infinity,
  });
  // Only the functions of the chosen sector: changing it hides (and, saved, drops) the others.
  const sectorFeatures = (catalog.data?.sector ?? []).filter((f) => f.modules.includes(module));
  const confirm = useConfirmationCode();
  const save = useMutation({
    mutationFn: (verification: Verification) =>
      api(`/platform/organizations/${org.id}/modules`, {
        method: 'PATCH',
        body: {
          module,
          disabledFeatures: off,
          ...(catalog.data
            ? {
                enabledFeatures: sectorFeatures
                  .map((f) => f.id)
                  .filter((id) => sectorOn.includes(id)),
                miniAppFeatures: sectorFeatures.map((f) => f.id).filter((id) => appOn.includes(id)),
              }
            : {}),
          verification,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onSettled: () => confirm.reset(),
  });
  const toggle = (feature: Feature, on: boolean) =>
    setOff((current) => (on ? current.filter((f) => f !== feature) : [...current, feature]));

  return (
    <section className="card form" aria-labelledby="modules-title">
      <h2 id="modules-title">Settore e funzioni</h2>
      <p className="muted">
        Valgono dalla prossima richiesta dei membri, su dashboard, API e chat. Spegnere una funzione
        non cancella i dati: tornano visibili quando la si riaccende. Che cosa può cambiare
        l&apos;amministratore si sceglie nella pagina{' '}
        <Link to="/piattaforma/funzioni">Funzioni</Link>.
      </p>
      <label htmlFor="modules-module">Settore</label>
      <select
        id="modules-module"
        value={module}
        onChange={(e) => setModule(e.target.value as ModuleId)}
      >
        {MODULES.map((m) => (
          <option key={m} value={m}>
            {MODULE_LABELS[m]}
          </option>
        ))}
      </select>
      <fieldset>
        <legend>Funzioni attive</legend>
        {FEATURES.map((f) => (
          <label key={f} className="checkbox">
            <input
              type="checkbox"
              checked={!off.includes(f)}
              onChange={(e) => toggle(f, e.target.checked)}
            />{' '}
            {FEATURE_LABELS[f]}
          </label>
        ))}
      </fieldset>
      {sectorFeatures.length > 0 && (
        <fieldset>
          <legend>Funzioni di settore</legend>
          {sectorFeatures.map((f) => {
            const flip = (on: boolean) => (current: string[]) =>
              on ? [...current, f.id] : current.filter((id) => id !== f.id);
            return (
              <div key={f.id}>
                <p className="m-0">
                  {f.label}
                  {!f.ready && <span className="muted"> (in preparazione)</span>}
                </p>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    aria-label={`${f.label}: dashboard`}
                    checked={sectorOn.includes(f.id)}
                    onChange={(e) => setSectorOn(flip(e.target.checked))}
                  />{' '}
                  Dashboard
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    aria-label={`${f.label}: Mini App`}
                    checked={appOn.includes(f.id)}
                    onChange={(e) => setAppOn(flip(e.target.checked))}
                  />{' '}
                  Mini App
                </label>
              </div>
            );
          })}
        </fieldset>
      )}
      <ConfirmationCode confirm={confirm} idPrefix="modules" />
      <span className="actions">
        <button
          type="button"
          disabled={!confirm.verification || save.isPending}
          onClick={() => confirm.verification && save.mutate(confirm.verification)}
        >
          Salva settore e funzioni
        </button>
      </span>
      {save.isSuccess && (
        <p className="notice" role="status">
          Salvato.
        </p>
      )}
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
    </section>
  );
}

// --- AGX-02: identifiers of a company -----------------------------------------------------------

type Identifiers = NonNullable<OrganizationDetail['identifiers']>;

/** «sistema = riferimento», one per line. */
const refsToText = (refs: Record<string, string>) =>
  Object.entries(refs)
    .map(([system, ref]) => `${system} = ${ref}`)
    .join('\n');

function textToRefs(text: string): Record<string, string> | string {
  const refs: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at < 1) return `Riga «${line.trim()}»: scrivi sistema = riferimento`;
    refs[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return refs;
}

function IdentifiersCard({ orgId, identifiers }: { orgId: string; identifiers: Identifiers }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [taxCode, setTaxCode] = useState(identifiers.taxCode ?? '');
  const [vatNumber, setVatNumber] = useState(identifiers.vatNumber ?? '');
  const [refsText, setRefsText] = useState(refsToText(identifiers.externalRefs));
  const refs = textToRefs(refsText);
  const confirm = useConfirmationCode();
  const save = useMutation({
    mutationFn: (verification: Verification) =>
      api(`/platform/organizations/${orgId}/identifiers`, {
        method: 'PATCH',
        body: {
          taxCode: taxCode.trim() || null,
          vatNumber: vatNumber.trim() || null,
          externalRefs: typeof refs === 'string' ? {} : refs,
          verification,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onSettled: () => confirm.reset(),
  });

  return (
    <section className="card form" aria-labelledby="identifiers-title">
      <h2 id="identifiers-title">Dati identificativi</h2>
      <p className="muted">
        Li vede e li cambia anche l&apos;amministratore dell&apos;organizzazione, tranne i
        riferimenti esterni. Le reti non li vedono.
      </p>
      <label htmlFor="identifiers-tax-code">Codice fiscale / CUAA</label>
      <input
        id="identifiers-tax-code"
        maxLength={40}
        autoComplete="off"
        value={taxCode}
        onChange={(e) => {
          setTaxCode(e.target.value);
          save.reset();
        }}
      />
      <label htmlFor="identifiers-vat-number">Partita IVA</label>
      <input
        id="identifiers-vat-number"
        maxLength={40}
        inputMode="numeric"
        autoComplete="off"
        value={vatNumber}
        onChange={(e) => {
          setVatNumber(e.target.value);
          save.reset();
        }}
      />
      <label htmlFor="identifiers-refs">Riferimenti in altri sistemi</label>
      <textarea
        id="identifiers-refs"
        rows={3}
        value={refsText}
        placeholder="odoo = res.partner/42"
        onChange={(e) => {
          setRefsText(e.target.value);
          save.reset();
        }}
      />
      <p className="muted">Uno per riga, nella forma «sistema = riferimento».</p>
      {typeof refs === 'string' && (
        <p className="error" role="alert">
          {refs}
        </p>
      )}
      <ConfirmationCode confirm={confirm} idPrefix="identifiers" />
      <span className="actions">
        <button
          type="button"
          disabled={!confirm.verification || save.isPending || typeof refs === 'string'}
          onClick={() => confirm.verification && save.mutate(confirm.verification)}
        >
          Salva dati identificativi
        </button>
      </span>
      {save.isSuccess && (
        <p className="notice" role="status">
          Salvato.
        </p>
      )}
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
    </section>
  );
}

// --- Voce 17: network and companies -------------------------------------------------------------

function NetworkLinksCard({ org }: { org: OrganizationDetail }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');

  const links = useQuery({
    queryKey: ['platform', 'organization', org.id, 'links'],
    queryFn: () => api<OrganizationLinks>(`/platform/organizations/${org.id}/links`),
  });
  const isNetwork = links.data?.isNetwork ?? false;
  const candidates = useQuery({
    queryKey: ['platform', 'organizations', 'candidates', search],
    queryFn: () =>
      api<OrganizationPage>(organizationsQuery({ page: 1, search, type: '', status: 'ACTIVE' })),
    enabled: isNetwork,
    placeholderData: keepPreviousData,
  });
  const invite = useMutation({
    mutationFn: () =>
      api(`/platform/organizations/${org.id}/network-members`, {
        method: 'POST',
        body: { orgId: chosen },
      }),
    onSuccess: async () => {
      setChosen('');
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
  });

  if (!links.data) return null;
  const linked = new Set(links.data.members.map((m) => m.orgId));
  const options = (candidates.data?.items ?? []).filter(
    (o) => o.id !== org.id && !linked.has(o.id),
  );
  const list = isNetwork ? links.data.members : links.data.networks;

  return (
    <section className="card form" aria-labelledby="links-title">
      <h2 id="links-title">{isNetwork ? 'Aziende aderenti' : 'Reti'}</h2>
      <p className="muted">
        {isNetwork
          ? "L'adesione parte quando un amministratore dell'azienda la conferma e non dà alla rete accesso ai dati dell'azienda."
          : "Le reti a cui l'organizzazione aderisce o che l'hanno invitata."}
      </p>
      {list.length === 0 ? (
        <p className="muted">{isNetwork ? 'Nessuna azienda.' : 'Nessuna rete.'}</p>
      ) : (
        <ul>
          {list.map((l) => (
            <li key={l.relationId}>
              <Link to={`/piattaforma/organizzazioni/${l.orgId}`}>{l.name}</Link>:{' '}
              {LINK_STATUS_LABELS[l.status]} dal {formatDate(l.since)}
            </li>
          ))}
        </ul>
      )}
      {isNetwork && (
        <>
          <label htmlFor="links-search">Cerca un&apos;azienda da invitare</label>
          <input
            id="links-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            maxLength={120}
          />
          <label htmlFor="links-org">Azienda</label>
          <select id="links-org" value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">Scegli…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <span className="actions">
            <button
              type="button"
              disabled={!chosen || invite.isPending}
              onClick={() => invite.mutate()}
            >
              Invita nella rete
            </button>
          </span>
          {invite.isSuccess && (
            <p className="notice" role="status">
              Invito inviato: l&apos;azienda lo vede in «Adesioni» e deve confermarlo.
            </p>
          )}
          {invite.isError && (
            <p className="error" role="alert">
              {describeError(invite.error)}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * SPE F8b: the reading of the photos of labels, for one organization. Not shown where the server
 * has the engine off (the route is not there).
 */
function PhotoReadingCard({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const path = `/platform/perception/organizations/${orgId}`;
  const key = ['platform', 'organization', orgId, 'photo-reading'];
  const current = useQuery({
    queryKey: key,
    queryFn: () => api<{ enabled: boolean }>(path),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (enabled: boolean) => api(path, { method: 'PUT', body: { enabled } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  if (!current.data) return null;
  const { enabled } = current.data;
  return (
    <section className="card form" aria-labelledby="photo-reading-title">
      <h2 id="photo-reading-title">Lettura delle foto</h2>
      <p>
        {enabled
          ? 'Accesa: nel quaderno e nei prodotti si può fotografare l’etichetta.'
          : 'Spenta: quaderno e prodotti si compilano a mano.'}
      </p>
      <p className="muted">
        Le foto si leggono sul server e si cancellano alla scadenza. Le persone vedono il cambio
        riaprendo la pagina.
      </p>
      <span className="actions">
        <button type="button" disabled={save.isPending} onClick={() => save.mutate(!enabled)}>
          {enabled ? 'Spegni la lettura' : 'Accendi la lettura'}
        </button>
      </span>
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
    </section>
  );
}

/**
 * SPE F3b (decision 4a): who reads the fuel invoices of the company, beside the shadow comparison
 * (decision 1a: at least 20 invoices compared, none read worse by SPE).
 */
function ExciseReadingCard({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['platform', 'organization', orgId, 'excise-reading'];
  const reading = useQuery({
    queryKey: key,
    queryFn: () => api<ExciseReading>(`/platform/excise/organizations/${orgId}/reading`),
  });
  const [reader, setReader] = useState<ExciseReading['reader'] | null>(null);
  const [autoOcr, setAutoOcr] = useState<boolean | null>(null);
  const [anyway, setAnyway] = useState(false);
  const save = useMutation({
    mutationFn: (body: { reader: ExciseReading['reader']; autoValidateOcr: boolean }) =>
      api<ExciseReading>(`/platform/excise/organizations/${orgId}/reading`, {
        method: 'PUT',
        body,
      }),
    onSuccess: async () => {
      setReader(null);
      setAutoOcr(null);
      setAnyway(false);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  if (!reading.data) return null;
  const current = reading.data;
  const chosen = reader ?? current.reader;
  const ocr = autoOcr ?? current.autoValidateOcr;
  const { shadow } = current;
  const toSpeUnready = chosen === 'SPE' && current.reader !== 'SPE' && !shadow.ready;
  const changed = chosen !== current.reader || ocr !== current.autoValidateOcr;

  return (
    <section className="card form" aria-labelledby="excise-reading-title">
      <h2 id="excise-reading-title">Lettura delle fatture accise</h2>
      <p>
        Confronto in ombra: {shadow.total} fatture confrontate — uguali {shadow.same}, meglio con
        SPE {shadow.better}, più fatture nello stesso file {shadow.documents} (fuori dal conto),
        peggio con SPE {shadow.worse}, errori {shadow.failed}.
      </p>
      <p className={shadow.ready ? 'notice' : 'muted'}>
        {shadow.ready
          ? 'Confronto superato: almeno 20 fatture, nessuna letta peggio da SPE.'
          : 'Per passare a SPE servono almeno 20 fatture confrontate, nessuna letta peggio da SPE e nessun errore.'}
      </p>
      <fieldset>
        <legend>Chi legge le fatture caricate</legend>
        <label>
          <input
            type="radio"
            name="excise-reader"
            checked={chosen === 'LEGACY'}
            onChange={() => setReader('LEGACY')}
          />{' '}
          Lettore di prima
        </label>
        <label>
          <input
            type="radio"
            name="excise-reader"
            checked={chosen === 'SPE'}
            onChange={() => setReader('SPE')}
          />{' '}
          SPE (più fatture in un file diventano più fatture)
        </label>
      </fieldset>
      <label>
        <input type="checkbox" checked={ocr} onChange={(e) => setAutoOcr(e.target.checked)} /> Con
        SPE, valida da sole le fatture lette con Mistral OCR, con regole note e senza controlli
        bloccanti (quelle lette sul server vanno sempre in revisione)
      </label>
      {toSpeUnready && (
        <label>
          <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />{' '}
          Passo a SPE anche senza confronto superato
        </label>
      )}
      <p className="muted">
        Il cambio vale dal prossimo caricamento; le fatture già caricate non cambiano.
      </p>
      <span className="actions">
        <button
          type="button"
          disabled={!changed || save.isPending || (toSpeUnready && !anyway)}
          onClick={() => save.mutate({ reader: chosen, autoValidateOcr: ocr })}
        >
          Salva
        </button>
      </span>
      {save.isSuccess && (
        <p className="notice" role="status">
          Salvato.
        </p>
      )}
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
    </section>
  );
}

/** Fase IMP-1: the import of the member companies of an association, for networks only. */
function PlatformMemberImport({ org }: { org: OrganizationDetail }) {
  const { api } = useSession();
  const links = useQuery({
    queryKey: ['platform', 'organization', org.id, 'links'],
    queryFn: () => api<OrganizationLinks>(`/platform/organizations/${org.id}/links`),
  });
  if (!links.data?.isNetwork) return null;
  return (
    <MemberImportCard
      platform
      templatePath="/platform/member-import/template"
      previewPath={`/platform/organizations/${org.id}/member-import/preview`}
    />
  );
}

// --- A6 -----------------------------------------------------------------------------------------

function AuditPage({ own }: { own: boolean }) {
  const { api } = useSession();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['platform', 'audit', page],
    queryFn: () => api<PlatformAuditPage>(`/platform/audit?page=${page}`),
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  return (
    <>
      <h1>Registro della piattaforma</h1>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {data && data.items.length === 0 && <p className="muted">Nessuna azione registrata.</p>}
      {data && data.items.length > 0 && (
        <table className="list cards">
          <thead>
            <tr>
              <th scope="col">Quando</th>
              <th scope="col">Chi</th>
              <th scope="col">Che cosa</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((r) => (
              <tr key={r.id}>
                <td data-label="Quando">{formatDateTime(r.at)}</td>
                <td data-label="Chi">
                  {r.actorEmail ?? (r.details.via === 'script' ? 'script sul server' : '—')}
                </td>
                <td data-label="Che cosa">{describePlatformAction(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && data.totalPages > 1 && (
        <TablePagination
          page={data.page}
          totalPages={data.totalPages}
          total={data.total}
          noun={['azione', 'azioni']}
          onPage={setPage}
        />
      )}
      <p className="muted">
        {own
          ? 'Vedi solo le tue azioni: il registro completo è del Titolare. '
          : 'Ogni azione del Titolare e dei Tecnici resta qui. '}
        Nessuna azione si può modificare. Quelle su un&apos;organizzazione compaiono anche nel suo
        registro attività.
      </p>
    </>
  );
}
