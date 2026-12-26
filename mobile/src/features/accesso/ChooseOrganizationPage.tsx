import { AccessFrame } from './LoginPage';
import { OrganizationList } from './OrganizationList';

import type { Organization } from '@/api/http';

/** Dopo l'accesso, per chi lavora in più organizzazioni. */
export function ChooseOrganizationPage({ organizations }: { organizations: Organization[] }) {
  return (
    <AccessFrame title="Dove vuoi lavorare?">
      <OrganizationList organizations={organizations} />
    </AccessFrame>
  );
}
