import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { ModuleFrame, registerKey } from './ModuleScreen';
import { Row, Rows, Section } from './parts';

import type { ModulePageProps } from './parts';

import { dayLabel } from '@/api/practices';
import {
  describeWineryError,
  kgText,
  litersText,
  OPERATION_KIND_LABELS,
  type WineryLedger,
  type WineryOverview,
} from '@/api/winery';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useMe, useSession } from '@/session/session';

/**
 * Cantina, sola lettura come nella Mini App: che cosa c'è nei vasi, le uve e il confezionato, le
 * ultime operazioni, le scadenze. Le operazioni si scrivono nella dashboard.
 */
export function WineryPage({ module }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const key = registerKey(orgId, 'winery');
  const [selected, setSelected] = useState('');
  const overview = useQuery({
    queryKey: [...key, 'overview'],
    queryFn: () => api<WineryOverview>('/winery'),
  });
  const active = (overview.data?.wineries ?? []).filter((w) => !w.archivedAt);
  const current = active.find((w) => w.id === selected) ?? active.at(0);
  const ledger = useQuery({
    queryKey: [...key, 'ledger', current?.id],
    queryFn: () => api<WineryLedger>(`/winery/wineries/${current?.id ?? ''}/ledger`),
    enabled: current !== undefined,
  });
  const deadlines = overview.data?.deadlines ?? [];
  const balances = ledger.data?.balances;
  const vessels = (balances?.vessels ?? []).filter((v) => !v.retired || Number(v.liters) !== 0);
  const operations = [...(ledger.data?.operations ?? [])]
    .sort(
      (a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.year - a.year || b.number - a.number,
    )
    .slice(0, 10);
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      <p className="documenti__subtitle">
        Sola lettura: le operazioni si scrivono nella dashboard. SinfonIA non invia nulla al SIAN.
      </p>
      {overview.isPending && <p className="documenti__status">Caricamento…</p>}
      {overview.isError && !overview.data && (
        <LoadProblem
          error={overview.error}
          describe={describeWineryError}
          onRetry={() => void overview.refetch()}
        />
      )}
      {overview.data && !current && (
        <p className="documenti-empty">Nessuna cantina: si aggiunge dalla dashboard.</p>
      )}
      {active.length > 1 && current && (
        <div className="entry-form module__choice">
          <label>
            Cantina
            <select value={current.id} onChange={(e) => setSelected(e.target.value)}>
              {active.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {overview.data && (
        <Section title="Scadenze" empty={deadlines.length === 0 && 'Nessuna scadenza aperta.'}>
          {deadlines.length > 0 && (
            <Rows label="Scadenze">
              {deadlines.slice(0, 10).map((d) => (
                <Row
                  key={d.id}
                  title={d.title}
                  notes={[d.certainty === 'TO_VERIFY' && 'da verificare']}
                  side={dayLabel(d.dueDate)}
                />
              ))}
            </Rows>
          )}
        </Section>
      )}
      {current && (
        <>
          <Section
            title={`Vasi · ${current.name}`}
            query={ledger}
            describe={describeWineryError}
            empty={vessels.length === 0 && 'Nessun vaso.'}
          >
            {vessels.length > 0 && (
              <Rows label="Vasi">
                {vessels.map((v) => (
                  <Row
                    key={v.vesselId}
                    title={v.code}
                    notes={[v.productName ?? 'vuoto']}
                    side={`${litersText(v.liters)} / ${litersText(v.capacityLiters)}`}
                  />
                ))}
              </Rows>
            )}
          </Section>
          {balances && balances.grapes.length + balances.packaged.length > 0 && (
            <Section title="Uve e confezionato">
              <Rows label="Uve e confezionato">
                {balances.grapes.map((g) => (
                  <Row
                    key={`uve-${g.productId}`}
                    title="Uve in carico"
                    notes={[g.productName]}
                    side={kgText(g.kg)}
                  />
                ))}
                {balances.packaged.map((p) => (
                  <Row
                    key={`conf-${p.productId}`}
                    title="Confezionato"
                    notes={[p.productName]}
                    side={litersText(p.liters)}
                  />
                ))}
              </Rows>
            </Section>
          )}
          {ledger.data && (
            <Section
              title="Ultime operazioni"
              empty={operations.length === 0 && 'Nessuna operazione ancora.'}
            >
              {operations.length > 0 && (
                <Rows label="Ultime operazioni">
                  {operations.map((o) => (
                    <Row
                      key={o.id}
                      title={`${o.number}/${o.year} · ${OPERATION_KIND_LABELS[o.kind]}`}
                      notes={[o.voidedAt && 'annullata', ...o.acceptedWarnings]}
                      side={dayLabel(o.occurredOn)}
                    />
                  ))}
                </Rows>
              )}
            </Section>
          )}
        </>
      )}
    </ModuleFrame>
  );
}
