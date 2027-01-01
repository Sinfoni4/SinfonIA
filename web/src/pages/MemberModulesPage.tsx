import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { describeError, type Me, allowsAll } from '../api/client';
import {
  companiesOnLabel,
  isOn,
  MEMBER_CHANNEL_LABELS,
  MEMBER_MODULES_PATH,
  memberChangeText,
  memberFeaturePath,
  type MemberChannel,
  type MemberFeature,
  type MemberModules,
  type MemberSector,
} from '../api/member-modules';
import { COMPLIANCE_LABELS, TECHNICAL_LABELS } from '../api/module-catalog';
import { NETWORK_TYPES } from '../api/organization';
import { useSession } from '../session/session';

import { Badge } from '@/components/ui/badge';
import { useMutation } from '@/hooks/use-mutation';

type Change = {
  orgId: string;
  company: string;
  feature: MemberFeature;
  channel: MemberChannel;
  enabled: boolean;
};

const CHANNELS: MemberChannel[] = ['dashboard', 'miniapp'];

/** Whether the organization follows companies: a network (its members) or a CAA (delegations). */
export function followsCompanies(me: Me): boolean {
  const type = me.organizations.find((o) => o.orgId === me.current.orgId)?.type;
  return type === 'CAA' || (type !== undefined && NETWORK_TYPES.includes(type));
}

/**
 * Fase MOD-2: the modules of the companies followed by a network or a CAA, with how many have
 * each one on, and the switches of each company. Administrators only.
 */
export function MemberModulesPage({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const allowed = allowsAll(me, 'network.manage') && followsCompanies(me);
  const [change, setChange] = useState<Change | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['member-modules', me.current.orgId],
    queryFn: () => api<MemberModules>(MEMBER_MODULES_PATH),
    enabled: allowed,
  });
  const save = useMutation({
    mutationFn: (c: Change) =>
      api(memberFeaturePath(c.orgId), {
        method: 'POST',
        body: { feature: c.feature.id, channel: c.channel, enabled: c.enabled },
      }),
    onSuccess: async (_data, c) => {
      setChange(null);
      setNotice(
        `«${c.feature.label}» ${c.enabled ? 'attivata' : 'disattivata'} nella ${MEMBER_CHANNEL_LABELS[c.channel]} di ${c.company}.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['member-modules'] });
    },
  });

  if (!allowed) {
    return (
      <>
        <h1>Moduli delle aziende</h1>
        <p className="muted">
          Questa pagina è per gli amministratori di reti, consorzi, associazioni e CAA.
        </p>
      </>
    );
  }

  const data = query.data;
  const ask = (c: Change) => {
    setNotice(null);
    save.reset();
    setChange(c);
  };

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold tracking-tight">Moduli delle aziende</h1>
        <p className="m-0 text-muted-foreground">
          {data?.kind === 'caa'
            ? 'Le aziende che hanno dato una delega al CAA'
            : 'Le aziende aderenti con adesione attiva'}
          : quali moduli hanno attivi e quali si possono attivare. Le modifiche valgono subito,
          restano nel registro attività dell&apos;azienda e ogni funzione attivata conta come
          un&apos;attivazione. Anche l&apos;amministratore dell&apos;azienda può accendere e
          spegnere i suoi moduli: vale l&apos;ultima modifica.
        </p>
      </div>
      {notice && (
        <p className="notice m-0" role="status">
          {notice}
        </p>
      )}
      {change && (
        <div
          className="card flex flex-col gap-2"
          role="alertdialog"
          aria-labelledby="confirm-title"
        >
          <p id="confirm-title" className="m-0">
            {change.enabled ? 'Attivare' : 'Disattivare'} <strong>{change.feature.label}</strong>{' '}
            nella {MEMBER_CHANNEL_LABELS[change.channel]} di <strong>{change.company}</strong>?
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={save.isPending} onClick={() => save.mutate(change)}>
              {change.enabled ? 'Attiva' : 'Disattiva'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={save.isPending}
              onClick={() => setChange(null)}
            >
              Annulla
            </button>
          </div>
          {save.isError && (
            <p className="error m-0" role="alert">
              {describeError(save.error)}
            </p>
          )}
        </div>
      )}
      {query.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {query.isError && (
        <p className="error m-0" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {data && data.sectors.length === 0 && (
        <p className="m-0 text-muted-foreground">
          {data.companies === 0
            ? data.kind === 'caa'
              ? 'Nessuna azienda ha una delega attiva verso il CAA.'
              : 'La rete non ha ancora aziende aderenti attive.'
            : 'Le aziende seguite non hanno un settore con moduli da attivare.'}
        </p>
      )}
      {data?.sectors.map((s) => (
        <Sector key={s.module} sector={s} busy={save.isPending} onAsk={ask} />
      ))}
    </div>
  );
}

function Sector({
  sector: s,
  busy,
  onAsk,
}: {
  sector: MemberSector;
  busy: boolean;
  onAsk: (c: Change) => void;
}) {
  const titleId = `sector-${s.module}`;
  const total = s.companies.length;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="m-0 text-xl font-semibold">
        {s.label} ({total} {total === 1 ? 'azienda' : 'aziende'})
      </h2>
      {s.edition && <p className="m-0 text-xs text-muted-foreground">Catalogo: {s.edition}</p>}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {s.modules.map((m) => (
          <li
            key={m.code}
            className="flex flex-col gap-2 rounded-lg border p-4"
            aria-labelledby={`module-${s.module}-${m.code}`}
          >
            <h3 id={`module-${s.module}-${m.code}`} className="m-0 text-base font-semibold">
              {m.code} · {m.title}
            </h3>
            <p className="m-0 flex flex-wrap gap-2">
              <Badge variant="outline">{TECHNICAL_LABELS[m.technical]}</Badge>
              <Badge variant={m.compliance === 'VALIDATED' ? 'secondary' : 'warning'}>
                {COMPLIANCE_LABELS[m.compliance]}
              </Badge>
              {m.features.length > 0 && (
                <Badge variant={m.companiesOn > 0 ? 'secondary' : 'outline'}>
                  {companiesOnLabel(m.companiesOn, total)}
                </Badge>
              )}
            </p>
            <p className="m-0 text-sm">{m.description}</p>
            {m.features.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">
                Nessuna funzione ancora realizzata: non si può attivare.
              </p>
            ) : (
              <Switches
                features={m.features}
                companies={s.companies}
                busy={busy}
                onAsk={onAsk}
                label={`${m.code} ${m.title}`}
              />
            )}
          </li>
        ))}
        {s.extraFeatures.length > 0 && (
          <li
            className="flex flex-col gap-2 rounded-lg border p-4"
            aria-labelledby={`module-${s.module}-extra`}
          >
            <h3 id={`module-${s.module}-extra`} className="m-0 text-base font-semibold">
              {s.modules.length > 0 ? 'Altre funzioni del settore' : 'Funzioni del settore'}
            </h3>
            <Switches
              features={s.extraFeatures}
              companies={s.companies}
              busy={busy}
              onAsk={onAsk}
              label={`altre funzioni ${s.label}`}
            />
          </li>
        )}
      </ul>
    </section>
  );
}

/** The functions of a module, with the switches of each company, behind «Gestisci per azienda». */
function Switches({
  features,
  companies,
  busy,
  onAsk,
  label,
}: {
  features: MemberFeature[];
  companies: Array<{ orgId: string; name: string }>;
  busy: boolean;
  onAsk: (c: Change) => void;
  label: string;
}) {
  return (
    <>
      <ul className="m-0 pl-5 text-sm">
        {features.map((f) => (
          <li key={f.id}>
            {f.label}
            {f.ready ? '' : ' (in preparazione: la attiva solo la piattaforma)'}:{' '}
            {companiesOnLabel(
              new Set([...f.dashboard, ...f.miniApp]).size,
              companies.length,
            ).toLowerCase()}
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer text-sm">Gestisci per azienda</summary>
        <div className="mt-2 w-full overflow-x-auto" data-slot="table-container">
          <table className="list" aria-label={`Funzioni per azienda: ${label}`}>
            <thead>
              <tr>
                <th scope="col">Azienda</th>
                {features.map((f) => (
                  <th scope="col" key={f.id}>
                    {f.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {companies.map((c) => (
                <tr key={c.orgId}>
                  <th scope="row">{c.name}</th>
                  {features.map((f) => (
                    <td key={f.id}>
                      <div className="flex flex-col gap-1">
                        {CHANNELS.map((channel) => {
                          const on = isOn(f, c.orgId, channel);
                          return (
                            <label key={channel} className="flex items-center gap-1 text-sm">
                              <input
                                type="checkbox"
                                checked={on}
                                // A function «in preparazione» is turned on by the platform only.
                                disabled={busy || (!on && !f.ready)}
                                onChange={() =>
                                  onAsk({
                                    orgId: c.orgId,
                                    company: c.name,
                                    feature: f,
                                    channel,
                                    enabled: !on,
                                  })
                                }
                              />
                              {MEMBER_CHANNEL_LABELS[channel]}
                            </label>
                          );
                        })}
                        {f.lastChanges?.[c.orgId] && (
                          <span className="text-xs text-muted-foreground">
                            {memberChangeText(f.lastChanges[c.orgId])}
                          </span>
                        )}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
