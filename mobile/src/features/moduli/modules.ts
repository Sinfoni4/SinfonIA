import type { Me, SectorModule } from '@/api/http';

import { allows } from '@/api/practices';

/** I moduli che si aprono ancora nella dashboard: arrivano con M10d-3. */
const DASHBOARD_ONLY = new Set(['land', 'pac_campaign', 'grants']);

/** I moduli con schermate proprie, non un registro: per il server valgono se accesi in dashboard. */
const OWN_SCREENS = new Set(['food_safety', 'waste_records', 'winery', 'excise_refund']);

/** Se il modulo si apre nella web app. */
export const opensHere = (m: SectorModule) =>
  m.ready !== false &&
  !DASHBOARD_ONLY.has(m.id) &&
  !(OWN_SCREENS.has(m.id) && m.dashboard === false);

/** Un modulo acceso, che la persona può leggere e che si apre qui; altrimenti niente. */
export function moduleHere(me: Me, id: string): SectorModule | undefined {
  return (me.current.sectorFeatures ?? []).find(
    (m) => m.id === id && opensHere(m) && allows(me, `${m.id}.read`),
  );
}

/** Una pagina della dashboard, aperta sulla stessa organizzazione. */
export const dashboardLink = (page: string, orgId: string) => `/app${page}#org=${orgId}`;
