import type { Me, SectorModule } from '@/api/http';

import { allows } from '@/api/practices';

/** I moduli con una pagina propria, non un registro: arrivano con M10d-2 e M10d-3. */
const OWN_PAGE = new Set([
  'land',
  'pac_campaign',
  'grants',
  'waste_records',
  'food_safety',
  'winery',
  'excise_refund',
]);

/** Se il modulo si apre nella web app. */
export const opensHere = (m: SectorModule) => m.ready !== false && !OWN_PAGE.has(m.id);

/** Un modulo acceso, che la persona può leggere e che si apre qui; altrimenti niente. */
export function moduleHere(me: Me, id: string): SectorModule | undefined {
  return (me.current.sectorFeatures ?? []).find(
    (m) => m.id === id && opensHere(m) && allows(me, `${m.id}.read`),
  );
}

/** Una pagina della dashboard, aperta sulla stessa organizzazione. */
export const dashboardLink = (page: string, orgId: string) => `/app${page}#org=${orgId}`;
