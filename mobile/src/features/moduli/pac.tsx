import { useQuery } from '@tanstack/react-query';

import { ModuleFrame, registerKey } from './ModuleScreen';
import { LongRows, Row, Rows, Section } from './parts';

import type { ModulePageProps } from './parts';

import { hectares } from '@/api/land';
import {
  describePacCheck,
  describePacError,
  type Campaign,
  type CampaignSummary,
  type Checklist,
  type PacCases,
  type PacRequest,
} from '@/api/pac';
import { dayLabel, momentLabel } from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useMe, useSession } from '@/session/session';

const interventions = (n: number) => `${n} ${n === 1 ? 'intervento' : 'interventi'}`;

/** Campagne PAC, sola lettura: una per anno, con il suo stato. */
export function PacPage({ module }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const list = useQuery({
    queryKey: [...registerKey(orgId, 'pac_campaign'), 'list'],
    queryFn: () => api<CampaignSummary[]>('/pac/campaigns'),
  });
  const rows = list.data ?? [];
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      <p className="documenti__subtitle">
        Sola lettura: le campagne si compilano nella dashboard. SinfonIA non presenta la domanda e
        non decide se l’azienda ha diritto a un intervento.
      </p>
      <Section
        title="Campagne"
        query={list}
        describe={describePacError}
        empty={rows.length === 0 && 'Nessuna campagna ancora.'}
      >
        {rows.length > 0 && (
          <Rows label="Campagne">
            {rows.map((c) => (
              <Row
                key={c.id}
                title={`Campagna ${c.year}`}
                notes={[
                  c.payingAgency ?? 'Organismo pagatore da indicare',
                  `${interventions(c.interventions)} · ${hectares(c.area)}`,
                ]}
                side={c.stateLabel}
                alert={c.state === 'TO_INTEGRATE'}
                to={`/moduli/pac_campaign/${c.id}`}
              />
            ))}
          </Rows>
        )}
      </Section>
    </ModuleFrame>
  );
}

/** Una campagna: a che punto è e che cosa manca. */
export function PacCampaignPage({ module, id }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const key = [...registerKey(orgId, 'pac_campaign'), id];
  const path = `/pac/campaigns/${encodeURIComponent(id)}`;
  const campaign = useQuery({
    queryKey: [...key, 'campaign'],
    queryFn: () => api<Campaign>(path),
  });
  const c = campaign.data;
  // Ognuna per conto suo: se una lettura cade, le altre si vedono lo stesso.
  const checklist = useQuery({
    queryKey: [...key, 'checklist'],
    queryFn: () => api<Checklist>(`${path}/checklist`),
    enabled: c !== undefined,
  });
  const requests = useQuery({
    queryKey: [...key, 'requests'],
    queryFn: () => api<PacRequest[]>(`${path}/requests`),
    enabled: c !== undefined,
  });
  const cases = useQuery({
    queryKey: [...key, 'anomalies'],
    queryFn: () => api<PacCases>(`${path}/anomalies`),
    enabled: c !== undefined,
  });
  // Prima ciò che si applica di sicuro, poi ciò che è da verificare.
  const toDo = (checklist.data?.items ?? [])
    .filter((i) => !i.removed && i.effective !== 'NOT_APPLICABLE' && i.status === 'TO_DO')
    .sort((a, b) => Number(b.effective === 'APPLIES') - Number(a.effective === 'APPLIES'));
  const waiting = (requests.data ?? []).filter((r) => r.state === 'OPEN');
  const open = (cases.data?.cases ?? []).filter((x) => x.state !== 'CLOSED');
  return (
    <ModuleFrame
      module={module}
      title={c ? `Campagna ${c.year}` : 'Campagna PAC'}
      backTo="/moduli/pac_campaign"
    >
      {campaign.isPending && <p className="documenti__status">Caricamento…</p>}
      {campaign.isError && !c && (
        <LoadProblem
          error={campaign.error}
          describe={describePacError}
          onRetry={() => void campaign.refetch()}
        />
      )}
      {c && (
        <>
          <Rows label="Stato della campagna">
            <Row
              title={c.stateLabel}
              notes={[
                c.payingAgency ?? 'Organismo pagatore da indicare',
                `${interventions(c.interventions)} · ${hectares(c.area)}`,
                c.deliveredAt && `Consegnata il ${momentLabel(c.deliveredAt)}`,
              ]}
            />
          </Rows>
          <Section title="Che cosa manca" empty={c.checks.length === 0 && 'Nulla da verificare.'}>
            {c.checks.length > 0 && (
              <Rows label="Che cosa manca">
                {c.checks.map((check, i) => (
                  <Row key={i} title={describePacCheck(check)} />
                ))}
              </Rows>
            )}
          </Section>
          <Section
            title="Richieste da rispondere"
            query={requests}
            describe={describePacError}
            empty={waiting.length === 0 && 'Nessuna richiesta aperta.'}
          >
            {waiting.length > 0 && (
              <Rows label="Richieste da rispondere">
                {waiting.map((r) => (
                  <Row
                    key={r.id}
                    title={r.message}
                    notes={[r.openedBy && `da ${r.openedBy}`, r.item?.title]}
                    side={r.dueDate ? dayLabel(r.dueDate) : undefined}
                  />
                ))}
              </Rows>
            )}
          </Section>
          <Section
            title="Anomalie aperte"
            query={cases}
            describe={describePacError}
            empty={open.length === 0 && 'Nessuna anomalia aperta.'}
          >
            {open.length > 0 && (
              <Rows label="Anomalie aperte">
                {open.map((x) => (
                  <Row
                    key={x.id}
                    title={x.description}
                    notes={[
                      `${x.kindLabel} · ${x.stateLabel}`,
                      x.plots.map((p) => p.name).join(', '),
                      x.overdue && 'scaduta',
                    ]}
                    side={x.due ? dayLabel(x.due.date) : undefined}
                    alert={x.overdue}
                  />
                ))}
              </Rows>
            )}
          </Section>
          <Section
            title="Adempimenti da fare"
            query={checklist}
            describe={describePacError}
            empty={toDo.length === 0 && 'Nessun adempimento da fare.'}
          >
            {toDo.length > 0 && (
              <LongRows label="Adempimenti da fare" items={toDo}>
                {(i) => (
                  <Row
                    key={i.id}
                    title={i.title}
                    notes={[
                      i.effectiveLabel,
                      i.missing.length > 0 && `Mancano: ${i.missing.join(', ')}`,
                      i.deadline?.certainty === 'TO_VERIFY' && 'data da verificare',
                    ]}
                    side={i.deadline ? dayLabel(i.deadline.date) : undefined}
                  />
                )}
              </LongRows>
            )}
          </Section>
          <Section title="Interventi" empty={c.lines.length === 0 && 'Nessun intervento ancora.'}>
            {c.lines.length > 0 && (
              <Rows label="Interventi">
                {c.lines.map((l) => (
                  <Row
                    key={l.id}
                    title={`${l.code} · ${l.name}`}
                    notes={[l.statusLabel, !l.verified && 'da verificare']}
                    side={hectares(l.area)}
                  />
                ))}
              </Rows>
            )}
          </Section>
        </>
      )}
    </ModuleFrame>
  );
}
