import { useOrganization } from './useOrganization';

import { ScreenHeader } from '@/design-system/ScreenHeader';

/** La testata delle schermate, con il logo e il nome dell'organizzazione in cui si lavora. */
export function OrganizationHeader() {
  const { name, logo } = useOrganization();
  return <ScreenHeader organizationName={name} logo={logo} />;
}
