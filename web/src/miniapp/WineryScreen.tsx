import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import {
  describeWineryError,
  kgText,
  litersText,
  OPERATION_KIND_LABELS,
  type WineryLedger,
  type WineryOverview,
} from '../api/winery';
import { useSession } from '../session/session';

import { BackIcon } from './icons';

import type { Me } from '../api/client';

/**
 * Fase 7D-3b (AGR-04): the cellar in the Mini App, read only. What every vessel holds, the grapes
 * and the packaged stock, the last operations with the warnings accepted, the open deadlines of
 * the rules on the cellar. Operations are written in the dashboard: their forms are long and have
 * warnings to accept. Only for the people of the company.
 */

const it = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');

function Problem({ error }: { error: unknown }) {
  return (
    <p className="ma-message error" role="alert">
      {describeWineryError(error)}
    </p>
  );
}

export function WineryScreen({ me, label }: { me: Me; label: string }) {
  const { api } = useSession();
  const [selected, setSelected] = useState('');
  const key = ['miniapp', 'winery', me.current.orgId];
  const overview = useQuery({
    queryKey: [...key, 'overview'],
    queryFn: () => api<WineryOverview>('/winery'),
  });
  const active = overview.data?.wineries.filter((w) => !w.archivedAt) ?? [];
  const current = active.find((w) => w.id === selected) ?? active[0] ?? null;
  const ledger = useQuery({
    queryKey: [...key, 'ledger', current?.id],
    queryFn: () => api<WineryLedger>(`/winery/wineries/${current.id}/ledger`),
    enabled: current !== null,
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
    <>
      <header className="ma-panel-head">
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
        <h1>{label}</h1>
        <span style={{ width: 44 }} aria-hidden="true" />
      </header>
      {overview.isError && <Problem error={overview.error} />}
      {overview.data && active.length === 0 && (
        <p className="ma-muted">Nessuna cantina: aggiungila dalla dashboard.</p>
      )}
      {active.length > 1 && current && (
        <section className="ma-list">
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
        </section>
      )}
      <section className="ma-list" aria-label="Scadenze vitivinicole">
        <div className="ma-list-head">
          <h2>Scadenze</h2>
        </div>
        {overview.data && deadlines.length === 0 && (
          <p className="ma-muted">Nessuna scadenza aperta.</p>
        )}
        {deadlines.slice(0, 10).map((d) => (
          <div key={d.id} className="ma-row">
            <span className="ma-row-title">
              {d.title}
              {d.certainty === 'TO_VERIFY' && <small className="ma-row-sub">da verificare</small>}
            </span>
            <span className="ma-row-when">{it(d.dueDate)}</span>
          </div>
        ))}
      </section>
      {current && (
        <>
          <section className="ma-list" aria-label="Contenuto dei vasi">
            <div className="ma-list-head">
              <h2>Vasi · {current.name}</h2>
            </div>
            {ledger.isError && <Problem error={ledger.error} />}
            {ledger.isPending && <p className="ma-muted">Caricamento…</p>}
            {vessels.map((v) => (
              <div key={v.vesselId} className="ma-row">
                <span className="ma-row-title">
                  {v.code}
                  <small className="ma-row-sub">{v.productName ?? 'vuoto'}</small>
                </span>
                <span className="ma-row-when">
                  {litersText(v.liters)} / {litersText(v.capacityLiters)}
                </span>
              </div>
            ))}
            {(balances?.grapes ?? []).map((g) => (
              <div key={`gr-${g.productId}`} className="ma-row">
                <span className="ma-row-title">
                  Uve in carico
                  <small className="ma-row-sub">{g.productName}</small>
                </span>
                <span className="ma-row-when">{kgText(g.kg)}</span>
              </div>
            ))}
            {(balances?.packaged ?? []).map((p) => (
              <div key={`pk-${p.productId}`} className="ma-row">
                <span className="ma-row-title">
                  Confezionato
                  <small className="ma-row-sub">{p.productName}</small>
                </span>
                <span className="ma-row-when">{litersText(p.liters)}</span>
              </div>
            ))}
          </section>
          <section className="ma-list" aria-label="Ultime operazioni">
            <div className="ma-list-head">
              <h2>Ultime operazioni</h2>
            </div>
            {ledger.data && operations.length === 0 && (
              <p className="ma-muted">Nessuna operazione ancora.</p>
            )}
            {operations.map((o) => (
              <div key={o.id} className="ma-row">
                <span className="ma-row-title">
                  {o.number}/{o.year} · {OPERATION_KIND_LABELS[o.kind]}
                  {o.voidedAt && <small className="ma-row-sub">annullata</small>}
                  {o.acceptedWarnings.map((w) => (
                    <small key={w} className="ma-row-sub error">
                      {w}
                    </small>
                  ))}
                </span>
                <span className="ma-row-when">{it(o.occurredOn)}</span>
              </div>
            ))}
          </section>
          <p className="ma-muted">
            Sola lettura: le operazioni si scrivono nella dashboard. SinfonIA non invia nulla al
            SIAN.
          </p>
        </>
      )}
    </>
  );
}
