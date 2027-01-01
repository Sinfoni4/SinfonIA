import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router';

import { dashboardLink, moduleHere } from './modules';

import type { SectorModule } from '@/api/http';
import type { ReactNode } from 'react';

import { allowsAll } from '@/api/practices';
import { sectorRecordsQuery, type SectorRegisterPage } from '@/api/sector';
import { LoadProblem } from '@/design-system/LoadProblem';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

import '@/features/documenti/documenti.css';
import '@/features/accesso/accesso.css';
import './moduli.css';

/** Tutto ciò che riguarda un registro sta sotto questa chiave: salvando si rilegge insieme. */
export const registerKey = (orgId: string, feature: string) => [orgId, 'module', feature];

/** «Indietro»: la pagina di prima, o `fallback` se questa è stata aperta dall'indirizzo. */
export function useBack(fallback: string) {
  const navigate = useNavigate();
  const location = useLocation();
  return () => {
    const { idx } = (window.history.state ?? {}) as { idx?: number };
    const first = location.key === 'default' || idx === 0;
    void (first ? navigate(fallback, { replace: true }) : navigate(-1));
  };
}

/** La cornice delle pagine di un modulo, col rimando alla dashboard per chi ci lavora. */
export function ModuleFrame({
  module,
  title,
  backTo,
  children,
}: {
  module: SectorModule;
  title: string;
  /** Dove torna «Indietro» se la pagina è stata aperta dall'indirizzo. */
  backTo: string;
  children: ReactNode;
}) {
  const me = useMe();
  const back = useBack(backTo);
  return (
    <main className="documenti">
      <OrganizationHeader />
      <button type="button" className="pratica__back" onClick={back}>
        <ChevronLeft size={18} aria-hidden />
        Indietro
      </button>
      <h1 className="documenti__title pratica__title">{title}</h1>
      {children}
      {allowsAll(me, `${module.id}.read`) && module.dashboard !== false && (
        <a
          className="module__dashboard"
          href={dashboardLink(`/settore/${module.id}`, me.current.orgId)}
          target="_blank"
          rel="noopener"
        >
          Completa nella dashboard
        </a>
      )}
    </main>
  );
}

/**
 * Una pagina di un registro. `children` riceve il registro: tipi di voce, campi, scelte e
 * permessi, come li dichiara il server. Un modulo spento porta alla Home.
 */
export function ModuleScreen({
  title,
  backTo,
  children,
}: {
  title: (label: string) => string;
  backTo: (feature: string) => string;
  children: (register: SectorRegisterPage, feature: string) => ReactNode;
}) {
  const { feature = '' } = useParams();
  const me = useMe();
  const { api } = useSession();
  const module = moduleHere(me, feature);
  const register = useQuery({
    queryKey: [...registerKey(me.current.orgId, feature), 'rules'],
    queryFn: () => api<SectorRegisterPage>(sectorRecordsQuery('mobile', feature, { limit: 1 })),
    enabled: module !== undefined,
  });
  if (!module) return <Navigate to="/" replace />;
  return (
    <ModuleFrame module={module} title={title(module.label)} backTo={backTo(feature)}>
      {register.isPending && <p className="documenti__status">Caricamento…</p>}
      {register.isError && !register.data && (
        <LoadProblem error={register.error} onRetry={() => void register.refetch()} />
      )}
      {register.data && children(register.data, feature)}
    </ModuleFrame>
  );
}
