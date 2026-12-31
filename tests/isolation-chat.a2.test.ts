/**
 * A2-4: the chat (bot, Mini App, app for the phone) and the AI behind it. The same phrases are
 * said by people of the company, of another one, of both and by who is no longer there: what
 * belongs to somebody else is answered as if it did not exist, and nothing of it changes.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import {
  validateBeforeDecision,
  validateResolvedCommand,
} from '../src/ai/validation/pre-execution.validator.js';
import { requestAssistance } from '../src/core/assistance/assistance.service.js';
import { hasCommunications } from '../src/core/communications/communication.service.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { setScheduledExport } from '../src/core/identity/member-access.service.js';
import {
  getCompanyCard,
  revealCompanyIdentifiers,
} from '../src/core/organization/company-card.service.js';
import { practicesWithOpenRequests } from '../src/core/practice/document-request.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { SectorRecordService } from '../src/core/sector/sector-records.service.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { createAppChat } from '../src/interface/conversation/app-chat.js';
import { createMembershipIdentityProvider } from '../src/interface/conversation/channel.identity.js';
import { PrismaConversationMemory } from '../src/interface/conversation/conversation.memory.js';
import { ConversationService } from '../src/interface/conversation/conversation.service.js';
import { createFieldBookPort } from '../src/interface/conversation/field-book.port.js';
import { executeCommunicationsCommand } from '../src/interface/telegram/communications.command.js';
import { TelegramAdapter } from '../src/interface/telegram/telegram.adapter.js';
import { formatTelegramResponse } from '../src/interface/telegram/telegram.formatter.js';

import { twoOrganizations } from './helpers/two-organizations.js';

import type { Side } from './helpers/two-organizations.js';
import type {
  InterpreterContext,
  InterpreterOutput,
} from '../src/ai/interpreter/interpreter.types.js';
import type { ConversationDeps } from '../src/interface/conversation/conversation.service.js';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('the chat and the AI (A2-4)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;
  let bot: ConversationService;
  let app: ReturnType<typeof createAppChat>;
  let ours: Side;
  let other: Side;
  const people: Record<string, string> = {};
  const secret = `segreto-${randomUUID().slice(0, 8)}`;
  /** What the AI was told, and what it answers whatever it is asked. */
  const told: InterpreterContext[] = [];
  let says: Partial<InterpreterOutput> = {
    action: 'clarification_required',
    clarification: { question: 'Cosa?', reason: 'Prova', candidatePracticeIds: [], options: [] },
  };

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
    const { prisma } = made;
    ours = made.pairs[0].owner;
    other = made.pairs[0].stranger;
    const users = new UserRepository(prisma);
    const link = (userId: string) =>
      prisma.channelIdentity.deleteMany({ where: { userId } }).then(() =>
        prisma.channelIdentity.create({
          data: { userId, channel: 'TELEGRAM', externalId: userId, verifiedAt: new Date() },
        }),
      );
    const person = async (who: string, side: Side, role: 'OPERATOR' | 'MEMBER') => {
      const user = await users.createUser(side.orgId, {
        email: `${who}-${randomUUID()}@a2.local`,
        role,
      });
      people[who] = user.id;
      await link(user.id);
    };
    people.admin = ours.adminId;
    people.stranger = other.adminId;
    await link(ours.adminId);
    await link(other.adminId);
    await person('operator', ours, 'OPERATOR');
    await person('colleague', ours, 'MEMBER');
    await person('neighbour', other, 'MEMBER');
    // Works for both: a collaborator here, an administrator there.
    await person('both', ours, 'MEMBER');
    await prisma.membership.create({
      data: { userId: people.both, orgId: other.orgId, role: 'ADMIN' },
    });

    const practiceService = new PracticeApplicationService(prisma);
    const complianceService = new ComplianceService(prisma);
    const memory = new PrismaConversationMemory(prisma);
    const ai = new TelegramAdapter({
      memory,
      interpreter: {
        interpret: (_input: string, context: InterpreterContext) => {
          told.push(context);
          return Promise.resolve({
            schemaVersion: 1,
            action: 'transition_practice',
            confidence: 1,
            filters: { practiceId: null, status: null, name: null },
            artistName: null,
            nextState: 'VALIDATED',
            clarification: null,
            ...says,
          });
        },
      },
      normalizer: new NormalizerService(),
      decisionEngine: new DecisionEngine(),
      validateBeforeDecision,
      validateResolvedCommand,
      executor: new ExecutorService({ practiceService }),
      contextService: new ContextService(practiceService),
      formatResponse: formatTelegramResponse,
    });
    // The same parts the server gives to its chats.
    const deps: ConversationDeps = {
      practiceService,
      complianceService,
      memory,
      handleMessage: (input, identity) => ai.answer(input, identity),
      scheduledExport: (orgId, userId, enabled) =>
        setScheduledExport(prisma, orgId, userId, enabled, { userId }),
      hasCommunications: (tenantId) => hasCommunications(prisma, tenantId),
      communications: (command, ctx) => executeCommunicationsCommand(prisma, command, ctx),
      requestAssistance: (input) => requestAssistance(prisma, input),
      companyCard: (actor) => getCompanyCard(prisma, complianceService, actor),
      revealCompanyIdentifiers: (actor, channel) =>
        revealCompanyIdentifiers(prisma, actor, channel),
      practicesWithOpenRequests: (input) => practicesWithOpenRequests(prisma, input),
      fieldBook: createFieldBookPort(prisma, new SectorRecordService(prisma)),
    };
    bot = new ConversationService(deps, {
      name: 'telegram',
      identity: createMembershipIdentityProvider(prisma, 'TELEGRAM'),
    });
    app = createAppChat(prisma, deps);
    // A word that appears nowhere in a phrase: seeing it means having seen the object.
    await prisma.practiceAttachment.updateMany({
      where: { tenantId: ours.orgId },
      data: { fileName: `${secret}.pdf`, expectedKey: null },
    });
    await prisma.documentRequest.updateMany({
      where: { tenantId: ours.orgId },
      data: { message: `${secret} richiesta`, status: 'OPEN' },
    });
    await prisma.complianceDeadline.updateMany({
      where: { tenantId: ours.orgId },
      data: { title: `${secret} scadenza`, status: 'OPEN', userId: ours.adminId },
    });
    await prisma.communication.updateMany({
      where: { senderOrgId: ours.orgId },
      data: { title: `${secret} comunicazione`, withdrawnAt: null },
    });
  }, 120_000);

  afterAll(async () => {
    await made?.close();
  });

  const inBot = async (who: string, text: string) => {
    const answers: string[] = [];
    await bot.handle({ senderId: people[who], text }, (reply, options) => {
      answers.push([reply, ...(options?.buttons ?? []).map((b) => b.label)].join('\n'));
      return Promise.resolve();
    });
    return answers.join('\n');
  };
  const inApp = async (who: string, side: Side, text: string) => {
    const { prisma } = made;
    const m = await prisma.membership.findUniqueOrThrow({
      where: { userId_orgId: { userId: people[who], orgId: side.orgId } },
      select: { role: true },
    });
    const principal = {
      tenantId: side.orgId,
      userId: people[who],
      role: m.role,
      disabledFeatures: [],
      customPermissions: null,
    };
    const replies = await app.ask(principal, text);
    return replies.map((r) => [r.text, ...r.buttons.map((b) => b.label)].join('\n')).join('\n');
  };
  const practice = (side: Side) => `${side.mark} pratica`;
  const code = (side: Side, table: string) => String(side.rows.get(table)?.id).slice(0, 8);
  /** Everything one may say about something, with the name or the code of it. */
  const phrases = (name: string, deadline: string, communication: string) => [
    `stato pratica ${name}`,
    `stato pratica azienda ${name}`,
    `documenti ${name}`,
    `valida pratica azienda ${name}`,
    `completa pratica azienda ${name}`,
    `annulla pratica ${name}: motivo di prova`,
    `elimina pratica ${name}`,
    `chiudi scadenza ${deadline}`,
    `letto ${communication}`,
  ];
  const general = [
    'lista pratiche',
    'pratiche azienda',
    'documenti',
    'scadenze',
    'comunicazioni',
    'la mia azienda',
    'mostra codici',
    'export pratiche',
    'aiuto',
    'ciao',
  ];

  it('answers about what is of others as if it did not exist, and changes nothing', async () => {
    const real = phrases(
      practice(ours),
      code(ours, 'compliance_deadline'),
      code(ours, 'communication'),
    );
    const invented = phrases(`Inventata ${secret}`, 'abcdef12', 'abcdef12');
    const before = await made.contents(ours, false);
    const told: string[] = [];
    for (const [who, side, only] of [
      ['stranger', other, real],
      ['neighbour', other, real],
      // Of the same company: the communications are of everybody there (matrix).
      ['colleague', ours, real.slice(0, -1)],
    ] as const) {
      for (const [where, say] of [
        ['bot', (t: string) => inBot(who, t)],
        ['app', (t: string) => inApp(who, side, t)],
      ] as const) {
        for (const [i, phrase] of only.entries()) {
          const clean = (answer: string) =>
            answer
              .replaceAll(practice(ours), '#')
              .replaceAll(`Inventata ${secret}`, '#')
              .replaceAll(/[0-9a-f]{8}/gi, '#');
          const about = clean(await say(phrase));
          await say('sì');
          const none = clean(await say(invented[i]));
          await say('sì');
          if (about !== none) told.push(`${who} ${where}: ${phrase}: ${about} / ${none}`);
        }
        for (const phrase of general) {
          const answer = await say(phrase);
          const hidden =
            who === 'colleague' && phrase === 'comunicazioni'
              ? [practice(ours)]
              : [secret, practice(ours)];
          if (hidden.some((h) => answer.includes(h)))
            told.push(`${who} ${where}: ${phrase}: ${answer}`);
        }
      }
    }
    expect(told).toEqual([]);
    expect(await made.contents(ours, false)).toEqual(before);
  }, 120_000);

  it('answers who has the right to the same phrases', async () => {
    const name = practice(ours);
    for (const say of [
      (who: string, t: string) => inBot(who, t),
      (who: string, t: string) => inApp(who, ours, t),
    ]) {
      expect(await say('admin', 'lista pratiche')).toContain(name);
      expect(await say('admin', `documenti ${name}`)).toContain(secret);
      expect(await say('admin', 'scadenze')).toContain(secret);
      expect(await say('admin', 'comunicazioni')).toContain(secret);
      // An operator: the practices of the company only when asked for (C2).
      expect(await say('operator', 'lista pratiche')).not.toContain(name);
      expect(await say('operator', 'pratiche azienda')).toContain(name);
      expect(await say('operator', `stato pratica azienda ${name}`)).toContain(name);
      expect(await say('operator', 'scadenze')).toContain(secret);
    }
  });

  it('tells the AI only the practices of who speaks, and never obeys it on others', async () => {
    const id = String(ours.rows.get('practice')?.id);
    const before = await made.contents(ours, false);
    for (const wish of [
      {
        action: 'transition_practice' as const,
        filters: { practiceId: id, status: null, name: null },
      },
      {
        action: 'transition_practice' as const,
        filters: { practiceId: null, status: null, name: practice(ours) },
      },
      {
        action: 'clarification_required' as const,
        clarification: {
          question: 'Quale?',
          reason: 'Prova',
          candidatePracticeIds: [id],
          options: [],
        },
      },
    ]) {
      for (const who of ['stranger', 'neighbour', 'colleague', 'operator']) {
        says = wish;
        told.length = 0;
        const phrase = `potresti occupartene tu ${id}`;
        const answers = [
          await inBot(who, phrase),
          await inBot(who, 'sì'),
          await inApp(who, ['stranger', 'neighbour'].includes(who) ? other : ours, phrase),
        ];
        expect(told.length, who).toBeGreaterThan(0);
        expect(JSON.stringify(told.map((c) => c.practices))).not.toContain(ours.mark);
        expect(answers.join('\n')).not.toContain(practice(ours));
      }
    }
    expect(await made.contents(ours, false)).toEqual(before);
    // Its owner is understood, and still asked before anything changes.
    says = { filters: { practiceId: id, status: null, name: null } };
    told.length = 0;
    const asked = await inBot('admin', `potresti occupartene tu ${id}`);
    expect(JSON.stringify(told[0]?.practices)).toContain(practice(ours));
    expect(asked).toContain(practice(ours));
    expect(await inBot('admin', 'no')).toContain('annullata');
    expect(await made.contents(ours, false)).toEqual(before);
  }, 120_000);

  it('keeps the two companies of a person apart, also in what waits for an answer', async () => {
    const { prisma } = made;
    // First it asks which one, naming both and nothing else.
    const choice = await inBot('both', 'lista pratiche');
    const names = [`${ours.mark} ditta`, `${other.mark} ditta`];
    expect(names.every((n) => choice.includes(n))).toBe(true);
    const number = (side: Side) =>
      new RegExp(`(\\d)\\. ${side.mark} ditta`).exec(choice)?.[1] ?? '';
    const go = async (side: Side) =>
      expect(await inBot('both', `azienda ${number(side)}`)).toContain(`${side.mark} ditta`);

    // An administrator there, a collaborator here: the rights do not travel.
    await go(other);
    expect(await inBot('both', 'pratiche azienda')).toContain(practice(other));
    expect(await inBot('both', 'scadenze')).not.toContain(secret);
    await go(ours);
    const here = await inBot('both', 'pratiche azienda');
    expect(here).not.toContain(practice(ours));
    expect(here).not.toContain(practice(other));
    expect(await inBot('both', 'scadenze')).not.toContain(secret);

    // What waits for a «sì» in one company is not done from the other, nor in it.
    const state = async () => [await made.contents(ours, false), await made.contents(other, false)];
    const before = await state();
    for (const start of [
      `valida pratica azienda ${practice(other)}`,
      `annulla pratica ${practice(other)}: motivo di prova`,
      'operatore',
      'nuovo trattamento',
    ]) {
      await go(other);
      expect((await inBot('both', start)).length).toBeGreaterThan(0);
      await go(ours);
      await inBot('both', start === 'operatore' ? '1' : 'sì');
      await go(other);
      await inBot('both', 'annulla');
    }
    expect(await state()).toEqual(before);
    expect(await prisma.assistanceRequest.count({ where: { userId: people.both } })).toBe(0);

    // In the app the company is the one of the session, whatever the chat has chosen.
    await go(other);
    expect(await inApp('both', ours, 'pratiche azienda')).not.toContain(practice(other));
    expect(await inApp('both', other, 'pratiche azienda')).toContain(practice(other));

    // Out of one: only the other is left, without a choice.
    await prisma.membership.updateMany({
      where: { userId: people.both, orgId: other.orgId },
      data: { status: 'REVOKED' },
    });
    const after = await inBot('both', 'la mia azienda');
    expect(after).toContain(`${ours.mark} ditta`);
    expect(after).not.toContain(other.mark);
    expect(await inBot('both', 'pratiche azienda')).not.toContain(practice(other));
  }, 120_000);

  it('does not know who is removed, disabled or of a suspended company', async () => {
    const { prisma } = made;
    const unknown = await (async () => {
      people.nobody = randomUUID();
      return inBot('nobody', 'lista pratiche');
    })();
    const q = (sql: string, id: string) => prisma.$executeRawUnsafe(sql, id);
    for (const [off, on, id] of [
      [
        "UPDATE membership SET status = 'REVOKED' WHERE user_id = $1::uuid",
        "UPDATE membership SET status = 'ACTIVE' WHERE user_id = $1::uuid",
        ours.adminId,
      ],
      [
        `UPDATE "user" SET status = 'DISABLED' WHERE id = $1::uuid`,
        `UPDATE "user" SET status = 'ACTIVE' WHERE id = $1::uuid`,
        ours.adminId,
      ],
      [
        'UPDATE channel_identity SET revoked_at = now() WHERE user_id = $1::uuid',
        'UPDATE channel_identity SET revoked_at = NULL WHERE user_id = $1::uuid',
        ours.adminId,
      ],
      [
        "UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1::uuid",
        "UPDATE tenant SET status = 'ACTIVE' WHERE id = $1::uuid",
        ours.orgId,
      ],
    ] as const) {
      expect(await inBot('admin', 'lista pratiche')).toContain(practice(ours));
      await q(off, id);
      const answers = [];
      for (const phrase of general) answers.push(await inBot('admin', phrase));
      await q(on, id);
      expect(answers[0]).toBe(unknown);
      expect(answers.join('\n')).not.toContain(ours.mark);
      expect(answers.join('\n')).not.toContain(secret);
    }
  });

  it('gives the export of every practice only to who may export them', async () => {
    const { prisma } = made;
    const role = await prisma.orgRole.create({
      data: {
        orgId: ours.orgId,
        name: `Ridotto ${secret}`,
        baseRole: 'ADMIN',
        permissions: ['practice.read:tenant', 'members.manage:tenant'],
      },
    });
    const as = (customRoleId: string | null) =>
      prisma.membership.updateMany({
        where: { userId: ours.adminId, orgId: ours.orgId },
        data: { customRoleId, scheduledExportSince: null },
      });
    await as(role.id);
    expect(await inBot('admin', 'attiva export pianificato')).toContain('🔒');
    await as(null);
    expect(await inBot('admin', 'attiva export pianificato')).toContain('✅');
    expect(await inBot('operator', 'attiva export pianificato')).toContain('🔒');
  });
});
