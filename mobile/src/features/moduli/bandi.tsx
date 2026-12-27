import { useQuery } from '@tanstack/react-query';

import { ModuleFrame, registerKey } from './ModuleScreen';
import { LongRows, Row, Rows, Section } from './parts';

import type { ModulePageProps } from './parts';

import { describeCallError, euro, REQUIREMENT_LABELS, type CompanyCall } from '@/api/calls';
import { contributionText, type ApplicationSummary } from '@/api/grant-applications';
import { dayLabel } from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useMe, useSession } from '@/session/session';

/** Sotto questi giorni la chiusura è vicina. */
const SOON = 7;

function closing(call: CompanyCall): string | undefined {
  if (call.closed) return 'chiuso';
  if (call.daysLeft === null) return undefined;
  if (call.daysLeft === 0) return 'chiude oggi';
  return call.daysLeft === 1 ? 'chiude domani' : `tra ${call.daysLeft} giorni`;
}
const soon = (call: CompanyCall) => !call.closed && call.daysLeft !== null && call.daysLeft <= SOON;

function useApplications() {
  const { api } = useSession();
  const { orgId } = useMe().current;
  return useQuery({
    queryKey: [...registerKey(orgId, 'grants'), 'applications'],
    queryFn: () => api<ApplicationSummary[]>('/grant-applications'),
  });
}

function Application({ a, to }: { a: ApplicationSummary; to?: string }) {
  return (
    <Row
      title={a.title}
      notes={[
        contributionText(a.contribution),
        a.submittedOn && `presentata il ${dayLabel(a.submittedOn)}`,
        a.protocolNumber && `protocollo ${a.protocolNumber}`,
        a.reportingDueOn && `rendicontazione entro il ${dayLabel(a.reportingDueOn)}`,
      ]}
      side={a.stateLabel}
      to={to}
    />
  );
}

function Disclaimer() {
  return (
    <p className="documenti__subtitle">
      Sola lettura. La compatibilità è solo un’indicazione sui dati dell’azienda: verifica sempre il
      testo ufficiale. SinfonIA non invia domande.
    </p>
  );
}

/** Bandi, sola lettura: le domande dell'azienda e i bandi aperti per lei. */
export function GrantsPage({ module }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const applications = useApplications();
  const calls = useQuery({
    queryKey: [...registerKey(orgId, 'grants'), 'calls'],
    queryFn: () => api<CompanyCall[]>('/calls'),
  });
  const mine = applications.data ?? [];
  const rows = calls.data ?? [];
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      <Disclaimer />
      <Section
        title="Le tue domande"
        query={applications}
        describe={describeCallError}
        empty={mine.length === 0 && 'Nessuna domanda ancora.'}
      >
        {mine.length > 0 && (
          <Rows label="Le tue domande">
            {mine.map((a) => (
              <Application key={a.id} a={a} to={`/moduli/grants/${a.callId}`} />
            ))}
          </Rows>
        )}
      </Section>
      <Section
        title="Bandi"
        query={calls}
        describe={describeCallError}
        empty={rows.length === 0 && 'Nessun bando aperto per l’azienda in questo momento.'}
      >
        {rows.length > 0 && (
          <LongRows label="Bandi" items={rows}>
            {(c) => (
              <Row
                key={c.callId}
                title={c.version.title}
                notes={[
                  c.version.funder,
                  c.compatibility.label,
                  c.followed && 'lo segui',
                  c.version.closesOn && `chiusura: ${dayLabel(c.version.closesOn)}`,
                ]}
                side={closing(c)}
                alert={soon(c)}
                to={`/moduli/grants/${c.callId}`}
              />
            )}
          </LongRows>
        )}
      </Section>
    </ModuleFrame>
  );
}

/** Un bando: scadenza, importi, requisiti, e a che punto è la domanda dell'azienda. */
export function CallPage({ module, id }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const applications = useApplications();
  const call = useQuery({
    queryKey: [...registerKey(orgId, 'grants'), 'call', id],
    queryFn: () => api<CompanyCall>(`/calls/${encodeURIComponent(id)}`),
  });
  const mine = (applications.data ?? []).filter((a) => a.callId === id);
  const c = call.data;
  const v = c?.version;
  const facts: Array<[string, string | null | false | undefined]> = v
    ? [
        ['Ente', v.funder],
        ['Dove', v.regionLabel],
        ['Apertura', v.opensOn && dayLabel(v.opensOn)],
        ['Chiusura', v.closesOn ? dayLabel(v.closesOn) : 'non indicata'],
        ['Dotazione', v.totalBudget && euro(v.totalBudget)],
        ['Contributo', v.ratePercent && `${v.ratePercent.replace(/\.0+$/, '').replace('.', ',')}%`],
        ['Massimo per domanda', v.maxGrant && euro(v.maxGrant)],
        ['Spese ammissibili', v.expenseCategories.map((x) => x.label).join(', ')],
        [
          'Documenti richiesti',
          v.documents.map((d) => (d.required ? d.label : `${d.label} (facoltativo)`)).join(', '),
        ],
        ['Ritirato', v.state === 'WITHDRAWN' && (v.withdrawReason ?? 'sì')],
      ]
    : [];
  return (
    <ModuleFrame module={module} title={v?.title ?? 'Bando'} backTo="/moduli/grants">
      <Disclaimer />
      {(mine.length > 0 || applications.isError) && (
        <Section title="La tua domanda" query={applications} describe={describeCallError}>
          {mine.length > 0 && (
            <Rows label="La tua domanda">
              {mine.map((a) => (
                <Application key={a.id} a={a} />
              ))}
            </Rows>
          )}
        </Section>
      )}
      {call.isPending && <p className="documenti__status">Caricamento…</p>}
      {call.isError && !c && (
        <LoadProblem
          error={call.error}
          describe={describeCallError}
          onRetry={() => void call.refetch()}
        />
      )}
      {c && v && (
        <>
          <Section title="Il bando">
            {closing(c) && <p className="documenti-note">{closing(c)}</p>}
            {v.summary && <p className="module__wrap">{v.summary}</p>}
            <dl className="entry-fields">
              {facts
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
            {/^https?:\/\//i.test(v.sourceUrl) && (
              <a
                className="module__dashboard"
                href={v.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Apri la fonte ufficiale
              </a>
            )}
          </Section>
          <Section
            title={`Requisiti: ${c.compatibility.label.toLowerCase()}`}
            empty={c.compatibility.requirements.length === 0 && 'Nessun requisito indicato.'}
          >
            {c.compatibility.requirements.length > 0 && (
              <Rows label="Requisiti">
                {c.compatibility.requirements.map((r) => (
                  <Row
                    key={r.id}
                    title={r.text}
                    notes={[r.reason]}
                    side={REQUIREMENT_LABELS[r.result]}
                    alert={r.result === 'NOT_MET'}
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
