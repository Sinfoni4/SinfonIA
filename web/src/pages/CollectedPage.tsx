import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';

import { describeError, type Me } from '../api/client';
import {
  ARRIVAL_CHANNELS,
  ARRIVAL_DAYS,
  arrivalsQuery,
  collectedPath,
  followsCompanies,
  pendingPath,
  seesCollected,
  type Arrival,
  type ArrivalFilters,
  type ArrivalsPage,
  type CollectedPending,
} from '../api/collected';
import { isoToItalian } from '../api/compliance';
import { formatDateTime } from '../api/organization';
import { useSession } from '../session/session';

import { FollowedCompanies } from './FollowedCompanies';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';

/**
 * M10e-1 (docs/mobile/PIANO_M10E.md): what the people of the organization entered, in one place.
 * It collects and leads to the right page: correcting, approving and exporting stay in the
 * modules. Who wrote an entry is next to it; there are no totals per person (choice 3a).
 */
export function CollectedPage({ me }: { me: Me }) {
  const own = seesCollected(me);
  const follows = followsCompanies(me);
  if (!own && !follows) {
    return (
      <>
        <h1>Dati raccolti</h1>
        <p className="muted">
          Questa pagina è per amministratori e operatori. Le tue voci sono nelle pagine dei moduli.
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Dati raccolti</h1>
      {own && (
        <p className="muted">
          Che cosa aspetta di essere completato e che cosa è arrivato, dai moduli che puoi leggere
          per intero. Si corregge e si approva nella pagina del modulo.
        </p>
      )}
      {own && <Pending me={me} />}
      {follows && <FollowedCompanies me={me} />}
      {own && <Arrivals me={me} />}
    </>
  );
}

function Pending({ me }: { me: Me }) {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['collected', me.current.orgId, 'pending'],
    queryFn: () => api<CollectedPending>('/dashboard/pending'),
    staleTime: 0,
  });
  const data = query.data;
  return (
    <section aria-labelledby="pending-title">
      <h2 id="pending-title">Da completare{data ? ` (${data.total})` : ''}</h2>
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {data && data.modules.length === 0 && (
        <p className="muted">Nulla da completare, dove esiste una regola che lo dica.</p>
      )}
      {data && data.modules.length > 0 && (
        <ul
          className="m-0 mb-4 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3"
          aria-label="Da completare per modulo"
        >
          {data.modules.map((m) => (
            <li key={m.id} className="card m-0">
              <h3 className="mt-0">{m.label}</h3>
              {m.failed && (
                <p className="error m-0" role="alert">
                  Questo modulo non si è potuto leggere. Riprova tra poco.
                </p>
              )}
              {m.items.length > 0 && (
                <ul className="m-0 list-none p-0" aria-label={m.label}>
                  {m.items.map((i) => (
                    <li key={i.key} className="py-1">
                      <Link
                        to={pendingPath(m.id, i.key)}
                        className="flex min-h-11 items-center justify-between gap-3"
                      >
                        <span>{i.label}</span>
                        <strong className="tabular-nums">{i.count}</strong>
                      </Link>
                      {i.detail && (
                        <span className="block text-sm text-muted-foreground">{i.detail}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && data.phoneOnly.length > 0 && (
        <p className="muted">
          Accesi solo per il telefono, quindi non compresi qui: {data.phoneOnly.join(', ')}.
        </p>
      )}
    </section>
  );
}

/** The filters live in the address: coming back from a module finds them again. */
function useFilters(): [ArrivalFilters, (change: Partial<ArrivalFilters>) => void] {
  const [params, setParams] = useSearchParams();
  const days = params.get('periodo') ?? '';
  const filters = {
    days: (ARRIVAL_DAYS as readonly string[]).includes(days) ? days : '30',
    module: params.get('modulo') ?? '',
    person: params.get('persona') ?? '',
  };
  const set = (change: Partial<ArrivalFilters>) => {
    const next = { ...filters, ...change };
    setParams(
      {
        ...(next.days !== '30' ? { periodo: next.days } : {}),
        ...(next.module ? { modulo: next.module } : {}),
        ...(next.person ? { persona: next.person } : {}),
      },
      { replace: true },
    );
  };
  return [filters, set];
}

function Arrivals({ me }: { me: Me }) {
  const { api } = useSession();
  const [filters, set] = useFilters();
  const query = useInfiniteQuery({
    queryKey: ['collected', me.current.orgId, 'arrivals', filters],
    queryFn: ({ pageParam }) => api<ArrivalsPage>(arrivalsQuery(filters, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    placeholderData: (previous) => previous,
    staleTime: 0,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0];
  const items = pages.flatMap((p) => p.items);
  const failed = [...new Set(pages.flatMap((p) => p.failed))];
  return (
    <section aria-labelledby="arrivals-title">
      <h2 id="arrivals-title">Arrivati</h2>
      <div className="filters">
        <Label>
          Periodo
          <NativeSelect value={filters.days} onChange={(e) => set({ days: e.target.value })}>
            {ARRIVAL_DAYS.map((d) => (
              <option key={d} value={d}>
                Ultimi {d} giorni
              </option>
            ))}
          </NativeSelect>
        </Label>
        <Label>
          Modulo
          <NativeSelect value={filters.module} onChange={(e) => set({ module: e.target.value })}>
            <option value="">Tutti</option>
            {first?.modules.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </NativeSelect>
        </Label>
        <Label>
          Chi l’ha inserito
          <NativeSelect value={filters.person} onChange={(e) => set({ person: e.target.value })}>
            <option value="">Tutti</option>
            {first?.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </Label>
      </div>
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {failed.length > 0 && (
        <p className="error" role="alert">
          Mancano le voci di: {failed.join(', ')}. Non si sono potute leggere, riprova tra poco.
        </p>
      )}
      {first && items.length === 0 && failed.length === 0 && (
        <p className="muted">Nessun dato arrivato con questi filtri.</p>
      )}
      {items.length > 0 && (
        <ul
          className="card m-0 list-none divide-y divide-border px-4 py-0"
          aria-label="Dati arrivati"
          aria-busy={query.isPlaceholderData}
        >
          {items.map((a) => (
            <ArrivalRow key={a.id} arrival={a} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <p>
          <Button
            type="button"
            variant="outline"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          >
            {query.isFetchingNextPage ? 'Caricamento…' : 'Mostra altri'}
          </Button>
        </p>
      )}
    </section>
  );
}

function ArrivalRow({ arrival: a }: { arrival: Arrival }) {
  const to = a.documentId ? `/archivio/${a.documentId}` : collectedPath(a.module);
  const channel = a.channel ? (ARRIVAL_CHANNELS[a.channel] ?? null) : null;
  return (
    <li className="flex flex-col gap-1 py-3">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link to={to} className={`break-words ${a.voided ? 'line-through' : ''}`}>
          {a.title}
        </Link>
        {a.state && (
          <Badge variant={a.state.tone === 'todo' ? 'warning' : 'secondary'}>{a.state.label}</Badge>
        )}
      </span>
      <span className="text-sm break-words text-muted-foreground">
        {a.moduleLabel} · {a.by}
        {channel && `, ${channel}`} · {formatDateTime(a.at)}
        {a.day && ` · riferito al ${isoToItalian(a.day)}`}
      </span>
    </li>
  );
}

/** The line of the home: only when something waits; silent when the numbers cannot be read. */
export function PendingLine({ me }: { me: Me }) {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['collected', me.current.orgId, 'pending'],
    queryFn: () => api<CollectedPending>('/dashboard/pending'),
    enabled: seesCollected(me),
    retry: false,
  });
  const total = query.data?.total ?? 0;
  if (total === 0) return null;
  return (
    <p className="notice m-0">
      <Link to="/dati-raccolti">
        {total === 1 ? 'Una cosa da completare' : `${total} cose da completare`} nei dati raccolti
      </Link>
    </p>
  );
}
