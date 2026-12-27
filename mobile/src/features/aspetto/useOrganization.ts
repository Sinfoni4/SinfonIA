import { useQuery } from '@tanstack/react-query';

import { useMe, useSession } from '@/session/session';

type OrganizationLogo = { contentType: string; data: string };
type Appearance = { background: string | null };

/** Aspetto e logo cambiano di rado: si rileggono riaprendo l'app o tornandoci dopo un po'. */
const KEEP = 10 * 60_000;

/** Nome e logo dell'organizzazione in cui si lavora. Senza logo, o se non si legge, resta il nome. */
export function useOrganization(): { name: string; logo?: string } {
  const me = useMe();
  const { api } = useSession();
  const { orgId } = me.current;
  const { data } = useQuery({
    queryKey: [orgId, 'logo'],
    queryFn: () => api<OrganizationLogo | null>('/organization/logo'),
    staleTime: KEEP,
    retry: false,
  });
  return {
    name: me.organizations.find((o) => o.orgId === orgId)?.name ?? 'SinfonIA',
    // Un'immagine da un indirizzo «data:» si disegna soltanto: un SVG non esegue nulla.
    logo: data ? `data:${data.contentType};base64,${data.data}` : undefined,
  };
}

/** Il fondo scelto dall'amministratore; undefined finché non si sa. */
export function useBackground(): string | null | undefined {
  const me = useMe();
  const { api } = useSession();
  const { orgId } = me.current;
  const { data } = useQuery({
    queryKey: [orgId, 'appearance'],
    queryFn: () => api<Appearance>('/organization/appearance'),
    staleTime: KEEP,
  });
  return data?.background;
}
