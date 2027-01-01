import { z } from 'zod';

import { listAuditEvents } from '../../../core/audit/audit-view.service.js';
import { recordConsultation } from '../../../core/audit/consultation.js';
import {
  authorize,
  PermissionDeniedError,
  permits,
  scopedUserId,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import {
  ARRIVAL_DAYS,
  listArrivals,
  parseCursor,
  type ArrivalDays,
} from '../../../core/dashboard/collected-arrivals.service.js';
import { followedCompanies } from '../../../core/dashboard/collected-followed.service.js';
import { collectedAccess, collectedPending } from '../../../core/dashboard/collected.service.js';
import { dashboardSummary } from '../../../core/dashboard/dashboard.service.js';
import { companyOverview } from '../../../core/dashboard/overview.service.js';
import { featureEnabled, FEATURES } from '../../../core/features/features.js';
import { miniAppSummary } from '../../../core/miniapp/miniapp.service.js';
import {
  listNotificationLog,
  NOTICE_LABELS,
  notificationLogCsv,
} from '../../../core/notifications/notification-log.service.js';
import {
  getCompanyProfile,
  listProfileVersions,
  saveCompanyProfile,
} from '../../../core/organization/company-profile.service.js';
import { getModuleCatalog } from '../../../core/organization/module-catalog.service.js';
import { readOrganizationAppearance } from '../../../core/organization/organization-appearance.js';
import {
  LOGO_MAX_BYTES,
  readOrganizationLogo,
  setOwnOrganizationLogo,
} from '../../../core/organization/organization-logo.js';
import {
  getOrganizationSettings,
  updateOrganizationSettings,
} from '../../../core/organization/organization-settings.service.js';
import { getOwnFeatures, setOwnFeature } from '../../../core/organization/own-features.service.js';
import { quotaStatus, storageOf } from '../../../core/usage/usage-quotas.js';
import { organizationUsage, usageExport } from '../../../core/usage/usage.service.js';
import { SECTOR_CHANNELS, SECTOR_FEATURE_IDS } from '../../../modules/registry.js';
import { TABLE_FILE_MAX_CSV, tableFile } from '../../../shared/table-file.js';
import { requirePermission, requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { StatsQuerySchema } from './network.routes.js';
import { LogoBodySchema } from './platform.routes.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { ComplianceService } from '../../../core/compliance/compliance.service.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { AppChat } from '../../conversation/app-chat.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type OrganizationRoutesDeps = {
  prisma: PrismaClient;
  complianceService?: Pick<ComplianceService, 'listDeadlines'>;
  /** The assistant of the Telegram Mini App (the same conversation as the bot). */
  appChat?: AppChat;
  /** Where the logo of the organization is kept (the attachment storage). */
  storage?: StorageService;
};

/** M10b-2: one function, on or off; where only for those of a sector. */
const OwnFeatureBodySchema = z
  .object({
    feature: z.enum([...FEATURES, ...SECTOR_FEATURE_IDS] as [string, ...string[]]),
    enabled: z.boolean(),
    channel: z.enum(SECTOR_CHANNELS).optional(),
  })
  .strict();

const AppChatBodySchema = z.object({ text: z.string().trim().min(1).max(2000) }).strict();
/** Fase 1C: a new version of the company profile (activities and answers, checked by the service). */
export const ProfileBodySchema = z
  .object({
    activities: z.array(z.string().max(40)).max(30),
    data: z.record(z.string(), z.unknown()),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

/** An export the person already received, to have it as Excel or PDF (no data is read here). */
export const TableFileBodySchema = z
  .object({
    title: z.string().trim().max(200),
    csv: z.string().max(TABLE_FILE_MAX_CSV),
    format: z.enum(['xlsx', 'pdf']),
  })
  .strict();

/** The file in JSON: name, type and content in base64, for the dashboard to save. */
export async function sendTableFile(body: unknown) {
  const input = TableFileBodySchema.parse(body);
  const file = await tableFile(input);
  return {
    fileName: file.fileName,
    mimeType: file.mimeType,
    contentBase64: file.content.toString('base64'),
  };
}

/** Room for a 5 MB CSV in JSON, with its escapes. */
export const TABLE_FILE_BODY_LIMIT = 12 * 1024 * 1024;

const AuditQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    // Comma-separated event types, e.g. MEMBER_ROLE_CHANGED,MEMBERSHIP_REVOKED.
    types: z
      .string()
      .regex(/^[A-Z_]+(,[A-Z_]+)*$/)
      .max(500)
      .optional(),
    userId: z.string().uuid().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '"from" must not be after "to"',
  });

// Fase 2C: the send log, newest first.
const NotificationLogQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).optional(),
    outcome: z.enum(['SENT', 'RETRY', 'FAILED', 'DEFERRED']).optional(),
    channel: z.enum(['telegram', 'whatsapp', 'webhook', 'email']).optional(),
    before: z.iso.datetime().optional(),
  })
  .strict();

const NOTIFICATION_LOG_EXPORT_MAX = 5000;

/** The send log is for who manages the deadlines of the whole organization. */
function notificationLogReach(req: Parameters<typeof requirePermission>[0]) {
  const grant = requirePermission(req, 'compliance.manage');
  if (grant.scope !== 'tenant') throw new PermissionDeniedError('compliance.manage');
  return grant.principal;
}

const SettingsBodySchema = z
  .object({
    name: z.string().max(200).optional(),
    municipality: z.string().max(200).nullable().optional(),
    sector: z.string().max(200).nullable().optional(),
    taxCode: z.string().max(40).nullable().optional(),
    vatNumber: z.string().max(40).nullable().optional(),
    scheduledExport: z
      .object({
        enabled: z.boolean(),
        frequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
      })
      .optional(),
    miniAppBackground: z.string().max(20).nullable().optional(),
    // Fase 2C: hours (Europe/Rome) in which notices to people wait.
    quietHours: z
      .object({
        enabled: z.boolean(),
        from: z.number().int().min(0).max(23),
        to: z.number().int().min(0).max(23),
      })
      .strict()
      .optional(),
    // Fase 2C-2: the days of the reminders and of the «solleciti», checked by the service.
    reminders: z
      .object({
        days: z.array(z.number().int()).max(10),
        overdueDays: z.array(z.number().int()).max(10),
        operators: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * M10b-2: what of a summary the caller may see besides the practices. Deadlines or documents
 * turned off for the organization (or not allowed) are left out: the rest is still shown.
 */
function summaryParts(
  principal: Principal,
  service: OrganizationRoutesDeps['complianceService'],
): {
  compliance: OrganizationRoutesDeps['complianceService'];
  deadlineUserId?: string;
  documentsOff: boolean;
} {
  // A4-1: who cannot read the documents of the practices sees no number or name of them either.
  const documentsOff =
    !featureEnabled(principal.disabledFeatures, 'documents') ||
    !permits(principal, 'attachment.read');
  try {
    const deadlineUserId = scopedUserId(authorize(principal, 'compliance.read'));
    return { compliance: service, deadlineUserId, documentsOff };
  } catch {
    return { compliance: undefined, documentsOff };
  }
}

const ArrivalsQuerySchema = z
  .object({
    days: z.coerce
      .number()
      .refine((n): n is ArrivalDays => (ARRIVAL_DAYS as readonly number[]).includes(n))
      .default(30),
    module: z
      .string()
      .regex(/^[a-z_]{2,40}$/)
      .optional(),
    person: z.string().uuid().optional(),
    before: z
      .string()
      .max(80)
      .refine((v) => parseCursor(v) !== null)
      .optional(),
  })
  .strict();

/** A module that could not be read: said on the page and here, without what it holds. */
function unread(req: FastifyRequest) {
  return (module: string, err: unknown) =>
    req.log.error(
      { module, error: err instanceof Error ? err.name : 'unknown' },
      'Collected data: module not read',
    );
}

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * The organization in the dashboard (FE6, docs/PROGETTO_FRONTEND_V2.md §3 and §6, B10-B12):
 * the numbers of the home within the caller's scope, the activity log for administrators, and
 * the settings an administrator manages.
 */
export const organizationRoutes: FastifyPluginCallback<OrganizationRoutesDeps> = (
  app,
  deps,
  done,
) => {
  // Everyone sees the home: each number is limited by the caller's own grants.
  app.get('/dashboard/summary', { config: { permission: 'practice.read' } }, async (req, reply) => {
    try {
      const practices = requirePermission(req, 'practice.read');
      const { compliance, ...parts } = summaryParts(practices.principal, deps.complianceService);
      const summary = await dashboardSummary(deps.prisma, compliance, {
        tenantId: practices.principal.tenantId,
        practiceUserId: scopedUserId(practices),
        ...parts,
      });
      return reply.send(ok(summary));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 2E-2: archive, communications and functions of the sector on the home, within the
  // caller's own grants.
  app.get(
    '/dashboard/overview',
    { config: { permission: 'practice.read' } },
    async (req, reply) => {
      try {
        const principal = requirePermission(req, 'practice.read').principal;
        let archiveUserId: string | null | undefined = null;
        try {
          archiveUserId = scopedUserId(authorize(principal, 'document.read'));
        } catch {
          // Not allowed, or the archive is off for the organization: no archive box.
        }
        return reply.send(
          ok(
            await companyOverview(deps.prisma, {
              tenantId: principal.tenantId,
              archiveUserId,
              confidential: permits(principal, 'document.confidential'),
              communications: permits(principal, 'communications.read'),
              // A4-1: a module closed to the person is not named on the home either.
              reads: (feature) => permits(principal, `${feature}.read` as Permission),
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // M10e-1: «Dati raccolti», what is to complete and what has arrived. Who reads only their own
  // entries is refused by collectedAccess; the others see the modules they read entirely.
  app.get('/dashboard/pending', { config: { permission: 'authenticated' } }, async (req, reply) => {
    try {
      const access = await collectedAccess(deps.prisma, requirePrincipal(req));
      return reply.send(ok(await collectedPending(deps.prisma, access, unread(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/dashboard/arrivals',
    { config: { permission: 'authenticated' } },
    async (req, reply) => {
      try {
        const query = ArrivalsQuerySchema.parse(req.query);
        const access = await collectedAccess(deps.prisma, requirePrincipal(req));
        return reply.send(ok(await listArrivals(deps.prisma, access, query, unread(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // M10e-2: the companies followed through a delegation, each with what its delegations cover.
  app.get('/dashboard/followed', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { principal } = requirePermission(req, 'grant.use');
      return reply.send(ok(await followedCompanies(deps.prisma, principal, unread(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The exports of the dashboard as Excel or PDF: the CSV the person already has, converted.
  app.post(
    '/exports/file',
    { config: { permission: 'authenticated' }, bodyLimit: TABLE_FILE_BODY_LIMIT },
    async (req, reply) => {
      try {
        requirePrincipal(req);
        return reply.send(ok(await sendTableFile(req.body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // How the Mini App looks for one's own organization (its background), for everyone in it.
  app.get(
    '/organization/appearance',
    { config: { permission: 'authenticated' } },
    async (req, reply) => {
      try {
        const { tenantId } = requirePrincipal(req);
        return reply.send(ok(await readOrganizationAppearance(deps.prisma, tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // The logo of one's own organization, for the Mini App: everyone reads it, an administrator
  // sets or removes it (the platform console can too).
  if (deps.storage) {
    const storage = deps.storage;
    app.get(
      '/organization/logo',
      { config: { permission: 'authenticated' } },
      async (req, reply) => {
        try {
          const { tenantId } = requirePrincipal(req);
          return reply.send(ok(await readOrganizationLogo(deps.prisma, storage, tenantId)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
    app.post(
      '/organization/logo',
      { config: { permission: 'organization.manage' }, bodyLimit: 2 * LOGO_MAX_BYTES },
      async (req, reply) => {
        try {
          const auth = requirePermission(req, 'organization.manage').principal;
          const body = LogoBodySchema.parse(req.body);
          const logo = { contentType: body.contentType, data: Buffer.from(body.data, 'base64') };
          return reply.send(
            ok(
              await setOwnOrganizationLogo(deps.prisma, storage, auth.tenantId, logo, {
                userId: auth.userId,
              }),
            ),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
    app.delete(
      '/organization/logo',
      { config: { permission: 'organization.manage' } },
      async (req, reply) => {
        try {
          const auth = requirePermission(req, 'organization.manage').principal;
          return reply.send(
            ok(
              await setOwnOrganizationLogo(deps.prisma, storage, auth.tenantId, null, {
                userId: auth.userId,
              }),
            ),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  // Telegram Mini App: the assistant, the same conversation as the bot with the session's person.
  // Every command checks its own permission, as in the chat.
  if (deps.appChat) {
    const appChat = deps.appChat;
    app.post('/miniapp/chat', { config: { permission: 'practice.read' } }, async (req, reply) => {
      try {
        const auth = requirePermission(req, 'practice.read').principal;
        const body = AppChatBodySchema.parse(req.body);
        // SinfonIA Mobile shows what would be written and asks first (docs/mobile/PIANO.md, 4a).
        const confirmWrites = req.headers['x-sinfonia-client'] === 'mobile';
        return reply.send(ok({ replies: await appChat.ask(auth, body.text, { confirmWrites }) }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  // Telegram Mini App: the «Oggi» and «Agenda» screens in one call, within the caller's grants.
  app.get('/miniapp/summary', { config: { permission: 'practice.read' } }, async (req, reply) => {
    try {
      const practices = requirePermission(req, 'practice.read');
      const { compliance, ...parts } = summaryParts(practices.principal, deps.complianceService);
      return reply.send(
        ok(
          await miniAppSummary(deps.prisma, compliance, {
            tenantId: practices.principal.tenantId,
            practiceUserId: scopedUserId(practices),
            ...parts,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // AGX-07: the usage of the organization in a fixed period, with the part done by others
  // through a delegation. Who reads the activity log reads this too.
  app.get('/usage', { config: { permission: 'audit.read' } }, async (req, reply) => {
    try {
      const auth = requirePermission(req, 'audit.read').principal;
      const query = StatsQuerySchema.parse(req.query);
      const [usage, storage, quotas] = await Promise.all([
        organizationUsage(deps.prisma, {
          tenantId: auth.tenantId,
          kind: query.period,
          previous: query.previous,
        }),
        // Fase 2E-2: the space taken now and the quotas of this month.
        storageOf(deps.prisma, auth.tenantId),
        quotaStatus(deps.prisma, auth.tenantId),
      ]);
      return reply.send(ok({ ...usage, storage, quotas }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // The usage events of the period as a CSV file (one row each), for invoicing and checks.
  app.get('/usage/export', { config: { permission: 'audit.read' } }, async (req, reply) => {
    try {
      const auth = requirePermission(req, 'audit.read').principal;
      const query = StatsQuerySchema.parse(req.query);
      const file = await usageExport(deps.prisma, {
        tenantId: auth.tenantId,
        kind: query.period,
        previous: query.previous,
      });
      await recordConsultation(deps.prisma, auth, 'USAGE_EXPORTED', { period: query.period });
      return reply.send(ok(file));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/audit', { config: { permission: 'audit.read' } }, async (req, reply) => {
    try {
      const auth = requirePermission(req, 'audit.read').principal;
      const query = AuditQuerySchema.parse(req.query);
      const page = await listAuditEvents(deps.prisma, {
        tenantId: auth.tenantId,
        page: query.page,
        limit: query.limit,
        types: query.types?.split(','),
        userId: query.userId,
        from: query.from,
        to: query.to,
      });
      // Fase 6B: who reads the log with a narrowed role (e.g. an auditor) leaves a trace, once a day.
      if (auth.customPermissions !== null) {
        await recordConsultation(deps.prisma, auth, 'AUDIT_LOG_VIEWED', {}, { oncePerDay: true });
      }
      return reply.send(ok(page));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/organization',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        return reply.send(ok(await getOrganizationSettings(deps.prisma, auth.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    '/organization',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        const body = SettingsBodySchema.parse(req.body ?? {});
        const settings = await updateOrganizationSettings(deps.prisma, auth.tenantId, body, {
          userId: auth.userId,
        });
        return reply.send(ok(settings));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- Fase 1C: the company profile, by its administrators ----------------------------------
  app.get(
    '/organization/profile',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        return reply.send(ok(await getCompanyProfile(deps.prisma, auth.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    '/organization/profile/versions',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        return reply.send(ok(await listProfileVersions(deps.prisma, auth.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.put(
    '/organization/profile',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        const body = ProfileBodySchema.parse(req.body);
        return reply.send(
          ok(
            await saveCompanyProfile(deps.prisma, {
              orgId: auth.tenantId,
              userId: auth.userId,
              source: 'ORGANIZATION',
              ...body,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- Fase 1D: the catalog of the modules and the suggestions of the profile (reading only) ---
  app.get(
    '/organization/modules',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        return reply.send(ok(await getModuleCatalog(deps.prisma, auth.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // M10b-2: the functions of one's own organization, turned on and off by an administrator among
  // those the platform allows.
  app.get(
    '/organization/features',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        return reply.send(ok(await getOwnFeatures(deps.prisma, auth.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/organization/features',
    { config: { permission: 'organization.manage' } },
    async (req, reply) => {
      try {
        const auth = requirePermission(req, 'organization.manage').principal;
        const body = OwnFeatureBodySchema.parse(req.body);
        const result = await setOwnFeature(deps.prisma, {
          orgId: auth.tenantId,
          userId: auth.userId,
          feature: body.feature,
          enabled: body.enabled,
          ...(body.channel ? { channel: body.channel } : {}),
        });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 2C: the log of the notices sent (who, which channel, how it went; never the text).
  app.get(
    '/notifications/log',
    { config: { permission: 'compliance.manage' } },
    async (req, reply) => {
      try {
        const auth = notificationLogReach(req);
        const query = NotificationLogQuerySchema.parse(req.query);
        const rows = await listNotificationLog(deps.prisma, auth.tenantId, {
          ...(query.limit ? { limit: query.limit } : {}),
          ...(query.outcome ? { outcome: query.outcome } : {}),
          ...(query.channel ? { channel: query.channel } : {}),
          ...(query.before ? { before: new Date(query.before) } : {}),
        });
        return reply.send(
          ok(
            rows.map((r) => ({
              id: r.id,
              eventType: r.eventType,
              notice: NOTICE_LABELS[r.eventType] ?? r.eventType,
              channel: r.channel,
              outcome: r.outcome,
              error: r.error,
              createdAt: r.createdAt.toISOString(),
              person: r.user ? { id: r.user.id, label: r.user.email } : null,
            })),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    '/notifications/log/export',
    { config: { permission: 'compliance.manage' } },
    async (req, reply) => {
      try {
        const auth = notificationLogReach(req);
        const query = NotificationLogQuerySchema.omit({ limit: true, before: true }).parse(
          req.query,
        );
        const rows = await listNotificationLog(deps.prisma, auth.tenantId, {
          limit: NOTIFICATION_LOG_EXPORT_MAX,
          max: NOTIFICATION_LOG_EXPORT_MAX,
          ...(query.outcome ? { outcome: query.outcome } : {}),
          ...(query.channel ? { channel: query.channel } : {}),
        });
        return reply.send(
          ok({ title: 'Registro invii', csv: notificationLogCsv(rows), count: rows.length }),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
