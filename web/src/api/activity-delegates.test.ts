/**
 * Fase DEL-ATT: who did it, in the activity, when the person acted through a delegation.
 */
import { describe, expect, it } from 'vitest';

import { actorLabel, describeEvent, personLabel, type AuditEvent } from './organization';

const event = (actor: AuditEvent['actor'], target: AuditEvent['target'] = null): AuditEvent => ({
  id: 'e-1',
  at: '2026-12-18T10:00:00Z',
  type: 'MEMBER_ROLE_CHANGED',
  actor,
  target,
  practice: null,
  period: null,
  details: { role: 'OPERATOR' },
});

describe('delegates in the activity (DEL-ATT)', () => {
  it('names a member by email, a delegate with the organization of the delegation', () => {
    expect(personLabel({ userId: 'u-1', email: 'anna@prova.test' })).toBe('anna@prova.test');
    expect(
      personLabel({
        userId: 'u-2',
        email: 'caa.demo@sinfonia.test',
        delegate: { organization: 'CAA Demo (dato dimostrativo)' },
      }),
    ).toBe('caa.demo@sinfonia.test (CAA Demo (dato dimostrativo), per delega)');
    expect(
      personLabel({ userId: 'u-3', email: 'studio@prova.test', delegate: { organization: null } }),
    ).toBe('studio@prova.test (per delega)');
  });

  it('uses it in the column «Chi» and in the sentence', () => {
    const delegate = {
      userId: 'u-2',
      email: 'caa.demo@sinfonia.test',
      delegate: { organization: 'CAA Demo' },
    };
    expect(actorLabel(event(delegate))).toBe('caa.demo@sinfonia.test (CAA Demo, per delega)');
    expect(actorLabel(event(null))).toBe('SinfonIA (automatico)');
    expect(describeEvent(event(null, delegate))).toContain(
      'caa.demo@sinfonia.test (CAA Demo, per delega)',
    );
    expect(
      describeEvent(
        event(null, { userId: 'u-4', email: null, delegate: { organization: 'CAA Demo' } }),
      ),
    ).toContain('un account della chat (CAA Demo, per delega)');
  });
});
