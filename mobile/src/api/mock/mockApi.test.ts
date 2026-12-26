import { describe, expect, it } from 'vitest';

import { HOME_FIXTURE } from './fixtures';
import { createMockApi } from './mockApi';

describe('createMockApi', () => {
  it('restituisce un’organizzazione fittizia e quattro reminder', async () => {
    const api = createMockApi();
    const home = await api.getHome();

    expect(home.organization.name).toBe('Cooperativa Esempio');
    expect(home.organization.orgId).toBe('org-demo-001');
    expect(home.reminders).toHaveLength(4);
    expect(home.reminders.map((item) => item.label)).toEqual(
      HOME_FIXTURE.reminders.map((item) => item.label),
    );
  });

  it('restituisce il piano attività dimostrativo senza dati reali', async () => {
    const api = createMockApi({ today: new Date(2026, 11, 20) });
    const activity = await api.getActivity();
    const today = activity.days.find((day) => day.iso === activity.today);

    expect(activity.organization.name).toBe('Cooperativa Esempio');
    expect(today?.deadlineCount).toBe(4);
    expect(today?.practiceCount).toBe(2);
    expect(today?.todos).toHaveLength(4);
    expect(activity.sourceSummary.practices[0]?.name).toBe('Pratica di esempio 2027');
  });
});
