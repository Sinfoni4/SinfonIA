import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router';

import { dashboardLink, moduleHere } from './modules';

import type { ReactNode } from 'react';

import { sectorRecordsQuery, type SectorRegisterPage } from '@/api/sector';
import { LoadProblem } from '@/design-system/LoadProblem';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

import '@/features/documenti/documenti.css';
import '@/features/accesso/accesso.css';
import './moduli.css';

/** Tutto ciò che riguarda un registro sta sotto questa chiave: salvando si rilegge insieme. */
export const registerKey = (orgId: string, feature: string) => [orgId, 'module', feature];

/**
 * La cornice delle pagine di un modulo. `children` riceve il registro: tipi di voce, campi, scelte
 * e permessi, come li dichiara il server. Un modulo spento porta alla Home.
 */
export function ModuleScreen({
  title,
  backTo,
  children,
}: {
  title: (label: string) => string;
  /** Dove torna «Indietro» se la pagina è stata aperta dall'indirizzo. */
  backTo: (feature: string) => string;
  children: (register: SectorRegisterPage, feature: string) => ReactNode;
}) {
  const { feature = '' } = useParams();
  const me = useMe();
  const { api } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { orgId, role } = me.current;
  const module = moduleHere(me, feature);
  const register = useQuery({
    queryKey: [...registerKey(orgId, feature), 'rules'],
    queryFn: () => api<SectorRegisterPage>(sectorRecordsQuery('mobile', feature, { limit: 1 })),
    enabled: module !== undefined,
  });
  if (!module) return <Navigate to="/" replace />;

  const back = () => {
    const { idx } = (window.history.state ?? {}) as { idx?: number };
    const first = location.key === 'default' || idx === 0;
    void (first ? navigate(backTo(feature), { replace: true }) : navigate(-1));
  };
  return (
    <main className="documenti">
      <OrganizationHeader />
      <button type="button" className="pratica__back" onClick={back}>
        <ChevronLeft size={18} aria-hidden />
        Indietro
      </button>
      <h1 className="documenti__title pratica__title">{title(module.label)}</h1>
      {register.isPending && <p className="documenti__status">Caricamento…</p>}
      {register.isError && !register.data && (
        <LoadProblem error={register.error} onRetry={() => void register.refetch()} />
      )}
      {register.data && children(register.data, feature)}
      {role !== 'MEMBER' && module.dashboard !== false && (
        <a
          className="module__dashboard"
          href={dashboardLink(`/settore/${feature}`, orgId)}
          target="_blank"
          rel="noopener"
        >
          Completa nella dashboard
        </a>
      )}
    </main>
  );
}
