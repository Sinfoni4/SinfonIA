import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CalendarClock,
  FileSearch,
  FolderOpen,
  FolderPlus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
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
} from '../api/client';
import { CATEGORY_LABELS, daysLabel, isoToItalian } from '../api/compliance';
import {
  actorLabel,
  auditQuery,
  describeEvent,
  formatDateTime,
  openPractices,
  type AuditPage,
  type Summary,
} from '../api/organization';
import { NETWORK_TYPES } from '../api/organization';
import { readShare, type CompanyOverview, type NetworkOverview } from '../api/overview';
import { formatDate, STATE_LABELS } from '../api/practices';
import { hasCompanyProfile } from '../api/profile';
import { USAGE_LABELS, type OrganizationUsage } from '../api/usage';
import { ActivityChart } from '../components/ActivityChart';
import { useSession } from '../session/session';

import { PendingLine } from './CollectedPage';
import { PhoneOffer } from './PhoneOffer';

import type * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * P11: the numbers of the organization (G7), in the layout of the dashboard-01 block: four
 * indicators, the chart of the last months, then deadlines, documents to check, latest practices
 * and, for who reads the activity log, the latest activity. Who sees only their own things is told.
 */
export function HomePage({ me }: { me: Me }) {
  const { api } = useSession();
  const current = me.organizations.find((o) => o.orgId === me.current.orgId);
  const activities = allowsAll(me, 'audit.read');
  const own = !allowsOthers(me, 'practice.read');
  // A custom role without the practices (e.g. «Ufficio accise») has no summary: its sections.
  const practices = allows(me, 'practice.read');
  // M10b-2: a function turned off for the organization has no box either.
  const on = (feature: string) => !(me.current.disabledFeatures ?? []).includes(feature);
  // A4-1: and no box leads to a page the person may not open.
  const deadlines = on('deadlines') && allows(me, 'compliance.read');
  const documents =
    on('documents') && allows(me, 'attachment.read') && allows(me, 'attachment.validate');

  const summary = useQuery({
    queryKey: ['summary', me.current.orgId],
    queryFn: () => api<Summary>('/dashboard/summary'),
    enabled: practices,
  });
  const activity = useQuery({
    queryKey: ['audit', me.current.orgId, 'home'],
    queryFn: () => api<AuditPage>(auditQuery({ page: 1, group: '', from: '', to: '', limit: 10 })),
    enabled: activities,
  });
  const s = summary.data;

  const toCheck = s ? s.documents.toReview + s.documents.unreadable : 0;
  const trend = s?.activity ? practiceTrend(s.activity) : null;

  return (
    <div className="@container/main flex flex-col gap-4 md:gap-6">
      <div>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">{current?.name}</h1>
        <p className="m-0 text-sm text-muted-foreground">
          Accesso come {ROLE_LABELS[me.current.role]}
          {own ? ': qui vedi le tue pratiche e le tue scadenze.' : '.'}
        </p>
      </div>
      <PhoneOffer me={me} />
      <PendingLine me={me} />
      {summary.isError && (
        <p className="error m-0" role="alert">
          {describeError(summary.error)}
        </p>
      )}
      {practices && summary.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {!practices && <YourSections me={me} />}
      {s && (
        <>
          <ul
            className="m-0 grid list-none grid-cols-1 gap-4 p-0 @xl/main:grid-cols-2 @5xl/main:grid-cols-4"
            aria-label="Indicatori"
          >
            <Kpi
              to="/pratiche"
              icon={<FolderOpen aria-hidden />}
              value={openPractices(s)}
              label="pratiche in corso"
              badge={`${s.practices.total} in tutto`}
              note="Create, validate o inviate"
              detail={`${s.practices.byStatus.COMPLETED} completate · ${s.practices.byStatus.FAILED} non riuscite`}
            />
            {deadlines && (
              <Kpi
                to="/scadenze"
                icon={<CalendarClock aria-hidden />}
                value={s.deadlines.overdue}
                label={s.deadlines.overdue === 1 ? 'scadenza scaduta' : 'scadenze scadute'}
                badge={`${s.deadlines.dueSoon} in arrivo`}
                note={s.deadlines.overdue > 0 ? 'Da sistemare subito' : 'Nessun ritardo'}
                detail={`${s.deadlines.dueSoon} nei prossimi 30 giorni`}
                tone={s.deadlines.overdue > 0 ? 'alert' : undefined}
              />
            )}
            {documents && (
              <Kpi
                to="/verifica"
                icon={<FileSearch aria-hidden />}
                value={toCheck}
                label="documenti da controllare"
                badge={`${s.documents.unreadable} non letti`}
                note={toCheck > 0 ? 'Aspettano una conferma' : 'Tutto confermato'}
                detail={`${s.documents.toReview} da verificare · ${s.documents.unreadable} non letti`}
                tone={toCheck > 0 ? 'warn' : undefined}
              />
            )}
            {trend && (
              <Kpi
                to="/pratiche"
                icon={<FolderPlus aria-hidden />}
                value={trend.last}
                label={
                  trend.last === 1 ? 'pratica aperta in 30 giorni' : 'pratiche aperte in 30 giorni'
                }
                badge={trend.change}
                trend={trend.direction}
                note={
                  trend.direction === 'down'
                    ? 'Meno dei 30 giorni prima'
                    : trend.direction === 'up'
                      ? 'Più dei 30 giorni prima'
                      : 'Come i 30 giorni prima'
                }
                detail={`${trend.previous} nei 30 giorni precedenti`}
              />
            )}
          </ul>

          {s.activity && <ActivityChart activity={s.activity} />}

          <div className="grid items-start gap-4 md:grid-cols-2 @6xl/main:grid-cols-4">
            {deadlines && (
              <Panel
                id="home-deadlines"
                title="Prossime scadenze"
                more={{ to: '/scadenze', label: 'Tutte le scadenze' }}
              >
                {s.deadlines.upcoming.length === 0 ? (
                  <Empty>Nessuna scadenza nei prossimi 30 giorni.</Empty>
                ) : (
                  <Rows>
                    {s.deadlines.upcoming.map((d) => (
                      <li key={d.id} className="flex flex-col gap-1 py-2">
                        <span className="flex items-center gap-2">
                          <Badge variant={d.daysLeft < 0 ? 'warning' : 'secondary'}>
                            {daysLabel(d.daysLeft)}
                          </Badge>
                          <span className="font-medium">{d.title}</span>
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {CATEGORY_LABELS[d.category]} · {isoToItalian(d.dueDate)}
                          {d.certainty === 'TO_VERIFY' && ' · da verificare'}
                          {d.certainty === 'INFORMATIONAL' && ' · informativa'}
                        </span>
                      </li>
                    ))}
                  </Rows>
                )}
              </Panel>
            )}

            {documents && (
              <Panel
                id="home-documents"
                title="Documenti da controllare"
                more={{ to: '/verifica', label: 'Apri «Da verificare»' }}
              >
                {s.documents.items.length === 0 ? (
                  <Empty>Nessun documento da controllare.</Empty>
                ) : (
                  <Rows>
                    {s.documents.items.map((doc) => (
                      <li key={doc.attachmentId} className="flex flex-col gap-0.5 py-2">
                        <Link to={`/pratiche/${doc.practiceId}`} className="truncate">
                          {doc.fileName}
                        </Link>
                        <span className="text-sm text-muted-foreground">
                          {doc.practiceName} ·{' '}
                          {doc.reason === 'unreadable' ? 'non letto' : 'dati da verificare'}
                        </span>
                      </li>
                    ))}
                  </Rows>
                )}
              </Panel>
            )}

            <Panel
              id="home-practices"
              title="Ultime pratiche"
              more={{ to: '/pratiche', label: 'Tutte le pratiche' }}
            >
              {s.recentPractices.length === 0 ? (
                <Empty>Ancora nessuna pratica.</Empty>
              ) : (
                <Rows>
                  {s.recentPractices.map((p) => (
                    <li key={p.id} className="flex flex-col gap-0.5 py-2">
                      <Link to={`/pratiche/${p.id}`}>{p.name}</Link>
                      <span className="text-sm text-muted-foreground">
                        {STATE_LABELS[p.status]} · {formatDate(p.updatedAt)}
                      </span>
                    </li>
                  ))}
                </Rows>
              )}
            </Panel>

            <OverviewPanels me={me} />

            {activities && (
              <Panel
                id="home-activity"
                title="Ultime attività"
                more={{ to: '/attivita', label: 'Tutto il registro' }}
              >
                {activity.isError && (
                  <p className="error m-0" role="alert">
                    {describeError(activity.error)}
                  </p>
                )}
                {activity.data && activity.data.items.length === 0 && (
                  <Empty>Nessuna attività registrata.</Empty>
                )}
                {activity.data && activity.data.items.length > 0 && (
                  <Rows>
                    {activity.data.items.map((e) => (
                      <li key={e.id} className="flex flex-col gap-0.5 py-2">
                        <span className="text-sm">{describeEvent(e)}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(e.at)} · {actorLabel(e)}
                        </span>
                      </li>
                    ))}
                  </Rows>
                )}
              </Panel>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Practices opened in the last 30 days against the 30 before (the trend badge of dashboard-01). */
function practiceTrend(activity: NonNullable<Summary['activity']>) {
  const sum = (days: typeof activity) => days.reduce((n, d) => n + d.practices, 0);
  const last = sum(activity.slice(-30));
  const previous = sum(activity.slice(-60, -30));
  const direction: 'up' | 'down' | 'flat' =
    last > previous ? 'up' : last < previous ? 'down' : 'flat';
  const percent = previous === 0 ? 0 : Math.round((Math.abs(last - previous) / previous) * 100);
  const change =
    previous === 0
      ? last === 0
        ? 'stabile'
        : 'in crescita'
      : direction === 'flat'
        ? 'stabile'
        : `${direction === 'up' ? '+' : '−'}${percent}%`;
  return { last, previous, direction, change };
}

/**
 * An indicator of the home, as the section cards of dashboard-01: what it counts, the number, a
 * badge on the right and two lines below; the whole card is a link.
 */
function Kpi({
  to,
  icon,
  value,
  label,
  badge,
  note,
  detail,
  tone,
  trend,
}: {
  to: string;
  icon: React.ReactNode;
  value: number;
  label: string;
  badge: string;
  note: string;
  detail: string;
  tone?: 'alert' | 'warn';
  trend?: 'up' | 'down' | 'flat';
}) {
  const TrendIcon = trend === 'down' ? TrendingDown : TrendingUp;
  return (
    <li className="flex">
      <Card
        className={cn(
          '@container/card relative w-full gap-3 bg-linear-to-t from-primary/5 to-card transition-colors hover:border-primary/40',
          tone === 'warn' && 'from-warning-background',
          tone === 'alert' && 'from-destructive/10',
        )}
      >
        <CardHeader>
          <CardDescription className="first-letter:uppercase">{label}</CardDescription>
          <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
            <Link
              to={to}
              aria-label={`${value} ${label}`}
              className="text-foreground no-underline after:absolute after:inset-0 after:rounded-xl"
            >
              {value}
            </Link>
          </CardTitle>
          <CardAction>
            <Badge
              variant={tone ? 'warning' : 'outline'}
              className={cn(tone === 'alert' && 'bg-destructive/10 text-destructive')}
            >
              {trend && trend !== 'flat' && <TrendIcon aria-hidden />}
              {badge}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardFooter className="flex-col items-start gap-1 text-sm">
          <span
            className={cn(
              'flex items-center gap-2 font-medium [&_svg]:size-4',
              tone === 'alert' && 'text-destructive',
            )}
          >
            {note}
            {icon}
          </span>
          <span className="text-muted-foreground">{detail}</span>
        </CardFooter>
      </Card>
    </li>
  );
}

/** The sections of the sector a person with a narrow role may open, as the home. */
function YourSections({ me }: { me: Me }) {
  const features = dashboardSectorFeatures(me);
  return (
    <Card className="gap-2" role="region" aria-labelledby="home-sections">
      <CardHeader>
        <CardTitle id="home-sections">Le tue sezioni</CardTitle>
      </CardHeader>
      {features.length === 0 ? (
        <Empty>Il tuo ruolo non apre ancora nessuna sezione: chiedi all’amministratore.</Empty>
      ) : (
        <Rows>
          {features.map((f) => (
            <li key={f.id} className="flex flex-col gap-0.5 py-2">
              <Link to={sectorPath(f.id)} className="font-medium">
                {f.label}
              </Link>
              <span className="text-sm text-muted-foreground">{f.description}</span>
            </li>
          ))}
        </Rows>
      )}
    </Card>
  );
}

function Panel({
  id,
  title,
  more,
  children,
}: {
  id: string;
  title: string;
  more: { to: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <Card className="gap-2" role="region" aria-labelledby={id}>
      <CardHeader>
        <CardTitle id={id}>{title}</CardTitle>
      </CardHeader>
      {children}
      <Button asChild variant="link" size="sm" className="self-start px-0">
        <Link to={more.to}>
          {more.label}
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </Card>
  );
}

function Rows({ children }: { children: React.ReactNode }) {
  return <ul className="m-0 list-none divide-y divide-border p-0">{children}</ul>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="m-0 text-sm text-muted-foreground">{children}</p>;
}

/** The kinds of usage shown on the home: the ones a company feels in a month. */
const HOME_USAGE = ['DOCUMENT_RECEIVED', 'OCR_PAGES', 'AI_CALL', 'NOTIFICATION_SENT'] as const;

/**
 * Fase 2E-2: archive, communications, usage of the month (administrators) and the functions of
 * the sector; for a network, its own box. Each box appears only when it has something to say.
 */
function OverviewPanels({ me }: { me: Me }) {
  const { api } = useSession();
  const current = me.organizations.find((o) => o.orgId === me.current.orgId);
  const usageShown = allowsAll(me, 'audit.read');
  const isNetwork = current?.type !== undefined && NETWORK_TYPES.includes(current.type);
  const overview = useQuery({
    queryKey: ['overview', me.current.orgId],
    queryFn: () => api<CompanyOverview>('/dashboard/overview'),
    retry: false,
  });
  const usage = useQuery({
    queryKey: ['usage', me.current.orgId, 'month', false],
    queryFn: () => api<OrganizationUsage>('/usage?period=month'),
    enabled: usageShown,
    retry: false,
  });
  const network = useQuery({
    queryKey: ['network-overview', me.current.orgId],
    queryFn: () => api<NetworkOverview>('/network/dashboard'),
    enabled: isNetwork && allowsAll(me, 'network.stats'),
    retry: false,
  });
  const o = overview.data;
  const u = usage.data;
  const n = network.data;
  const quotaOf = (kind: string) => u?.quotas?.find((q) => q.kind === kind);

  return (
    <>
      {n && (
        <Panel
          id="home-network"
          title="La rete"
          more={
            allowsAll(me, 'network.manage')
              ? { to: '/rete', label: 'Aziende aderenti' }
              : { to: '/rete/statistiche', label: 'Statistiche della rete' }
          }
        >
          <Rows>
            <Line
              label="Aziende aderenti"
              value={`${n.members.active}${n.members.pending ? ` · ${n.members.pending} inviti in attesa` : ''}`}
            />
            <Line
              label="Richieste tramite delega"
              value={`${n.requests.open} aperte · ${n.requests.overdue} scadute · ${n.requests.fulfilled30} evase in 30 giorni`}
            />
            <Line
              label="Deleghe ricevute"
              value={`${n.grants.active} attive · ${n.grants.expiring} in scadenza`}
            />
            <Line
              label="Comunicazioni in 30 giorni"
              value={`${n.communications.sent} inviate · lette ${readShare(n.communications)}`}
            />
            {n.workload.length > 0 && (
              <Line
                label="Richieste aperte per persona"
                value={n.workload.map((w) => `${w.email}: ${w.open}`).join(' · ')}
              />
            )}
          </Rows>
        </Panel>
      )}
      {o?.archive && (
        <Panel
          id="home-archive"
          title="Archivio"
          more={{ to: '/archivio', label: 'Apri l’archivio' }}
        >
          <Rows>
            <Line label="Documenti da verificare" value={String(o.archive.toVerify)} />
            <Line label="In scadenza nei prossimi 30 giorni" value={String(o.archive.expiring)} />
          </Rows>
        </Panel>
      )}
      {o && o.communicationsUnread !== null && (
        <Panel
          id="home-communications"
          title="Comunicazioni"
          more={{ to: '/comunicazioni', label: 'Tutte le comunicazioni' }}
        >
          {o.communicationsUnread === 0 ? (
            <Empty>Nessuna comunicazione da leggere.</Empty>
          ) : (
            <Rows>
              <Line label="Da leggere" value={String(o.communicationsUnread)} />
            </Rows>
          )}
        </Panel>
      )}
      {u && (
        <Panel
          id="home-usage"
          title="Consumi del mese"
          more={{ to: '/attivita/consumi', label: 'Tutti i consumi' }}
        >
          <Rows>
            {HOME_USAGE.map((kind) => {
              const used = u.totals.find((t) => t.kind === kind)?.quantity ?? 0;
              const quota = quotaOf(kind);
              return (
                <Line
                  key={kind}
                  label={USAGE_LABELS[kind]}
                  value={
                    quota ? `${used} su ${quota.monthlyLimit} (${quota.percent}%)` : String(used)
                  }
                />
              );
            })}
          </Rows>
        </Panel>
      )}
      {o && o.modules.length > 0 && (
        <Panel
          id="home-modules"
          title="Funzioni attive"
          more={
            allowsAll(me, 'organization.manage') && hasCompanyProfile(current)
              ? { to: '/moduli-agricoli', label: 'Moduli agricoli' }
              : { to: sectorPath(o.modules[0].id), label: `Apri ${o.modules[0].label}` }
          }
        >
          <Rows>
            {o.modules.map((m) => (
              <li key={m.id} className="py-2 text-sm">
                <Link to={sectorPath(m.id)}>{m.label}</Link>
              </li>
            ))}
          </Rows>
        </Panel>
      )}
    </>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <li className="flex flex-col gap-0.5 py-2">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </li>
  );
}
