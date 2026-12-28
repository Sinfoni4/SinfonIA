import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { ModuleFrame, registerKey } from './ModuleScreen';
import { LongRows, Row, Rows, Section } from './parts';

import type { ModulePageProps } from './parts';

import {
  cropStartText,
  describeAnomaly,
  hectares,
  type CropLine,
  type CropPlan,
  type CropPlanVersion,
  type LandAnomaly,
  type Plot,
} from '@/api/land';
import { dayLabel } from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useMe, useSession } from '@/session/session';

/** Da quanti appezzamenti in su serve cercare. */
const MANY = 8;

/** L'anno della campagna, dall'indirizzo: così resta passando a un appezzamento e tornando. */
function useCampaign() {
  const [params, setParams] = useSearchParams();
  const now = new Date().getFullYear();
  const years = [now + 1, now, now - 1];
  const asked = Number(params.get('campagna'));
  return {
    years,
    year: years.includes(asked) ? asked : now,
    choose: (year: number) => setParams({ campagna: String(year) }, { replace: true }),
  };
}

function usePlots() {
  const { api } = useSession();
  const { orgId } = useMe().current;
  return useQuery({
    queryKey: [...registerKey(orgId, 'land'), 'plots'],
    queryFn: () => api<Plot[]>('/land/plots'),
  });
}

/** Le colture di una campagna: dell'ultima versione approvata, altrimenti della bozza. */
function useCrops(year: number) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  return useQuery({
    queryKey: [...registerKey(orgId, 'land'), 'crops', year],
    queryFn: async (): Promise<{ source: string; lines: CropLine[] }> => {
      const plan = await api<CropPlan>(`/land/crop-plans/${year}`);
      const latest = plan.versions.at(0);
      if (latest) {
        const { lines } = await api<CropPlanVersion>(`/land/crop-plan-versions/${latest.id}`);
        return {
          source: `Colture dal piano ${year}, versione ${latest.version} approvata.`,
          lines,
        };
      }
      return {
        source: plan.draft.length
          ? `Colture dalla bozza del piano ${year}: nessuna versione approvata.`
          : `Nessun piano colturale per il ${year}.`,
        lines: plan.draft,
      };
    },
  });
}

/** Terreni, sola lettura: appezzamenti con superficie e coltura, e che cosa controllare. */
export function LandPage({ module }: ModulePageProps) {
  const { api } = useSession();
  const { orgId } = useMe().current;
  const { years, year, choose } = useCampaign();
  const [search, setSearch] = useState('');
  const plots = usePlots();
  const crops = useCrops(year);
  const anomalies = useQuery({
    queryKey: [...registerKey(orgId, 'land'), 'anomalies'],
    queryFn: () => api<LandAnomaly[]>('/land/anomalies'),
  });
  const all = plots.data ?? [];
  const cropsOf = (id: string) =>
    [...new Set((crops.data?.lines ?? []).filter((l) => l.plotId === id).map((l) => l.crop))].join(
      ', ',
    );
  const wanted = search.trim().toLowerCase();
  const found = all.filter(
    (p) =>
      !wanted ||
      p.name.toLowerCase().includes(wanted) ||
      cropsOf(p.id).toLowerCase().includes(wanted),
  );
  const problems = anomalies.data ?? [];
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      <p className="documenti__subtitle">
        Sola lettura: appezzamenti, particelle e piano colturale si cambiano nella dashboard.
      </p>
      <div className="entry-form module__choice">
        <label>
          Campagna
          <select value={year} onChange={(e) => choose(Number(e.target.value))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        {all.length > MANY && (
          <label>
            Cerca un appezzamento o una coltura
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        )}
      </div>
      {crops.data && <p className="documenti-note">{crops.data.source}</p>}
      {crops.isError && !crops.data && (
        <LoadProblem error={crops.error} onRetry={() => void crops.refetch()} />
      )}
      <Section
        title="Appezzamenti"
        query={plots}
        empty={
          found.length === 0 &&
          (all.length ? 'Nessun appezzamento trovato.' : 'Nessun appezzamento ancora.')
        }
      >
        {found.length > 0 && (
          <>
            <p className="documenti-note">
              {found.length} {found.length === 1 ? 'appezzamento' : 'appezzamenti'},{' '}
              {hectares(found.reduce((sum, p) => sum + p.area, 0))}
            </p>
            <LongRows key={wanted} label="Appezzamenti" items={found}>
              {(p) => (
                <Row
                  key={p.id}
                  title={p.name}
                  notes={[crops.data && (cropsOf(p.id) || `nessuna coltura nel ${year}`)]}
                  side={hectares(p.area)}
                  to={`/moduli/land/${p.id}?campagna=${year}`}
                />
              )}
            </LongRows>
          </>
        )}
      </Section>
      <Section
        title="Da controllare"
        query={anomalies}
        empty={problems.length === 0 && 'Nulla da controllare.'}
      >
        {problems.length > 0 && (
          <LongRows label="Da controllare" items={problems}>
            {(a, i) => <Row key={i} title={describeAnomaly(a)} />}
          </LongRows>
        )}
      </Section>
    </ModuleFrame>
  );
}

/** Un appezzamento: le colture della campagna e le particelle di oggi. */
export function PlotPage({ module, id }: ModulePageProps) {
  const { year } = useCampaign();
  const plots = usePlots();
  const crops = useCrops(year);
  const plot = plots.data?.find((p) => p.id === id);
  const lines = (crops.data?.lines ?? []).filter((l) => l.plotId === id);
  return (
    <ModuleFrame module={module} title={plot?.name ?? 'Appezzamento'} backTo="/moduli/land">
      {plots.isPending && <p className="documenti__status">Caricamento…</p>}
      {plots.isError && !plots.data && (
        <LoadProblem error={plots.error} onRetry={() => void plots.refetch()} />
      )}
      {plots.data && !plot && (
        <p className="documenti-empty">Appezzamento non trovato: forse è stato archiviato.</p>
      )}
      {plot && (
        <>
          <p className="documenti__subtitle">{hectares(plot.area)}</p>
          {plot.notes && <p className="documenti-note module__wrap">{plot.notes}</p>}
          <Section
            title={`Colture ${year}`}
            query={crops}
            empty={lines.length === 0 && `Nessuna coltura nel ${year}.`}
          >
            {lines.length > 0 && (
              <>
                <p className="documenti-note">{crops.data?.source}</p>
                <Rows label="Colture">
                  {lines.map((l) => (
                    <Row
                      key={l.id}
                      title={[l.crop, l.variety].filter(Boolean).join(' · ')}
                      notes={[
                        (l.start || l.startDate) && cropStartText(l),
                        l.harvestDate && `Raccolta ${dayLabel(l.harvestDate)}`,
                        l.notes,
                      ]}
                      side={hectares(l.area)}
                    />
                  ))}
                </Rows>
              </>
            )}
          </Section>
          <Section
            title="Particelle"
            empty={plot.links.length === 0 && 'Nessuna particella collegata oggi.'}
          >
            {plot.links.length > 0 && (
              <Rows label="Particelle">
                {plot.links.map((l) => (
                  <Row
                    key={l.id}
                    title={l.parcelLabel}
                    notes={[
                      `dal ${dayLabel(l.validFrom)}${l.validTo ? ` al ${dayLabel(l.validTo)}` : ''}`,
                    ]}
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
