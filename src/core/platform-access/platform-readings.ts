import { practiceChecklist } from '../practice/document-checklist.js';
import { moduleOfTenant } from '../practice/practice-module.js';

import type { OpenAccess } from './platform-access.service.js';
import type { CompanyDocumentService } from '../documents/company-document.service.js';
import type {
  PracticeApplicationService,
  PracticeView,
} from '../practice/practice.application.service.js';
import type { PrismaClient } from '@prisma/client';

/**
 * A3-4: what the platform reads of a company while it is let in. Each answer is written field by
 * field, so that something added later to a practice or a document does not show by itself: never
 * files, photos, the text read from them, internal notes, comments, or the people of the company.
 */

const PAGE = 20;

const practiceRow = (p: PracticeView) => ({
  id: p.id,
  name: p.name,
  typeLabel: p.typeLabel,
  status: p.status,
  priority: p.priority,
  waitingOnCompany: p.waitingOnCompany,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

export async function readPractices(
  practices: PracticeApplicationService,
  orgId: string,
  query: { page: number; search?: string },
) {
  const result = await practices.listPracticesPaginated({ tenantId: orgId, limit: PAGE, ...query });
  return {
    items: result.items.map(practiceRow),
    total: result.total,
    page: result.page,
    totalPages: result.totalPages,
  };
}

export async function readPractice(
  prisma: PrismaClient,
  practices: PracticeApplicationService,
  orgId: string,
  practiceId: string,
) {
  const practice = await practices.getPractice({ tenantId: orgId, practiceId });
  const [attachments, waitingOnCompany, checklist, module] = await Promise.all([
    practices.listAttachments({ tenantId: orgId, practiceId }),
    practices.isWaiting(orgId, practiceId),
    practiceChecklist(prisma, { tenantId: orgId, practiceId }),
    moduleOfTenant(prisma, orgId),
  ]);
  const type = module.practiceTypes.find((t) => t.kind === practice.kind);
  return {
    ...practiceRow({ ...practice, waitingOnCompany }),
    subState: type?.subStates.find((s) => s.key === practice.subState)?.label ?? null,
    cancelledAt: practice.cancelledAt,
    cancelReason: practice.cancelReason,
    // Only the fields the module declares, with their name.
    fields: (type?.fields ?? [])
      .map((f) => ({ field: f, value: practice.fields[f.key] }))
      .filter(({ value }) => value !== undefined && value !== null)
      .map(({ field, value }) => ({
        label: field.label,
        value: field.options?.find((o) => o.value === value)?.label ?? value,
      })),
    attachments: attachments.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mimeType: a.mimeType,
      fileSize: a.fileSize,
      createdAt: a.createdAt,
      validatedAt: a.validatedAt,
      rejectedAt: a.rejectedAt,
    })),
    checklist: checklist.items.map((i) => ({
      key: i.key,
      label: i.label,
      required: i.required,
      state: i.state,
    })),
  };
}

/** The list of the archive, without what only the administrators see. */
export async function readDocuments(
  documents: Pick<CompanyDocumentService, 'list'>,
  access: OpenAccess,
  query: { page: number },
) {
  const page = await documents.list(
    {
      kind: 'delegate',
      grantorOrgId: access.orgId,
      userId: access.userId,
      actorOrgId: access.orgId,
    },
    { ...query, limit: PAGE },
  );
  return {
    items: page.items.map((d) => ({
      id: d.id,
      title: d.title,
      categoryLabel: d.categoryLabel,
      documentDate: d.documentDate,
      expiresOn: d.expiresOn,
      verification: d.verification,
      practice: d.practice?.name ?? null,
      file: d.file
        ? { fileName: d.file.fileName, mimeType: d.file.mimeType, fileSize: d.file.fileSize }
        : null,
      createdAt: d.createdAt,
    })),
    total: page.total,
    page: page.page,
    totalPages: page.totalPages,
  };
}
