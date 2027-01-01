import {
  Blocks,
  Boxes,
  Building2,
  CalendarClock,
  ChartColumn,
  CirclePlus,
  ClipboardList,
  Contact,
  Eye,
  Download,
  FileSearch,
  FileUp,
  FolderOpen,
  Gauge,
  Handshake,
  History,
  Inbox,
  Landmark,
  Archive,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  LogOut,
  Map,
  Wheat,
  Megaphone,
  Network,
  Recycle,
  ThermometerSnowflake,
  Wine,
  Fuel,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareKanban,
  UserRound,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import {
  allows,
  dashboardSectorFeatures,
  describeError,
  ROLE_LABELS,
  sectorPath,
  type Me,
  allowsAll,
  allowsOthers,
  seesRequests,
} from '../api/client';
import { followsCompanies, seesCollected } from '../api/collected';
import { NETWORK_TYPES } from '../api/organization';
import { hasCompanyProfile } from '../api/profile';
import { CompanyAccessNotice } from '../pages/CompanyAccessPage';
import { useSession } from '../session/session';

import { AppFrame, type NavGroup, type NavItem } from './AppFrame';
import { SinfoniaLogo } from './SinfoniaLogo';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { NativeSelect } from '@/components/ui/native-select';
import { SidebarMenuButton } from '@/components/ui/sidebar';

/** The sections of the organization, grouped as the sidebar shows them; hidden ones dropped. */
function sections(me: Me): NavGroup[] {
  const current = me.organizations.find((o) => o.orgId === me.current.orgId);
  // MF9: the sections of a network (G5); the backend refuses them to other types anyway.
  const isNetwork = current?.type !== undefined && NETWORK_TYPES.includes(current.type);
  // A03: a function turned off for the organization is not offered (the backend refuses it).
  const on = (feature: string) => !(me.current.disabledFeatures ?? []).includes(feature);
  const item = (show: boolean, i: NavItem) => (show ? [i] : []);
  // A custom role (e.g. «Ufficio accise») sees only the sections it may open; `mayAll` where the
  // page needs the whole organization (A4-1: never the role).
  const may = (permission: string) => allows(me, permission);
  const mayAll = (permission: string) => allowsAll(me, permission);
  const groups: NavGroup[] = [
    {
      label: 'Lavoro',
      items: [
        { to: '/', label: 'Home', icon: <LayoutDashboard aria-hidden />, end: true },
        // M10e-1: what the people entered and what is missing, for who reads whole modules.
        ...item(seesCollected(me) || followsCompanies(me), {
          to: '/dati-raccolti',
          label: 'Dati raccolti',
          icon: <ListChecks aria-hidden />,
        }),
        ...item(may('practice.read'), {
          to: '/pratiche',
          label: 'Pratiche',
          icon: <FolderOpen aria-hidden />,
        }),
        ...item(allowsOthers(me, 'practice.read'), {
          to: '/bacheca',
          label: 'Bacheca',
          icon: <SquareKanban aria-hidden />,
        }),
        ...item(on('deadlines') && may('compliance.read'), {
          to: '/scadenze',
          label: 'Scadenze',
          icon: <CalendarClock aria-hidden />,
        }),
        // Fase 2A: the company's archive; members see what they sent.
        ...item(on('documents') && may('document.read'), {
          to: '/archivio',
          label: 'Archivio',
          icon: <Archive aria-hidden />,
        }),
        ...item(on('documents') && may('attachment.validate'), {
          to: '/verifica',
          label: 'Da verificare',
          icon: <FileSearch aria-hidden />,
        }),
        ...item(seesRequests(me), {
          to: '/richieste',
          label: 'Richieste',
          icon: <Inbox aria-hidden />,
        }),
        ...item(on('assistance') && mayAll('assistance.manage'), {
          to: '/assistenza',
          label: 'Assistenza',
          icon: <LifeBuoy aria-hidden />,
        }),
        // Fase 2D: what the networks of the company send; a network also writes from here.
        ...item(may('communications.read'), {
          to: '/comunicazioni',
          label: 'Comunicazioni',
          icon: <Megaphone aria-hidden />,
        }),
      ],
    },
    {
      // The functions of the sector turned on from the console.
      label: 'Settore',
      items: dashboardSectorFeatures(me).map((f) => ({
        // Fase 3A: «Terreni» is a page of its own, not a register.
        to: sectorPath(f.id),
        label: f.label,
        icon:
          f.id === 'land' ? (
            <Map aria-hidden />
          ) : f.id === 'pac_campaign' ? (
            <Wheat aria-hidden />
          ) : f.id === 'grants' ? (
            <Landmark aria-hidden />
          ) : f.id === 'waste_records' ? (
            <Recycle aria-hidden />
          ) : f.id === 'food_safety' ? (
            <ThermometerSnowflake aria-hidden />
          ) : f.id === 'winery' ? (
            <Wine aria-hidden />
          ) : f.id === 'excise_refund' ? (
            <Fuel aria-hidden />
          ) : (
            <Layers aria-hidden />
          ),
      })),
    },
    {
      label: 'Strumenti',
      items: [
        ...item(on('exports') && may('practice.export'), {
          to: '/export',
          label: 'Export',
          icon: <Download aria-hidden />,
        }),
        ...item(on('delegations') && (may('grant.use') || mayAll('grant.issue')), {
          to: '/deleghe',
          label: 'Deleghe',
          icon: <Handshake aria-hidden />,
        }),
        // Fase 6A-1: a CAA works on the companies that delegated it.
        ...item(current?.type === 'CAA' && on('delegations') && may('grant.use'), {
          to: '/aziende-assistite',
          label: 'Aziende assistite',
          icon: <Contact aria-hidden />,
        }),
        // Fase 6C-1: the work on the assisted companies, next to them.
        ...item(current?.type === 'CAA' && on('delegations') && may('grant.use'), {
          to: '/lavoro-aziende',
          label: 'Il lavoro sulle aziende',
          icon: <Gauge aria-hidden />,
        }),
        // Fase 7A-1: a network or a CAA publishes calls for its companies.
        ...item((isNetwork || current?.type === 'CAA') && mayAll('communications.send'), {
          to: '/bandi-pubblicati',
          label: 'Bandi pubblicati',
          icon: <Landmark aria-hidden />,
        }),
        ...item(isNetwork && on('network_stats') && may('network.stats'), {
          to: '/rete/statistiche',
          label: 'Statistiche',
          icon: <ChartColumn aria-hidden />,
        }),
        // M11-2: the web app for the phone, where the server has it.
        ...item(me.mobileApp === true, {
          to: '/telefono',
          label: 'SinfonIA sul telefono',
          icon: <Smartphone aria-hidden />,
        }),
      ],
    },
    {
      label: 'Amministrazione',
      items: [
        ...item(mayAll('members.read'), {
          to: '/persone',
          label: 'Persone',
          icon: <Users aria-hidden />,
        }),
        ...item(mayAll('network.manage') && isNetwork, {
          to: '/rete',
          label: 'Aderenti',
          icon: <Network aria-hidden />,
          end: true,
        }),
        // Fase MOD-2: a network or a CAA switches the modules of the companies it follows.
        ...item(mayAll('network.manage') && (isNetwork || current?.type === 'CAA'), {
          to: '/moduli-aziende',
          label: 'Moduli delle aziende',
          icon: <Blocks aria-hidden />,
        }),
        // Fase IMP-CAA: the import of companies from a file, a section of its own.
        ...item(mayAll('network.manage') && (isNetwork || current?.type === 'CAA'), {
          to: '/import-aziende',
          label: 'Import aziende',
          icon: <FileUp aria-hidden />,
        }),
        ...item(mayAll('memberships.manage'), {
          to: '/adesioni',
          label: 'Adesioni',
          icon: <Building2 aria-hidden />,
        }),
        ...item(mayAll('audit.read'), {
          to: '/attivita',
          label: 'Attività',
          icon: <History aria-hidden />,
        }),
        // A3-4: who of SinfonIA may read the company, and what was read.
        ...item(mayAll('organization.manage'), {
          to: '/accesso-sinfonia',
          label: 'Accesso di SinfonIA',
          icon: <Eye aria-hidden />,
        }),
        ...item(mayAll('organization.manage') && hasCompanyProfile(current), {
          to: '/profilo-aziendale',
          label: 'Profilo aziendale',
          icon: <ClipboardList aria-hidden />,
        }),
        ...item(mayAll('organization.manage') && hasCompanyProfile(current), {
          to: '/moduli-agricoli',
          label: 'Moduli agricoli',
          icon: <Boxes aria-hidden />,
        }),
        ...item(mayAll('organization.manage'), {
          to: '/impostazioni',
          label: 'Impostazioni',
          icon: <Settings aria-hidden />,
        }),
      ],
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/**
 * The dashboard of an organization in the layout of the dashboard-01 block of shadcn/ui: the
 * organization (switchable), «Nuova pratica», the sections, the console for platform
 * administrators and the account at the foot of the sidebar.
 */
export function Layout({ me }: { me: Me }) {
  const { enter, enterPlatform, logout } = useSession();
  const [error, setError] = useState<string | null>(null);
  const current = me.organizations.find((o) => o.orgId === me.current.orgId);
  const role = ROLE_LABELS[me.current.role];

  const switchTo = async (orgId: string) => {
    setError(null);
    try {
      await enter(orgId);
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };

  return (
    <AppFrame
      sidebarLabel="Menu della dashboard"
      navLabel="Sezioni"
      brand={{ to: '/', icon: <SinfoniaLogo className="size-5!" />, name: 'SinfonIA' }}
      context={
        me.organizations.length > 1 ? (
          <NativeSelect
            className="w-full"
            value={me.current.orgId}
            onChange={(e) => void switchTo(e.target.value)}
            aria-label="Azienda"
          >
            {me.organizations.map((o) => (
              <option key={o.orgId} value={o.orgId}>
                {o.name}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <span className="truncate text-sm font-medium">{current?.name}</span>
        )
      }
      action={
        allows(me, 'practice.create')
          ? { to: '/pratiche/nuova', label: 'Nuova pratica', icon: <CirclePlus aria-hidden /> }
          : undefined
      }
      groups={sections(me)}
      switcher={
        me.platform && (
          <SidebarMenuButton
            onClick={() =>
              void enterPlatform().catch((err: unknown) => setError(describeError(err)))
            }
          >
            <ShieldCheck aria-hidden />
            <span>Console</span>
          </SidebarMenuButton>
        )
      }
      account={{
        email: me.email,
        detail: `${role} · ${current?.name ?? ''}`,
        menu: (
          <>
            <DropdownMenuItem asChild>
              <Link to="/profilo">
                <UserRound aria-hidden />
                Profilo
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => void logout().catch((err: unknown) => setError(describeError(err)))}
            >
              <LogOut aria-hidden />
              Esci
            </DropdownMenuItem>
          </>
        ),
      }}
      badge={{ label: role }}
      titles={{ '/profilo': 'Profilo' }}
      error={error}
      notice={<CompanyAccessNotice key={me.current.orgId} me={me} />}
    />
  );
}
