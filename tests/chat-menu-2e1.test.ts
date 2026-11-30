/**
 * Fase 2E-1 (spec §2.2): the chat menu and help of a person show only what is on for the
 * organization; «📣 Comunicazioni» for who belongs to a network, «🔁 Cambia azienda» for who works
 * for more than one.
 */
import { describe, expect, it, vi } from 'vitest';

import { OrganizationChoiceRequiredError } from '../src/core/identity/membership.service.js';
import { InMemoryConversationMemory } from '../src/interface/conversation/conversation.memory.js';
import {
  ConversationService,
  onboardingMessage,
  personalMenu,
  type ReplyOptions,
} from '../src/interface/conversation/conversation.service.js';

import type { Tenant } from '../src/core/tenant/tenant.store.js';

const NOTHING = {
  deadlines: false,
  documents: false,
  assistance: false,
  communications: false,
  severalOrganizations: false,
};
const labels = (options?: ReplyOptions) =>
  (Array.isArray(options?.menu) ? options.menu : []).map((b) => b.label);

describe('the menu and the help of a person (Fase 2E)', () => {
  it('lists only the entries that are on', () => {
    expect(personalMenu(NOTHING).map((b) => b.label)).toEqual([
      '📁 Le mie pratiche',
      '🏢 La mia azienda',
      '❓ Aiuto',
    ]);
    expect(
      personalMenu({
        ...NOTHING,
        deadlines: true,
        communications: true,
        severalOrganizations: true,
      }).map((b) => b.answer),
    ).toEqual([
      'lista pratiche',
      'scadenze',
      'comunicazioni',
      'la mia azienda',
      'azienda',
      'aiuto',
    ]);
  });

  it('explains only the commands that work', () => {
    const none = onboardingMessage('MEMBER', 'Azienda', NOTHING);
    expect(none).not.toContain('scadenze');
    expect(none).not.toContain('operatore');
    expect(none).not.toContain('comunicazioni');
    const all = onboardingMessage('OPERATOR', 'TerreFVG', {
      deadlines: true,
      documents: true,
      assistance: true,
      communications: true,
      severalOrganizations: true,
    });
    expect(all).toContain('scrivi "comunicazioni"');
    expect(all).toContain('scrivi "azienda"');
    expect(all).toContain('nuova scadenza durc');
  });
});

function conversation(opts: {
  disabledFeatures?: string[];
  communications?: boolean;
  several?: boolean;
}) {
  const tenant = {
    id: 't-1',
    name: 'Cooperativa',
    disabledFeatures: opts.disabledFeatures ?? [],
  } as unknown as Tenant;
  const options = [
    {
      tenantId: 't-1',
      tenantName: 'Cooperativa',
      role: 'MEMBER' as const,
      customPermissions: null,
    },
    { tenantId: 't-2', tenantName: 'Altra', role: 'ADMIN' as const, customPermissions: null },
  ];
  const memory = new InMemoryConversationMemory();
  const identity = {
    link: () => Promise.resolve(null),
    resolve: () =>
      opts.several
        ? Promise.reject(new OrganizationChoiceRequiredError('u-1', options))
        : Promise.resolve({
            tenant,
            userId: 'u-1',
            role: 'MEMBER' as const,
            customPermissions: null,
          }),
    tenantFor: () => Promise.resolve(tenant),
  };
  const communications = vi.fn().mockResolvedValue('📣 Comunicazioni da leggere');
  const service = new ConversationService(
    {
      practiceService: { executeCommand: vi.fn() },
      complianceService: {
        listDeadlines: vi.fn().mockResolvedValue([]),
        createDeadline: vi.fn(),
        closeDeadline: vi.fn(),
      },
      requestAssistance: vi.fn(),
      communications,
      hasCommunications: () => Promise.resolve(opts.communications ?? false),
      handleMessage: vi.fn().mockResolvedValue('risposta AI'),
      memory,
    },
    { name: 'telegram', identity },
  );
  const sent: Array<{ text: string; options?: ReplyOptions }> = [];
  const say = (text: string) =>
    service.handle({ senderId: '1', text }, (t, o) => {
      sent.push({ text: t, options: o });
      return Promise.resolve();
    });
  return { say, sent, communications, memory };
}

describe('the menu in the conversation (Fase 2E)', () => {
  it('drops what the platform turned off and adds the communications of a network', async () => {
    const c = conversation({ disabledFeatures: ['deadlines', 'assistance'], communications: true });
    await c.say('/start');
    expect(labels(c.sent.at(-1)?.options)).toEqual([
      '📁 Le mie pratiche',
      '📎 I miei documenti',
      '📣 Comunicazioni',
      '🏢 La mia azienda',
      '❓ Aiuto',
    ]);
    await c.say('📣 Comunicazioni');
    expect(c.communications).toHaveBeenCalledWith({ type: 'LIST' }, expect.anything());
    expect(c.sent.at(-1)?.text).toBe('📣 Comunicazioni da leggere');
  });

  it('offers «Cambia azienda» to who works for more than one organization', async () => {
    const c = conversation({ several: true });
    await c.memory.setActiveOrg('u-1', 't-1');
    await c.say('aiuto');
    expect(labels(c.sent.at(-1)?.options)).toContain('🔁 Cambia azienda');
    await c.say('🔁 Cambia azienda');
    expect(c.sent.at(-1)?.text).toContain('Altra');
  });
});
