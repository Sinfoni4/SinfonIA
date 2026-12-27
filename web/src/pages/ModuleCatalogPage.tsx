import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { describeError, type Me } from '../api/client';
import { isoToItalian } from '../api/compliance';
import { romeDay } from '../api/delegations';
import {
  COMPLIANCE_LABELS,
  filterModules,
  modulesPath,
  suggestionReason,
  TECHNICAL_LABELS,
  type CatalogFeature,
  type CatalogFilter,
  type CatalogModule,
  type ModuleCatalog,
} from '../api/module-catalog';
import { useSession } from '../session/session';

import type { ProfileChannel } from '../api/profile';

import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';

/** Fase 1D: the catalog of the agricultural modules, for the company's administrators. */
export function ModuleCatalogPage({ me }: { me: Me }) {
  return <Catalog key={me.current.orgId} channel="own" />;
}

/** The catalog of the company that gave a delegation covering its profile. */
export function DelegatedModuleCatalogPage() {
  const { grantId = '' } = useParams();
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0">
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      <Catalog key={grantId} channel={{ grantId }} />
    </div>
  );
}

const FILTERS: Array<{ value: CatalogFilter; label: string }> = [
  { value: 'all', label: 'Tutti i moduli' },
  { value: 'suggested', label: 'Suggeriti dal profilo' },
  { value: 'on', label: 'Con funzioni attive' },
];

function Catalog({ channel }: { channel: ProfileChannel }) {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['module-catalog', typeof channel === 'object' ? channel.grantId : 'own'],
    queryFn: () => api<ModuleCatalog>(modulesPath(channel)),
  });
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const catalog = query.data;
  const profileLink =
    typeof channel === 'object' ? `/deleghe/${channel.grantId}/profilo` : '/profilo-aziendale';
  const shown = catalog ? filterModules(catalog.modules, filter) : [];

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {catalog?.delegation && (
        <p className="notice banner m-0" role="note">
          Stai consultando i moduli di <strong>{catalog.delegation.grantorName}</strong> per delega,
          fino al {isoToItalian(romeDay(catalog.delegation.validUntil))}.
        </p>
      )}
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold tracking-tight">
          Moduli agricoli
          {catalog?.delegation ? ` di ${catalog.delegation.grantorName}` : ''}
        </h1>
        <p className="m-0 text-muted-foreground">
          Il catalogo dei moduli e il loro stato reale. I suggerimenti vengono dal profilo
          aziendale: sono da valutare, non sono obblighi, e non attivano né fanno pagare nulla.
        </p>
      </div>
      {query.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
      {query.isError && (
        <p className="error m-0" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {catalog && (
        <>
          <section
            aria-labelledby="catalog-profile"
            className="flex flex-col gap-1 rounded-lg border p-4"
          >
            <h2 id="catalog-profile" className="m-0 text-base font-semibold">
              Dal profilo aziendale
            </h2>
            {!catalog.profiled ? (
              <p className="m-0 text-sm">
                Il profilo non è ancora compilato, quindi non ci sono suggerimenti.{' '}
                <Link to={profileLink}>Compila il profilo</Link>
              </p>
            ) : catalog.activities.length === 0 ? (
              <p className="m-0 text-sm">
                Nel profilo non è dichiarata nessuna attività.{' '}
                <Link to={profileLink}>Apri il profilo</Link>
              </p>
            ) : (
              <p className="m-0 text-sm">
                Attività dichiarate: {catalog.activities.map((a) => a.label).join(', ')}.{' '}
                <Link to={profileLink}>Apri il profilo</Link>
              </p>
            )}
            <p className="m-0 text-xs text-muted-foreground">
              Le funzioni disponibili le accende l&apos;amministratore dell&apos;azienda, in
              Impostazioni; le altre si chiedono alla piattaforma. Catalogo: {catalog.edition}
            </p>
          </section>

          <div className="flex flex-col gap-1">
            <Label htmlFor="catalog-filter">Mostra</Label>
            <NativeSelect
              id="catalog-filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value as CatalogFilter)}
            >
              {FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </NativeSelect>
          </div>

          {shown.length === 0 ? (
            <p className="m-0 text-muted-foreground">Nessun modulo da mostrare.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {shown.map((m) => (
                <ModuleCard key={m.code} module={m} />
              ))}
            </ul>
          )}

          {catalog.extraFeatures.length > 0 && (
            <section aria-labelledby="catalog-extra" className="flex flex-col gap-1">
              <h2 id="catalog-extra" className="m-0 text-base font-semibold">
                Funzioni aggiuntive
              </h2>
              <p className="m-0 text-sm text-muted-foreground">
                Funzioni del settore che non corrispondono a un modulo del catalogo.
              </p>
              <FeatureList features={catalog.extraFeatures} />
            </section>
          )}
        </>
      )}
    </div>
  );
}

function ModuleCard({ module: m }: { module: CatalogModule }) {
  const titleId = `module-${m.code}`;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4" aria-labelledby={titleId}>
      <h3 id={titleId} className="m-0 text-base font-semibold">
        {m.code} · {m.title}
      </h3>
      <p className="m-0 flex flex-wrap gap-2">
        <Badge variant="outline">{TECHNICAL_LABELS[m.technical]}</Badge>
        <Badge variant={m.compliance === 'VALIDATED' ? 'secondary' : 'warning'}>
          {COMPLIANCE_LABELS[m.compliance]}
        </Badge>
        {m.suggested && <Badge variant="default">suggerito</Badge>}
        {m.on && <Badge variant="secondary">funzioni attive</Badge>}
      </p>
      <p className="m-0 text-sm">{m.description}</p>
      {m.suggested && <p className="m-0 text-sm">{suggestionReason(m)}</p>}
      {m.features.length > 0 ? (
        <FeatureList features={m.features} />
      ) : (
        <p className="m-0 text-sm text-muted-foreground">Nessuna funzione ancora realizzata.</p>
      )}
      <p className="m-0 text-xs text-muted-foreground">Limiti: {m.limits}</p>
    </li>
  );
}

function featureState(f: CatalogFeature): string {
  if (!f.inSector) return 'non ancora prevista per l’agricoltura';
  if (f.on) return f.ready ? 'attiva' : 'attiva, in preparazione';
  return f.ready ? 'non attiva' : 'in preparazione';
}

function FeatureList({ features }: { features: CatalogFeature[] }) {
  return (
    <ul className="m-0 pl-5 text-sm">
      {features.map((f) => (
        <li key={f.id}>
          {f.label}: {featureState(f)}
        </li>
      ))}
    </ul>
  );
}
