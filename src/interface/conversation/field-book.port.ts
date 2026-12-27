import { randomUUID } from 'node:crypto';

import { featureEnabled } from '../../core/features/features.js';
import { productChoices } from '../../core/field-book/products.js';
import {
  authorizeSector,
  type ChatChannel,
  type SectorRecordService,
} from '../../core/sector/sector-records.service.js';
import { recordUsage } from '../../core/usage/usage.service.js';

import { askedFields } from './field-book.parse.js';

import type { FieldBookPort } from './field-book.flow.js';
import type {
  FieldBookExtractor,
  Proposal,
  ProposalField,
} from '../../ai/field-book/field-book-extractor.js';
import type { Principal } from '../../core/authz/authorization.service.js';
import type { PrismaClient } from '@prisma/client';

const FIELD_BOOK = 'field_book';
/**
 * Fase 4E-1: the chats follow the switches of the Mini App; the assistant of SinfonIA Mobile those
 * of that app (M10d).
 */
const channelOf = (via: ChatChannel) => (via === 'mobile' ? 'mobile' : 'miniapp');

/** The field book for the chat, through the same service as the dashboard and the Mini App. */
export function createFieldBookPort(
  prisma: PrismaClient,
  records: Pick<SectorRecordService, 'list' | 'create' | 'addAttachment'>,
  /** Fase 4E-2: the AI that proposes the fields; without it the chat goes step by step. */
  extractor?: Pick<FieldBookExtractor, 'available' | 'fromText' | 'fromLabel'>,
): FieldBookPort {
  /** The AI proposes only when it is configured and the company has the AI in chat on. */
  const aiAllowed = async (actor: Principal): Promise<boolean> => {
    if (!extractor?.available()) return false;
    const tenant = await prisma.tenant.findUnique({
      where: { id: actor.tenantId },
      select: { disabledFeatures: true },
    });
    return Boolean(tenant) && featureEnabled(tenant!.disabledFeatures, 'ai_chat');
  };

  return {
    async options(actor, via) {
      try {
        const page = await records.list(actor, {
          feature: FIELD_BOOK,
          channel: channelOf(via),
          limit: 1,
        });
        if (!page.canManage) return null;
        return {
          kinds: page.kinds,
          plots: page.plots,
          operators: page.operators,
          equipment: page.equipment,
          ai: await aiAllowed(actor),
        };
      } catch {
        // Off, not built for the organization, or not allowed: not offered in chat.
        return null;
      }
    },
    async products(actor, kindId, query, via) {
      const access = await authorizeSector(prisma, actor, FIELD_BOOK, 'manage', channelOf(via));
      const kind = access.definition.records.find((k) => k.kind === kindId);
      if (!kind?.productLink) return [];
      const found = await productChoices(prisma, actor.tenantId, {
        q: query,
        kinds: [...kind.productLink],
      });
      return found.map((p) => ({
        id: p.id,
        name: p.name,
        registrationNumber: p.registrationNumber,
        problem: p.problem,
      }));
    },
    async save(actor, input) {
      const saved = await records.create(actor, {
        feature: FIELD_BOOK,
        channel: channelOf(input.via),
        kind: input.kind,
        data: input.data,
        draft: input.draft,
        via: input.via,
      });
      return {
        id: saved.id,
        title: saved.title,
        state: saved.review?.state ?? null,
        reasons: saved.review?.reasons ?? [],
      };
    },
    async propose(actor, kindId, text, via) {
      if (!extractor || !(await aiAllowed(actor))) return null;
      const access = await authorizeSector(prisma, actor, FIELD_BOOK, 'manage', channelOf(via));
      const kind = access.definition.records.find((k) => k.kind === kindId);
      if (!kind) return null;
      const fields: ProposalField[] = askedFields(kind).map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        ...(f.options?.length ? { options: f.options.map((o) => o.label) } : {}),
      }));
      return extractor.fromText({ tenantId: actor.tenantId, userId: actor.userId, fields, text });
    },
    async readLabel(actor, content, via) {
      if (!extractor || !(await aiAllowed(actor))) return null;
      await authorizeSector(prisma, actor, FIELD_BOOK, 'manage', channelOf(via));
      const proposal: Proposal | null = await extractor.fromLabel({
        tenantId: actor.tenantId,
        userId: actor.userId,
        content,
      });
      if (proposal && proposal.ocrPages > 0) {
        // The pages read with OCR are usage of the company, as for a document.
        await recordUsage(prisma, [
          {
            key: `ocr.pages:field-book-label:${randomUUID()}`,
            tenantId: actor.tenantId,
            kind: 'OCR_PAGES',
            quantity: proposal.ocrPages,
            userId: actor.userId,
          },
        ]);
      }
      return proposal;
    },
    async recordProposals(actor, input) {
      await prisma.fieldBookProposal.createMany({
        data: input.proposals.map((p) => ({
          orgId: actor.tenantId,
          userId: actor.userId,
          recordId: input.recordId,
          kind: input.kind,
          source: p.source,
          via: input.via,
          provider: p.provider,
          model: p.model,
          ocrConfidence: p.ocrConfidence,
          inputHash: p.inputHash,
          fields: p.values,
          outcome: input.outcome,
        })),
      });
    },
    async attach(actor, input) {
      await records.addAttachment(actor, {
        feature: FIELD_BOOK,
        channel: channelOf(input.via),
        id: input.recordId,
        fileName: input.fileName,
        content: input.content,
      });
    },
  };
}
