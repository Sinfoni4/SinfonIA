import { z } from 'zod';

import { syncAllChecklists } from '../../../core/pac/pac-checklist.service.js';
import { PAC_OPS_BY_TYPE } from '../../../core/pac/pac-rule-engine.js';
import {
  archiveCase,
  CaseInput,
  changeRuleState,
  createCase,
  createRule,
  deleteDraft,
  DOMAIN_SCOPES,
  domainFacts,
  getRule,
  listCases,
  listRules,
  newVersion,
  PAC_RULE_SCOPE_LABELS,
  PAC_RULE_STATES,
  RULE_DOMAINS,
  RuleContentInput,
  simulateVersion,
  updateCase,
  updateDraft,
} from '../../../core/pac/pac-rules.service.js';
import { ITALIAN_REGIONS } from '../../../modules/italian-regions.js';
import { requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { PacRuleState, PrismaClient, RuleDomain } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

/**
 * Fase 5B: the rules of the CAP in the platform console (src/core/pac/pac-rules.service.ts).
 * Platform administrators only. Fase 5C: publishing or retiring a version brings the checklists of
 * the open CAP campaigns in step, and tells the companies whose checklist changed.
 */

export type PacRuleRoutesDeps = { prisma: PrismaClient };

const IdParams = z.object({ id: z.string().uuid() });
const RuleBody = RuleContentInput.extend({ code: z.string().max(40) }).strict();
const NewVersionBody = z
  .object({ fromVersionId: z.string().uuid().nullable().optional() })
  .strict();
const StateBody = z
  .object({
    to: z.enum(PAC_RULE_STATES as [PacRuleState, ...PacRuleState[]]),
    reason: z.string().max(2000).nullable().optional(),
    onDate: z.string().max(10).nullable().optional(),
  })
  .strict();
const SimulationQuery = z.object({ onDate: z.string().max(10).optional() });
/** Fase 7B-1: the rules of the CAP (default) or those on waste. */
const DomainQuery = z.object({
  domain: z.enum(RULE_DOMAINS as [RuleDomain, ...RuleDomain[]]).default('PAC'),
});
const CasesQuery = DomainQuery.extend({ archived: z.enum(['true', 'false']).optional() });

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

export const platformPacRuleRoutes: FastifyPluginCallback<PacRuleRoutesDeps> = (
  app,
  deps,
  done,
) => {
  const platform = { config: { permission: 'platform:shared' as const } };
  const db = deps.prisma;

  app.get('/platform/pac-rules/facts', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { domain } = DomainQuery.parse(req.query);
      return reply.send(
        ok({
          facts: domainFacts(domain),
          ops: PAC_OPS_BY_TYPE,
          regions: ITALIAN_REGIONS,
          scopes: DOMAIN_SCOPES[domain].map((value) => ({
            value,
            label: PAC_RULE_SCOPE_LABELS[value],
          })),
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/pac-rules', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { domain } = DomainQuery.parse(req.query);
      return reply.send(ok(await listRules(db, domain)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-rules', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = RuleBody.parse(req.body);
      const { domain } = DomainQuery.parse(req.query);
      return reply.status(201).send(ok(await createRule(db, { userId }, body, domain)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/pac-rules/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getRule(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-rules/:id/versions', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = NewVersionBody.parse(req.body ?? {});
      return reply
        .status(201)
        .send(ok(await newVersion(db, { userId }, id, body.fromVersionId ?? null)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/pac-rule-versions/:id', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = RuleContentInput.parse(req.body);
      return reply.send(ok(await updateDraft(db, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.delete('/platform/pac-rule-versions/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await deleteDraft(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-rule-versions/:id/state', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = StateBody.parse(req.body);
      const changed = await changeRuleState(db, { userId }, id, body);
      if (changed.state === 'PUBLISHED' || changed.state === 'RETIRED') {
        // The state is saved: a checklist left behind is caught by the daily check.
        try {
          await syncAllChecklists(db, { notify: true });
        } catch (err: unknown) {
          req.log.error({ err }, 'PAC checklists not brought in step after a rule change');
        }
      }
      return reply.send(ok(changed));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/pac-rule-versions/:id/simulation', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const { onDate } = SimulationQuery.parse(req.query);
      return reply.send(ok(await simulateVersion(db, id, onDate ?? null)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/pac-rule-cases', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { archived, domain } = CasesQuery.parse(req.query);
      return reply.send(ok(await listCases(db, archived === 'true', domain)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-rule-cases', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = CaseInput.parse(req.body);
      const { domain } = DomainQuery.parse(req.query);
      return reply.status(201).send(ok(await createCase(db, { userId }, body, domain)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/pac-rule-cases/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = CaseInput.parse(req.body);
      return reply.send(ok(await updateCase(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-rule-cases/:id/archive', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archiveCase(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
