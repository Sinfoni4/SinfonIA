import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { describeError } from '../api/client';
import {
  lastChangeText,
  OWN_CHANNEL_LABELS,
  OWN_FEATURES_PATH,
  whyNot,
  type OwnCommonFeature,
  type OwnFeatures,
  type OwnSectorFeature,
} from '../api/own-features';
import { useSession } from '../session/session';

import type { MemberChannel } from '../api/member-modules';

import { useMutation } from '@/hooks/use-mutation';

type Change = { feature: string; label: string; enabled: boolean; channel?: MemberChannel };

const CHANNELS: MemberChannel[] = ['dashboard', 'miniapp'];
const FROM: Record<MemberChannel | 'everywhere', string> = {
  dashboard: ' dalla dashboard',
  miniapp: ' dalla Mini App',
  everywhere: '',
};
const where = (c: Change) => (c.channel ? ` (${OWN_CHANNEL_LABELS[c.channel]})` : '');

/**
 * M10b-2: the administrator turns the functions of the organization on and off. Each change asks
 * first, saves at once and never deletes anything; the server refuses what the platform keeps.
 */
export function OwnFeaturesCard({ orgId }: { orgId: string }) {
  const { api, refreshMe } = useSession();
  const queryClient = useQueryClient();
  const queryKey = ['own-features', orgId];
  const query = useQuery({ queryKey, queryFn: () => api<OwnFeatures>(OWN_FEATURES_PATH) });
  const [change, setChange] = useState<Change | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: ({ feature, enabled, channel }: Change) =>
      api<OwnFeatures>(OWN_FEATURES_PATH, {
        method: 'POST',
        body: channel ? { feature, enabled, channel } : { feature, enabled },
      }),
    onSuccess: async (data, c) => {
      queryClient.setQueryData(queryKey, data);
      setChange(null);
      setNotice(`«${c.label}»${where(c)}: ${c.enabled ? 'acceso' : 'spento'}.`);
      // The menu follows what is on. The form of the settings keeps what is being typed.
      await refreshMe();
      await queryClient.invalidateQueries({
        predicate: ({ queryKey: [first] }) => first !== 'organization' && first !== 'own-features',
      });
    },
    // Someone else may have changed it meanwhile (the platform, the network): show how it is.
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
  const ask = (c: Change) => {
    setNotice(null);
    save.reset();
    setChange(c);
  };
  const confirm = (feature: string) =>
    change?.feature === feature ? (
      <Confirm
        change={change}
        busy={save.isPending}
        error={save.isError ? describeError(save.error) : undefined}
        onConfirm={() => save.mutate(change)}
        onCancel={() => setChange(null)}
      />
    ) : null;

  const data = query.data;
  // First what can be turned on or is on; the rest, only to know it exists, below.
  const isUsable = (f: OwnSectorFeature) => f.dashboard || f.miniApp || whyNot(f) === undefined;
  const usable = data?.features.filter(isUsable) ?? [];
  const others = data?.features.filter((f) => !isUsable(f)) ?? [];
  return (
    <section className="card form" aria-labelledby="own-features-title">
      <h2 id="own-features-title">Moduli</h2>
      <p className="muted">
        Che cosa usa la tua organizzazione. Le modifiche valgono subito per tutte le persone e
        restano nel registro attività. Spegnere non cancella nulla: i dati tornano riaccendendo.
      </p>
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {data && (
        <>
          <h3 className="mt-4 mb-1 text-base font-semibold">Funzioni comuni</h3>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {data.common.map((f) => (
              <Common key={f.id} feature={f} busy={save.isPending} onAsk={ask}>
                {confirm(f.id)}
              </Common>
            ))}
          </ul>
          {data.features.length > 0 && (
            <>
              <h3 className="mt-4 mb-1 text-base font-semibold">
                Moduli del settore {data.sector.label}
              </h3>
              {usable.length > 0 ? (
                <SectorList features={usable} busy={save.isPending} onAsk={ask} confirm={confirm} />
              ) : (
                <p className="muted">Nessun modulo disponibile per ora: chiedi alla piattaforma.</p>
              )}
              {others.length > 0 && (
                <details>
                  <summary className="cursor-pointer">
                    Altri moduli del settore ({others.length})
                  </summary>
                  <div className="mt-3">
                    <SectorList
                      features={others}
                      busy={save.isPending}
                      onAsk={ask}
                      confirm={confirm}
                    />
                  </div>
                </details>
              )}
              <p className="muted">
                I moduli del settore si usano nella dashboard e nella Mini App di Telegram. La web
                app per il telefono ne mostra l&apos;elenco nella pagina Account.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

type RowProps<F> = {
  feature: F;
  busy: boolean;
  onAsk: (c: Change) => void;
  children: ReactNode;
};

function SectorList({
  features,
  busy,
  onAsk,
  confirm,
}: {
  features: OwnSectorFeature[];
  busy: boolean;
  onAsk: (c: Change) => void;
  confirm: (feature: string) => ReactNode;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-4 p-0">
      {features.map((f) => (
        <Sector key={f.id} feature={f} busy={busy} onAsk={onAsk}>
          {confirm(f.id)}
        </Sector>
      ))}
    </ul>
  );
}

function Common({ feature: f, busy, onAsk, children }: RowProps<OwnCommonFeature>) {
  return (
    <li className="flex flex-col gap-1">
      <label className="checkbox">
        <input
          type="checkbox"
          checked={f.on}
          disabled={busy || f.locked}
          onChange={() => onAsk({ feature: f.id, label: f.label, enabled: !f.on })}
        />{' '}
        {f.label}
      </label>
      {f.locked && (
        <p className="muted m-0 text-sm">
          {f.on ? 'Accesa' : 'Spenta'} dalla piattaforma: per cambiarla, chiedi alla piattaforma.
        </p>
      )}
      {f.lastChange && <p className="muted m-0 text-sm">{lastChangeText(f.lastChange)}</p>}
      {children}
    </li>
  );
}

function Sector({ feature: f, busy, onAsk, children }: RowProps<OwnSectorFeature>) {
  const refused = whyNot(f);
  return (
    <li className="flex flex-col gap-1">
      <p className="m-0 font-medium">{f.label}</p>
      <p className="muted m-0 text-sm">{f.description}</p>
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        {CHANNELS.map((channel) => {
          const on = channel === 'dashboard' ? f.dashboard : f.miniApp;
          return (
            <label key={channel} className="checkbox">
              <input
                type="checkbox"
                aria-label={`${f.label}: ${OWN_CHANNEL_LABELS[channel]}`}
                checked={on}
                // What is on can always be turned off.
                disabled={busy || (!on && refused !== undefined)}
                onChange={() => onAsk({ feature: f.id, label: f.label, enabled: !on, channel })}
              />{' '}
              {OWN_CHANNEL_LABELS[channel]}
            </label>
          );
        })}
      </span>
      {refused && <p className="muted m-0 text-sm">{refused}</p>}
      {f.lastChange && <p className="muted m-0 text-sm">{lastChangeText(f.lastChange)}</p>}
      {children}
    </li>
  );
}

function Confirm({
  change: c,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  change: Change;
  busy: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The question opens below the box just used: the keyboard and screen readers go to it.
  useEffect(() => box.current?.focus(), [c]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="card flex flex-col gap-2"
      role="alertdialog"
      aria-labelledby="own-feature-confirm"
      aria-describedby="own-feature-effect"
    >
      <p id="own-feature-confirm" className="m-0">
        {c.enabled ? 'Accendere' : 'Spegnere'} <strong>{c.label}</strong>
        {where(c)}?
      </p>
      <p id="own-feature-effect" className="muted m-0 text-sm">
        {c.enabled
          ? 'Vale subito per tutte le persone dell’organizzazione e conta come un’attivazione.'
          : `Nessuno potrà più usarlo${FROM[c.channel ?? 'everywhere']}. I dati restano e tornano riaccendendo.`}
      </p>
      <span className="actions">
        <button type="button" disabled={busy} onClick={onConfirm}>
          {c.enabled ? 'Accendi' : 'Spegni'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Annulla
        </button>
      </span>
      {error && (
        <p className="error m-0" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
