import { buildActivityFixture } from './activity-fixtures';
import { HOME_FIXTURE } from './fixtures';

import type { ActivityPayload } from '../activity';
import type { MobileApi } from '../contract';
import type { HomePayload } from '../types';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createMockApi(options?: {
  delayMs?: number;
  home?: HomePayload;
  activity?: ActivityPayload;
  today?: Date;
}): MobileApi {
  const delayMs = options?.delayMs ?? 0;
  const home = options?.home ?? HOME_FIXTURE;
  const activity = options?.activity ?? buildActivityFixture(options?.today ?? new Date());

  return {
    async getHome() {
      if (delayMs > 0) await wait(delayMs);
      return {
        organization: { ...home.organization },
        reminders: home.reminders.map((item) => ({ ...item })),
      };
    },
    async getActivity() {
      if (delayMs > 0) await wait(delayMs);
      return structuredClone(activity);
    },
  };
}
