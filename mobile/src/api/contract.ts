import type { ActivityPayload } from './activity';
import type { HomePayload } from './types';

/** Client sostituibile: in M2 solo l'adapter mock. */
export type MobileApi = {
  getHome: () => Promise<HomePayload>;
  getActivity: () => Promise<ActivityPayload>;
};
