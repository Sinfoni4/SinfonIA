import { productChoices } from '../../core/field-book/products.js';
import {
  authorizeSector,
  type SectorRecordService,
} from '../../core/sector/sector-records.service.js';

import type { FieldBookPort } from './field-book.flow.js';
import type { PrismaClient } from '@prisma/client';

const FIELD_BOOK = 'field_book';
/**
 * Fase 4E-1: the chat of Telegram follows the switches of the Mini App: the field book is in chat
 * when it is on in the Mini App.
 */
const CHANNEL = 'miniapp' as const;

/** The field book for the chat, through the same service as the dashboard and the Mini App. */
export function createFieldBookPort(
  prisma: PrismaClient,
  records: Pick<SectorRecordService, 'list' | 'create'>,
): FieldBookPort {
  return {
    async options(actor) {
      try {
        const page = await records.list(actor, { feature: FIELD_BOOK, channel: CHANNEL, limit: 1 });
        if (!page.canManage) return null;
        return {
          kinds: page.kinds,
          plots: page.plots,
          operators: page.operators,
          equipment: page.equipment,
        };
      } catch {
        // Off, not built for the organization, or not allowed: not offered in chat.
        return null;
      }
    },
    async products(actor, kindId, query) {
      const access = await authorizeSector(prisma, actor, FIELD_BOOK, 'manage', CHANNEL);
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
      }));
    },
    async save(actor, input) {
      const saved = await records.create(actor, {
        feature: FIELD_BOOK,
        channel: CHANNEL,
        kind: input.kind,
        data: input.data,
        draft: input.draft,
        via: input.via,
      });
      return {
        title: saved.title,
        state: saved.review?.state ?? null,
        reasons: saved.review?.reasons ?? [],
      };
    },
  };
}
