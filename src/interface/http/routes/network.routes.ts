import { z } from 'zod';

import { networkOverview } from '../../../core/dashboard/overview.service.js';
import {
  listImportedCompanies,
  resendImportInvitation,
  withdrawImportInvitation,
} from '../../../core/network/member-import-status.service.js';
import {
  IMPORT_MODULES,
  memberTemplateCsv,
  previewMemberImport,
  runMemberImport,
} from '../../../core/network/member-import.js';
import {
  listMemberModules,
  setMemberFeature,
} from '../../../core/network/member-modules.service.js';
import { networkStats } from '../../../core/network/network-stats.service.js';
import {
  changeMembership,
  inviteMember,
  listMyNetworks,
  listNetworkMembers,
} from '../../../core/network/network.service.js';
import { SECTOR_CHANNELS } from '../../../modules/registry.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type NetworkRoutesDeps = {
  prisma: PrismaClient;
  /** Fase IMP-2: present where invitations go by email; without it the import is refused. */
  memberImport?: { emailsPerMinute: number };
};

const IdParamsSchema = z.object({ id: z.string().uuid() });
const OrgParamsSchema = z.object({ orgId: z.string().uuid() });
/** Fase MOD-1: one function of a sector on or off for a company followed. */
const MemberFeatureBodySchema = z
  .object({
    feature: z.string().min(1).max(64),
    channel: z.enum(SECTOR_CHANNELS),
    enabled: z.boolean(),
  })
  .strict();
const InviteBodySchema = z.object({ orgId: z.string().trim().uuid() }).strict();
/** Fase IMP-1: a file of member companies (CSV or Excel), for the preview of the import. */
export const MemberImportBodySchema = z
  .object({
    fileName: z.string().min(1).max(200),
    contentBase64: z.string().max(8 * 1024 * 1024),
  })
  .strict();
/** Fase IMP-2: the same file, with the sector of the companies the import creates. */
export const MemberImportRunBodySchema = z
  .object({
    fileName: z.string().min(1).max(200),
    contentBase64: z.string().max(8 * 1024 * 1024),
    module: z.enum(IMPORT_MODULES),
  })
  .strict();
/** A file of 5 MB in base64, with room for the rest of the body. */
export const MEMBER_IMPORT_BODY_LIMIT = 8 * 1024 * 1024;
/** The template of the import of member companies: the same for everyone, no data. */
export const memberTemplate = () => ({
  fileName: 'modello-imprese-aderenti.csv',
  csv: memberTemplateCsv(),
});
/** A fixed period (D4.3), also used by the usage reports (AGX-07). */
export const StatsQuerySchema = z.object({
  period: z.enum(['month', 'quarter', 'year']).default('month'),
  previous: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * MF9 (docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §1.2-§1.3, D4): the members of a network and
 * its aggregate statistics; the memberships of a company. No route here reads data of a member.
 */
export const networkRoutes: FastifyPluginCallback<NetworkRoutesDeps> = (app, deps, done) => {
  app.get('/network/members', { config: { permission: 'network.manage' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'network.manage');
      return reply.send(ok(await listNetworkMembers(deps.prisma, grant.principal.tenantId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/network/members', { config: { permission: 'network.manage' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'network.manage');
      const body = InviteBodySchema.parse(req.body);
      const result = await inviteMember(deps.prisma, {
        networkId: grant.principal.tenantId,
        childOrgId: body.orgId,
        actorUserId: grant.principal.userId,
      });
      return reply.status(201).send(ok(result));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase IMP-1: the template and the preview of an import of member companies (nothing saved).
  app.get(
    '/network/members/import/template',
    { config: { permission: 'network.manage' } },
    async (req, reply) => {
      try {
        requirePermission(req, 'network.manage');
        return reply.send(ok(memberTemplate()));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/network/members/import/preview',
    { config: { permission: 'network.manage' }, bodyLimit: MEMBER_IMPORT_BODY_LIMIT },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        const body = MemberImportBodySchema.parse(req.body);
        return reply.send(
          ok(
            await previewMemberImport(deps.prisma, {
              networkId: grant.principal.tenantId,
              viewer: 'network',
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

  // Fase IMP-2: the import itself, after the preview.
  app.post(
    '/network/members/import',
    { config: { permission: 'network.manage' }, bodyLimit: MEMBER_IMPORT_BODY_LIMIT },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        if (!deps.memberImport) {
          return reply
            .status(503)
            .send(
              fail('IMPORT_UNAVAILABLE', 'Import non disponibile: gli inviti email sono spenti'),
            );
        }
        const body = MemberImportRunBodySchema.parse(req.body);
        return reply.send(
          ok(
            await runMemberImport(deps.prisma, {
              networkId: grant.principal.tenantId,
              actorUserId: grant.principal.userId,
              module: body.module,
              emailsPerMinute: deps.memberImport.emailsPerMinute,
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

  // Fase IMP-3: the companies imported, with the state of each invitation.
  app.get(
    '/network/members/imported',
    { config: { permission: 'network.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        return reply.send(
          ok(await listImportedCompanies(deps.prisma, { managerOrgId: grant.principal.tenantId })),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  for (const [action, run] of [
    ['resend', resendImportInvitation],
    ['withdraw', withdrawImportInvitation],
  ] as const) {
    app.post(
      `/network/members/imported/:orgId/${action}`,
      { config: { permission: 'network.manage' } },
      async (req, reply) => {
        try {
          const grant = requirePermission(req, 'network.manage');
          const { orgId } = OrgParamsSchema.parse(req.params);
          if (action === 'resend' && !deps.memberImport) {
            return reply
              .status(503)
              .send(fail('IMPORT_UNAVAILABLE', 'Inviti email spenti: non si può rinviare'));
          }
          return reply.send(
            ok(
              await run(deps.prisma, {
                managerOrgId: grant.principal.tenantId,
                actorUserId: grant.principal.userId,
                orgId,
              }),
            ),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  app.post(
    '/network/members/:id/end',
    { config: { permission: 'network.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        const { id } = IdParamsSchema.parse(req.params);
        const result = await changeMembership(deps.prisma, {
          relationId: id,
          actorOrgId: grant.principal.tenantId,
          actorUserId: grant.principal.userId,
          action: 'end',
        });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase MOD-1: the modules of the companies followed by a network or a CAA, switched directly.
  app.get(
    '/network/member-modules',
    { config: { permission: 'network.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        return reply.send(ok(await listMemberModules(deps.prisma, grant.principal.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/network/member-modules/:orgId/features',
    { config: { permission: 'network.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'network.manage');
        const { orgId } = OrgParamsSchema.parse(req.params);
        const body = MemberFeatureBodySchema.parse(req.body);
        const result = await setMemberFeature(deps.prisma, {
          managerOrgId: grant.principal.tenantId,
          actorUserId: grant.principal.userId,
          companyOrgId: orgId,
          ...body,
        });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 2E-2: the box of the network on the home, with data the network already owns.
  app.get('/network/dashboard', { config: { permission: 'network.stats' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'network.stats');
      return reply.send(ok(await networkOverview(deps.prisma, grant.principal.tenantId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/network/stats', { config: { permission: 'network.stats' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'network.stats');
      const query = StatsQuerySchema.parse(req.query);
      return reply.send(
        ok(
          await networkStats(deps.prisma, {
            networkId: grant.principal.tenantId,
            actorUserId: grant.principal.userId,
            kind: query.period,
            previous: query.previous,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/memberships', { config: { permission: 'memberships.manage' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'memberships.manage');
      return reply.send(ok(await listMyNetworks(deps.prisma, grant.principal.tenantId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  for (const action of ['confirm', 'refuse', 'leave'] as const) {
    app.post(
      `/memberships/:id/${action}`,
      { config: { permission: 'memberships.manage' } },
      async (req, reply) => {
        try {
          const grant = requirePermission(req, 'memberships.manage');
          const { id } = IdParamsSchema.parse(req.params);
          const result = await changeMembership(deps.prisma, {
            relationId: id,
            actorOrgId: grant.principal.tenantId,
            actorUserId: grant.principal.userId,
            action,
          });
          return reply.send(ok(result));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
