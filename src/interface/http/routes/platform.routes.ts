import { z } from 'zod';

import { isPlatformOwner, MAX_TECHNICIANS } from '../../../core/authz/platform.js';
import { FEATURE_LABELS, FEATURES } from '../../../core/features/features.js';
import { MODULE_IDS } from '../../../core/modules/module.contract.js';
import { previewMemberImport } from '../../../core/network/member-import.js';
import {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  readOrganizationLogo,
} from '../../../core/organization/organization-logo.js';
import { aiUsage, systemHealth } from '../../../core/platform/platform-health.service.js';
import {
  appointTechnician,
  listPlatformStaff,
  platformOwnerEmail,
  revokeTechnician,
  technicianEmail,
} from '../../../core/platform/platform-staff.service.js';
import {
  createOrganization,
  getOrganization,
  inviteAdministrator,
  inviteToNetwork,
  listOrganizationLinks,
  listOrganizations,
  listPlatformAudit,
  setOrganizationIdentifiers,
  setOrganizationLogo,
  setFeatures,
  setOrganizationModules,
  setOrganizationSuspended,
} from '../../../core/platform/platform.service.js';
import { platformStorage, quotaStatus, setQuotas } from '../../../core/usage/usage-quotas.js';
import {
  platformUsage,
  reverseUsageEvent,
  usageExport,
  type UsageRates,
} from '../../../core/usage/usage.service.js';
import { USAGE_KINDS } from '../../../core/usage/usage.service.js';
import { AuditService } from '../../../data/services/audit.service.js';
import { SECTOR_CHANNELS, SECTOR_FEATURE_IDS, SECTOR_FEATURES } from '../../../modules/registry.js';
import { requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import {
  MEMBER_IMPORT_BODY_LIMIT,
  MemberImportBodySchema,
  memberTemplate,
  StatsQuerySchema,
} from './network.routes.js';
import { sendTableFile, TABLE_FILE_BODY_LIMIT } from './organization.routes.js';

import type { LoginService } from '../../../core/identity/login.service.js';
import type { ConfiguredServices } from '../../../core/platform/platform-health.service.js';
import type { HealthLocations } from '../../../core/platform/platform-storage.service.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type PlatformRoutesDeps = {
  prisma: PrismaClient;
  login: LoginService;
  /** A5: which external services this process is configured for. */
  services?: ConfiguredServices;
  /** Attachment folder and backup folder, for the system health (never shown). */
  locations?: HealthLocations;
  /** AGX-07: euro per unit of usage (USAGE_RATES), for the internal cost. */
  usageRates?: UsageRates;
  /** Where the logos of the organizations are kept (the attachment storage). */
  storage?: StorageService;
};

const NO_SERVICES: ConfiguredServices = {
  telegram: false,
  whatsapp: false,
  webhook: false,
  ai: null,
};

const UsageQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(1), z.literal(7), z.literal(30)]))
    .default(7),
});

const TYPES = [
  'COMPANY',
  'COOPERATIVE',
  'NETWORK',
  'CONSORTIUM',
  'TRADE_ASSOCIATION',
  'ASSOCIATION',
  'PROFESSIONAL_FIRM',
  'CAA',
  'OTHER',
] as const;
const STATUSES = ['ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'PENDING_DELETION'] as const;

/**
 * A3-2: what confirms a critical action, sent with the action itself: a new code of the
 * authenticator app, or a recovery code.
 */
const VerificationSchema = z.object({ code: z.string().trim().min(6).max(20) }).strict();

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(120).optional(),
  type: z.enum(TYPES).optional(),
  status: z.enum(STATUSES).optional(),
  module: z.enum(MODULE_IDS).optional(),
});

const CreateBodySchema = z
  .object({
    name: z.string().max(200),
    type: z.enum(TYPES),
    firstAdminEmail: z.string().trim().email().max(254),
    /** A02: the sector module; omitted, the organization gets the default one. */
    module: z.enum(MODULE_IDS).optional(),
    verification: VerificationSchema,
  })
  .strict();

const IdParamsSchema = z.object({ id: z.string().uuid() });
// Fase 2E-2: the monthly quotas of an organization; null removes one.
const QuotasBodySchema = z
  .object({
    quotas: z
      .array(
        z
          .object({
            kind: z.enum(USAGE_KINDS as [string, ...string[]]),
            monthlyLimit: z.number().int().nullable(),
          })
          .strict(),
      )
      .max(USAGE_KINDS.length),
    verification: VerificationSchema,
  })
  .strict();

const ReverseBodySchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

const SuspendBodySchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
    verification: VerificationSchema,
  })
  .strict();

/** A person named by email: a technician, an administrator of a company. */
const EmailActionBodySchema = z
  .object({ email: z.string().trim().email().max(254), verification: VerificationSchema })
  .strict();

/** An action with nothing to say but its confirmation. */
const ConfirmBodySchema = z.object({ verification: VerificationSchema }).strict();

/** A03: the module and the functions turned off (the full list: what is not in it is on). */
const ModulesBodySchema = z
  .object({
    module: z.enum(MODULE_IDS),
    disabledFeatures: z.array(z.enum(FEATURES)).max(FEATURES.length),
    /** Functions of the sector turned on; absent: those already on (of the module) stay. */
    enabledFeatures: z.array(z.enum(SECTOR_FEATURE_IDS)).max(SECTOR_FEATURE_IDS.length).optional(),
    /** The same for the Telegram Mini App, chosen apart. */
    miniAppFeatures: z.array(z.enum(SECTOR_FEATURE_IDS)).max(SECTOR_FEATURE_IDS.length).optional(),
    verification: VerificationSchema,
  })
  .strict();

/**
 * The console's table of functions: the changes chosen there, saved together with one code. Each
 * turns a function on or off, or says whether the organization's administrator may do it too.
 */
const FeatureChangeSchema = z.object({
  orgId: z.string().uuid(),
  feature: z.enum([...FEATURES, ...SECTOR_FEATURE_IDS] as [string, ...string[]]),
});
const FeaturesBodySchema = z
  .object({
    changes: z
      .array(
        z.union([
          FeatureChangeSchema.extend({
            enabled: z.boolean(),
            /** Functions of a sector only: where (default the dashboard). */
            channel: z.enum(SECTOR_CHANNELS).optional(),
          }).strict(),
          FeatureChangeSchema.extend({ allowed: z.boolean() }).strict(),
        ]),
      )
      .min(1)
      .max(50),
    verification: VerificationSchema,
  })
  .strict();

/** AGX-02: identifiers of a company; null removes one, a missing field leaves it as it is. */
const IdentifiersBodySchema = z
  .object({
    taxCode: z.string().max(40).nullable().optional(),
    vatNumber: z.string().max(40).nullable().optional(),
    externalRefs: z.record(z.string().max(32), z.string().max(200)).nullable().optional(),
    verification: VerificationSchema,
  })
  .strict();

/** The logo of an organization: its type and the file in base64 (checked again in Core). */
export const LogoBodySchema = z
  .object({
    contentType: z.enum(LOGO_TYPES),
    data: z
      .string()
      .max(Math.ceil(LOGO_MAX_BYTES / 3) * 4 + 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();

/** Voce 17: the company to invite, by its id (the console picks it from the list). */
const InviteBodySchema = z.object({ orgId: z.string().uuid() }).strict();

const AuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  orgId: z.string().uuid().optional(),
});

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * The platform console (docs/PROGETTO_FRONTEND_V2.md §5-§6, FE7: A1-A3, A6; B13-B15, B18).
 * Reached only with a platform token (see the auth hook); what changes who may enter, what an
 * organization may use or its identity needs a new code of the authenticator app (A3-2).
 */
export const platformRoutes: FastifyPluginCallback<PlatformRoutesDeps> = (app, deps, done) => {
  const config = { permission: 'platform:shared' as const };
  /** A3-1: costs, reversals and technicians, for the owner alone; checked by the auth hook. */
  const ownerOnly = { permission: 'platform:owner' as const };

  // The administrator and their own organizations, to go back to them from the console.
  app.get('/platform/me', { config }, async (req, reply) => {
    try {
      const { userId, email, staff } = requirePlatform(req);
      const { organizations } = await deps.login.profile(userId);
      return reply.send(ok({ userId, email, staff, organizations }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A3-1: who works in the console, seen and changed by the owner alone.
  app.get('/platform/staff', { config: ownerOnly }, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(
        ok({ people: await listPlatformStaff(deps.prisma), maxTechnicians: MAX_TECHNICIANS }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/staff', { config: ownerOnly }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const body = EmailActionBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const named = await appointTechnician(deps.prisma, body.email, { userId });
      const noticeSent = await deps.login.sendPlatformNotice(
        named.email,
        'Sei un Tecnico di SinfonIA',
        'Il Titolare di SinfonIA ti ha nominato Tecnico della piattaforma.\n' +
          'Per entrare nella console usa questo indirizzo email e il codice che riceverai; la prima ' +
          'volta attivi anche un’app di autenticazione sul telefono.',
      );
      return reply.status(201).send(ok({ ...named, noticeSent }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/staff/:id/revoke', { config: ownerOnly }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const body = ConfirmBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      return reply.send(ok(await revokeTechnician(deps.prisma, id, { userId })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A3-2: a technician without phone and recovery codes sets the app up again at the next login.
  app.post('/platform/staff/:id/factor-reset', { config: ownerOnly }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      const body = ConfirmBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const { email } = await technicianEmail(deps.prisma, id);
      await deps.login.factor.reset(id, person.userId);
      const noticeSent = await deps.login.sendPlatformNotice(
        email,
        'App di autenticazione da attivare di nuovo per la console di SinfonIA',
        'Il Titolare ha azzerato la tua app di autenticazione: al prossimo ingresso nella console ' +
          'la attivi di nuovo, con nuovi codici di recupero.',
      );
      return reply.send(ok({ email, noticeSent }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A3-2: one's own authenticator app: since when, and how many recovery codes are left.
  app.get('/platform/factor', { config }, async (req, reply) => {
    try {
      return reply.send(ok(await deps.login.factor.view(requirePlatform(req).userId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/factor/recovery-codes', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const body = ConfirmBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const recoveryCodes = await deps.login.factor.renewRecoveryCodes(person.userId);
      return reply.status(201).send(ok({ recoveryCodes }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A new phone: the old app stops at once, the new one is set up at the next entry.
  app.post('/platform/factor/reset', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const body = ConfirmBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      await deps.login.factor.reset(person.userId, person.userId);
      return reply.status(204).send();
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/organizations', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      const query = ListQuerySchema.parse(req.query);
      return reply.send(ok(await listOrganizations(deps.prisma, query)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/organizations', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const body = CreateBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const created = await createOrganization(
        deps.prisma,
        deps.login,
        {
          name: body.name,
          type: body.type,
          firstAdminEmail: body.firstAdminEmail,
          ...(body.module ? { module: body.module } : {}),
        },
        { userId },
      );
      return reply.status(201).send(ok(created));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/organizations/:id', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      return reply.send(ok(await getOrganization(deps.prisma, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A3-3: an administrator after the first one; the company's administrators hear of it.
  app.post('/platform/organizations/:id/administrators', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const body = EmailActionBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const invited = await inviteAdministrator(deps.prisma, deps.login, id, body.email, {
        userId,
      });
      return reply.status(201).send(ok(invited));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/organizations/:id/suspend', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const body = SuspendBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      const done = await setOrganizationSuspended(deps.prisma, id, true, { userId }, body.reason);
      // A3-1: the owner is told when a technician suspends an organization.
      const owner = isPlatformOwner(person) ? null : await platformOwnerEmail(deps.prisma);
      if (owner) {
        const { name } = await getOrganization(deps.prisma, id);
        await deps.login.sendPlatformNotice(
          owner,
          'Un Tecnico ha sospeso un’organizzazione su SinfonIA',
          `${person.email} ha sospeso «${name}».\nMotivo: ${body.reason}\n` +
            'Trovi l’operazione nel registro della console, da cui puoi anche riattivarla.',
        );
      }
      return reply.send(ok(done));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/organizations/:id/reactivate', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const body = ConfirmBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      return reply.send(ok(await setOrganizationSuspended(deps.prisma, id, false, { userId })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A03 (voce 16): module and functions of an organization.
  app.patch('/platform/organizations/:id/modules', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const { verification, ...body } = ModulesBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, verification.code);
      return reply.send(ok(await setOrganizationModules(deps.prisma, id, body, { userId })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The catalog of the functions: common ones (on unless turned off) and those of each sector.
  app.get('/platform/features', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(
        ok({
          common: FEATURES.map((id) => ({ id, label: FEATURE_LABELS[id] })),
          sector: SECTOR_FEATURES,
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The changes of the console's table: all of them or none.
  app.patch('/platform/features', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const body = FeaturesBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      await setFeatures(deps.prisma, body.changes, { userId: person.userId });
      return reply.status(204).send();
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The logo shown in the Telegram Mini App: read, set (SVG, PNG, JPEG or WebP) or removed.
  if (deps.storage) {
    const storage = deps.storage;
    app.get('/platform/organizations/:id/logo', { config }, async (req, reply) => {
      try {
        requirePlatform(req);
        const { id } = IdParamsSchema.parse(req.params);
        return reply.send(ok(await readOrganizationLogo(deps.prisma, storage, id)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(
      '/platform/organizations/:id/logo',
      { config, bodyLimit: 2 * LOGO_MAX_BYTES },
      async (req, reply) => {
        try {
          const { userId } = requirePlatform(req);
          const { id } = IdParamsSchema.parse(req.params);
          const body = LogoBodySchema.parse(req.body);
          const data = Buffer.from(body.data, 'base64');
          return reply.send(
            ok(
              await setOrganizationLogo(
                deps.prisma,
                storage,
                id,
                { contentType: body.contentType, data },
                { userId },
              ),
            ),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
    app.delete('/platform/organizations/:id/logo', { config }, async (req, reply) => {
      try {
        const { userId } = requirePlatform(req);
        const { id } = IdParamsSchema.parse(req.params);
        return reply.send(
          ok(await setOrganizationLogo(deps.prisma, storage, id, null, { userId })),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  // AGX-02: codice fiscale / CUAA, partita IVA and codes in other systems.
  app.patch('/platform/organizations/:id/identifiers', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const { verification, ...body } = IdentifiersBodySchema.parse(req.body ?? {});
      await deps.login.confirmWithFactor(person, verification.code);
      return reply.send(ok(await setOrganizationIdentifiers(deps.prisma, id, body, { userId })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Voce 17: memberships of an organization, and invitations of companies into a network.
  app.get('/platform/organizations/:id/links', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      return reply.send(ok(await listOrganizationLinks(deps.prisma, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/organizations/:id/network-members', { config }, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      const body = InviteBodySchema.parse(req.body);
      return reply
        .status(201)
        .send(ok(await inviteToNetwork(deps.prisma, id, body.orgId, { userId })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase IMP-1: the import of the member companies of an association, from the console. The
  // platform sees which companies are already on SinfonIA; nothing is saved in this phase.
  app.get('/platform/member-import/template', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok(memberTemplate()));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/platform/organizations/:id/member-import/preview',
    { config, bodyLimit: MEMBER_IMPORT_BODY_LIMIT },
    async (req, reply) => {
      try {
        requirePlatform(req);
        const { id } = IdParamsSchema.parse(req.params);
        const body = MemberImportBodySchema.parse(req.body);
        return reply.send(
          ok(
            await previewMemberImport(deps.prisma, {
              networkId: id,
              viewer: 'platform',
              file: {
                fileName: body.fileName,
                content: Buffer.from(body.contentBase64, 'base64'),
              },
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // A5 / FE8: the state of the system (database, deliveries, scheduler, configured services).
  app.get('/platform/health', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(
        ok(await systemHealth(deps.prisma, deps.services ?? NO_SERVICES, deps.locations)),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // A5 / FE8: use of the AI in the last 1, 7 or 30 days, by day, model and organization.
  app.get('/platform/ai-usage', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      const { days } = UsageQuerySchema.parse(req.query);
      return reply.send(ok(await aiUsage(deps.prisma, days)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // AGX-07: usage of every organization in a fixed period, with the internal cost.
  app.get('/platform/usage', { config: ownerOnly }, async (req, reply) => {
    try {
      requirePlatform(req);
      const query = StatsQuerySchema.parse(req.query);
      return reply.send(
        ok(
          await platformUsage(deps.prisma, {
            kind: query.period,
            previous: query.previous,
            rates: deps.usageRates ?? {},
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 2E-2: the space taken by the files of every organization.
  app.get('/platform/storage', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok(await platformStorage(deps.prisma)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 2E-2: the monthly quotas of an organization, with what it used this month.
  app.get('/platform/organizations/:id/quotas', { config }, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      return reply.send(ok(await quotaStatus(deps.prisma, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/platform/organizations/:id/quotas', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { userId } = person;
      const { id } = IdParamsSchema.parse(req.params);
      const body = QuotasBodySchema.parse(req.body);
      await deps.login.confirmWithFactor(person, body.verification.code);
      return reply.send(
        ok(
          await setQuotas(deps.prisma, {
            orgId: id,
            quotas: body.quotas as Parameters<typeof setQuotas>[1]['quotas'],
            actorUserId: userId,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The exports of the console as Excel or PDF (the CSV it already received, converted).
  app.post(
    '/platform/exports/file',
    { config, bodyLimit: TABLE_FILE_BODY_LIMIT },
    async (req, reply) => {
      try {
        requirePlatform(req);
        return reply.send(ok(await sendTableFile(req.body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Every usage event of the period as a CSV file, with the internal cost.
  app.get('/platform/usage/export', { config: ownerOnly }, async (req, reply) => {
    try {
      requirePlatform(req);
      const query = StatsQuerySchema.parse(req.query);
      return reply.send(
        ok(
          await usageExport(deps.prisma, {
            tenantId: null,
            kind: query.period,
            previous: query.previous,
            rates: deps.usageRates ?? {},
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // AGX-07: a wrong event is reversed by a new one, with the reason; both logs record it.
  app.post('/platform/usage/:id/reverse', { config: ownerOnly }, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParamsSchema.parse(req.params);
      const body = ReverseBodySchema.parse(req.body);
      const reversal = await reverseUsageEvent(
        deps.prisma,
        { eventId: id, reason: body.reason, actorUserId: userId },
        async (tx, event) => {
          await tx.platformAuditLog.create({
            data: {
              actorUserId: userId,
              action: 'USAGE_EVENT_REVERSED',
              orgId: event.tenantId,
              payload: { eventId: id, reversalId: event.reversalId, reason: body.reason },
            },
          });
          await new AuditService(tx).logEvent({
            tenantId: event.tenantId,
            userId: null,
            eventType: 'USAGE_EVENT_REVERSED',
            payload: { byPlatform: true, eventId: id, reversalId: event.reversalId },
          });
        },
      );
      return reply.status(201).send(ok(reversal));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/audit', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const query = AuditQuerySchema.parse(req.query);
      // A3-1: the whole log is of the owner; a technician reads what they did themselves.
      return reply.send(
        ok(
          await listPlatformAudit(deps.prisma, {
            ...query,
            ...(isPlatformOwner(person) ? {} : { actorUserId: person.userId }),
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
