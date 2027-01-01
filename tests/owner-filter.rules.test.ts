/**
 * A2-4: every read and change in the database says whose the rows are. The ones where it is not
 * evident were looked at one by one and are written here with the reason; a new one fails until
 * it has its filter, or a place in this list after somebody has looked at it.
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { modelNames, scanProgram, scanSource } from './helpers/owner-filter-scan.js';

const ROOT = path.join(import.meta.dirname, '..');

/** Tables that belong to no company, with the reason. */
const COMMON_TABLES: Record<string, string> = {
  pacRule: 'catalog of the platform',
  pacRuleVersion: 'catalog of the platform',
  pacRuleCase: 'invented cases of the catalog',
  exciseRateTable: 'public rates',
  exciseSupplier: 'catalog of the suppliers whose invoices are read',
  plantProductLabel: 'catalog of the platform (or of a product already found)',
  platformAuditLog: 'log of the platform',
  authChallenge: 'login codes, by person',
  session: 'sessions, by person',
  channelIdentity: 'chats, by person',
  conversationState: 'what a chat was doing, by person',
};

/** Files that work for every company at once: the console, the queue and the scheduler. */
const COMMON_FILES = [
  /^core\/platform\//,
  /^data\/repositories\/(outbox|scheduler|ai-trace)\.repository\.ts$/,
];

const REVIEWED: ReadonlyArray<{ why: string; calls: readonly string[] }> = [
  {
    why: 'Who works on the platform finds their own requests (A3-4): the company is the one written in the request.',
    calls: [
      'core/platform-access/platform-access.service.ts endOwnAccess platformAccess.findFirst',
      'core/platform-access/platform-access.service.ts openAccesses platformAccess.findMany',
      'core/platform-access/platform-access.service.ts resolveAccess platformAccess.findFirst',
    ],
  },
  {
    why: 'The id comes from a row already found for the company, by the function that calls this one or a few lines above.',
    calls: [
      'core/calls/call.service.ts lockCall raw',
      'core/calls/call.service.ts publishVersion grantCallVersion.updateMany',
      'core/calls/call.service.ts publishVersion complianceDeadline.updateMany',
      'core/calls/grant-application.service.ts syncReportingDeadline complianceDeadline.findUnique',
      'core/calls/grant-application.service.ts syncReportingDeadline complianceDeadline.update x2',
      'core/calls/grant-application.service.ts viewOf grantApplicationEvent.findMany',
      'core/calls/grant-application.service.ts viewOf practice.findUnique',
      'core/calls/grant-application.service.ts freezeBudget grantBudgetLine.findMany',
      'core/calls/grant-expense.service.ts expenseOf grantExpense.findFirst',
      'core/calls/grant-expense.service.ts updateExpense grantExpense.update',
      'core/calls/grant-expense.service.ts cancelExpense grantExpense.update',
      'core/calls/grant-expense.service.ts verifyExpense grantExpense.update',
      'core/compliance/linked-deadlines.ts syncLinked complianceDeadline.findUnique',
      'core/delegation/delegation.service.ts delegatedPracticeOwner accessGrant.findUnique',
      'core/email-intake/email-intake.service.ts importInto emailIntake.update',
      'core/excise/excise-invoices.service.ts updateInvoiceLine exciseInvoiceLine.update',
      'core/excise/excise-invoices.service.ts setInvoiceLineExcluded exciseInvoiceLine.update',
      'core/excise/excise-vehicles.service.ts removePossession exciseVehiclePossession.delete',
      'core/food-safety/food-lots.service.ts goesInto foodLotInput.findMany',
      'core/food-safety/food-lots.service.ts balanceOf foodLot.findUniqueOrThrow',
      'core/food-safety/food-lots.service.ts balanceOf foodLotOutput.aggregate',
      'core/food-safety/food-lots.service.ts balanceOf foodLotInput.aggregate',
      'core/food-safety/food-lots.service.ts balanceOf foodLotInput.count',
      'core/food-safety/food-lots.service.ts balanceOf foodNonConformity.count',
      'core/food-safety/food-lots.service.ts traceOf foodLot.findUniqueOrThrow',
      'core/food-safety/food-lots.service.ts traceOf foodLotInput.findMany x2',
      'core/food-safety/food-lots.service.ts traceOf foodLotOutput.findMany',
      'core/food-safety/food-readings.service.ts limitsAt foodControlPointEvent.findFirst',
      'core/food-safety/food-recalls.service.ts addLots foodRecallLot.findMany',
      'core/food-safety/food-recalls.service.ts voidRecallRow foodRecallLot.update',
      'core/food-safety/food-recalls.service.ts voidRecallRow foodRecallNotice.update',
      'core/food-safety/food-recalls.service.ts voidRecallRow foodRecallAuthority.update',
      'core/food-safety/food-recalls.service.ts recipientsOf foodRecallLot.findMany',
      'core/food-safety/food-recalls.service.ts recipientsOf foodLotOutput.findMany',
      'core/food-safety/food-recalls.service.ts recipientsOf foodRecallNotice.findMany',
      'core/food-safety/food-safety.service.ts syncPlanDeadline complianceDeadline.findUnique',
      'core/food-safety/food-safety.service.ts syncPlanDeadline complianceDeadline.update',
      'core/land/field-book-link.ts registryChecks fieldOperator.findMany',
      'core/land/field-book-link.ts registryChecks fieldEquipment.findMany',
      'core/outbox/member-import.handler.ts send memberImportCompany.findUnique',
      'core/pac/pac-anomaly.service.ts syncDeadline pacAnomalyCase.findUniqueOrThrow',
      'core/pac/pac-anomaly.service.ts linkEvidence pacAnomalyEvidence.findUnique',
      'core/pac/pac-checklist.service.ts syncItemDeadline pacChecklistItem.findUniqueOrThrow',
      'core/pac/pac-checklist.service.ts itemsInStep complianceDeadline.findMany',
      'core/pac/pac-controls.service.ts syncActionDeadline pacCorrectiveAction.findUniqueOrThrow',
      'core/pac/pac-controls.service.ts cancelCheck pacNonconformity.update',
      'core/pac/pac-review.ts syncReview pacChecklistItem.findUniqueOrThrow',
      'core/pac/pac-review.ts syncReview pacChecklistItem.update x2',
      'core/pac/pac-review.ts syncReview pacCheck.findFirst',
      'core/practice/document-checklist.ts setAttachmentExpectedKey practiceAttachment.update',
      'core/practice/document-checklist.ts rejectAttachment practiceAttachment.update',
      'core/practice/document-request.ts markFulfilled documentRequest.updateMany',
      'core/practice/document-request.ts markFulfilled practiceAttachment.update',
      'core/sector/sector-records.service.ts reviewStep sectorRecord.updateMany',
      'core/sector/sector-records.service.ts syncDeadline complianceDeadline.findUnique',
      'core/sector/sector-records.service.ts syncDeadline complianceDeadline.delete',
      'core/sector/sector-records.service.ts syncDeadline complianceReminder.deleteMany',
      'core/sector/sector-records.service.ts syncDeadline complianceDeadline.update',
      'core/upload-links/upload-link.service.ts receive uploadLink.updateMany',
      'core/upload-links/upload-link.service.ts receive companyDocument.update',
      'core/waste/waste-deadlines.ts syncLinked complianceDeadline.findUnique',
      'core/waste/waste-deadlines.ts syncLinked complianceDeadline.update x2',
      'core/waste/waste-register.service.ts nextNumber raw',
      'core/waste/waste-register.service.ts nextNumber wasteRegisterEntry.aggregate',
      'core/waste/waste-stock.ts refreshSite wasteSite.findUniqueOrThrow',
      'core/winery/winery-operations.service.ts voidOperation foodLot.findUnique',
      'ai/perception/jobs/jobs.service.ts findJob perceptionJob.findFirst',
      'core/excise/perception/shadow.ts recordShadow exciseInvoiceShadow.upsert',
      'core/field-book/perception/register.ts productsById plantProduct.findMany',
    ],
  },
  {
    why: 'The rows of the person who is signing in or acting (or of a code only they have): by person, in every company.',
    calls: [
      'core/authz/platform.ts resolvePlatformPerson user.findUnique',
      'core/calls/grant-report.service.ts createReportDossier user.findUnique',
      'core/email-intake/email-intake.service.ts principalOf user.findUnique',
      'core/email-intake/email-intake.service.ts receive emailIntake.findUnique',
      'core/email-intake/email-intake.service.ts receive user.findMany',
      'core/email-intake/email-intake.service.ts receive membership.findMany',
      'core/email-intake/email-intake.service.ts pending emailIntake.findMany',
      'core/email-intake/email-intake.service.ts pendingOf emailIntake.findFirst',
      'core/excise/excise-declarations.service.ts approverLabel user.findUnique',
      'core/food-safety/food-safety-dossier.service.ts createFoodDossier user.findUnique',
      'core/identity/second-factor.service.ts lock raw',
      'core/identity/second-factor.service.ts view platformSecondFactor.findUnique',
      'core/identity/second-factor.service.ts view platformRecoveryCode.count',
      'core/identity/second-factor.service.ts setup platformSecondFactor.upsert',
      'core/identity/second-factor.service.ts activate platformSecondFactor.update',
      'core/identity/second-factor.service.ts verify platformSecondFactor.update x3',
      'core/identity/second-factor.service.ts verify platformRecoveryCode.updateMany',
      'core/identity/second-factor.service.ts verify platformRecoveryCode.count',
      'core/identity/second-factor.service.ts newRecoveryCodes platformRecoveryCode.deleteMany',
      'core/identity/second-factor.service.ts reset platformSecondFactor.deleteMany',
      'core/identity/second-factor.service.ts reset platformRecoveryCode.deleteMany',
      'core/identity/channel-link.service.ts targetsOf user.findMany',
      'core/identity/channel-link.service.ts targetsOf invitation.findMany',
      'core/identity/channel-link.service.ts verify raw',
      'core/identity/channel-link.service.ts verify user.findUnique',
      'core/identity/channel-link.service.ts link invitation.findMany',
      'core/identity/channel-link.service.ts link membership.findMany',
      'core/identity/chat-invite.service.ts acceptInvite invitation.findFirst',
      'core/identity/chat-invite.service.ts linkOwn raw',
      'core/identity/chat-invite.service.ts linkOwn user.findFirst',
      'core/identity/chat-invite.service.ts linkOwn membership.findMany',
      'core/identity/chat-invite.service.ts result membership.findMany',
      'core/identity/login.service.ts isDemoAccount user.findUnique',
      'core/identity/login.service.ts accountFor user.findMany',
      'core/identity/login.service.ts openSession user.findFirst',
      'core/identity/login.service.ts openSession user.update',
      'core/identity/login.service.ts openSession membership.findMany',
      'core/identity/login.service.ts openInvitation invitation.findUnique',
      'core/identity/login.service.ts profile user.findUniqueOrThrow',
      'core/identity/login.service.ts profile membership.findMany',
      'core/identity/login.service.ts acceptInvitationIn invitation.updateMany',
      'core/identity/login.service.ts acceptInvitationIn user.findMany',
      'core/identity/login.service.ts acceptInvitationIn invitation.update',
      'core/identity/revocation.service.ts auditEverywhere membership.findMany',
      'core/identity/revocation.service.ts revokeAllSessions user.updateMany',
      'core/identity/revocation.service.ts setUserStatus user.updateMany',
      'core/notifications/notice-channel.ts getNoticeChannel user.findUnique',
      'core/notifications/notice-channel.ts setNoticeChannel user.findUnique',
      'core/notifications/notice-channel.ts setNoticeChannel user.update',
      'core/pac/pac-dossier.service.ts createDossier user.findUnique',
      'core/pac/pac-package.service.ts preparePackage user.findUnique',
      'core/upload-links/upload-link.service.ts makerOf user.findUnique',
      'core/upload-links/upload-link.service.ts notify user.findUnique',
      'core/waste/waste-export.service.ts createWasteDossier user.findUnique',
      'core/winery/winery-dossier.service.ts createWineDossier user.findUnique',
    ],
  },
  {
    why: 'The names of the people written on rows already read for the company.',
    calls: [
      'core/calls/grant-application.service.ts viewOf user.findMany',
      'core/excise/excise-rate-tables.service.ts emailsOf user.findMany',
      'core/food-safety/food-lots.service.ts peopleOf user.findMany',
      'core/food-safety/food-readings.service.ts peopleOf user.findMany',
      'core/land/crop-plan.ts approvers user.findMany',
      'core/pac/pac-anomaly.service.ts listCases user.findMany',
      'core/pac/pac-controls.service.ts getControls user.findMany',
      'core/pac/pac-request.service.ts listRequests user.findMany',
      'core/pac/pac-rules.service.ts emailsOf user.findMany',
      'core/sector/sector-records.service.ts labelsOf user.findMany',
      'core/waste/waste.service.ts emailsOf user.findMany',
    ],
  },
  {
    why: 'Work of the server for every company (or for the ones a call is for): nobody asks for it from a page.',
    calls: [
      'core/calls/call-company.service.ts audienceOf tenant.findMany',
      'core/calls/call-company.service.ts notifyCompatibleCompanies grantCall.findUniqueOrThrow',
      'core/demo/demo-access.ts demoOrg tenant.findFirst',
      'core/demo/demo-access.ts demoOrg tenant.update',
      'core/demo/demo-access.ts demoOrg user.findFirst',
      'core/demo/demo-access.ts expireDemoAccounts tenant.findFirst',
      'core/email-intake/email-intake.service.ts expire emailIntake.findMany',
      'core/email-intake/email-intake.service.ts expire emailIntake.updateMany',
      'core/network/member-import.ts runMemberImport outboxMessage.aggregate',
      'core/notifications/notification-log.service.ts deleteNotificationLogBefore notificationLog.deleteMany',
      'core/pac/pac-checklist.service.ts syncAllChecklists pacCampaign.findMany',
      'core/scheduler/scheduler.service.ts tick tenant.findMany',
      'core/tenant/tenant.store.ts getAllTenants tenant.findMany',
      'data/repositories/tenant.repository.ts listTenants tenant.findMany',
      'ai/perception/jobs/retention.ts deleteExpiredMedia perceptionMedia.findMany',
      'core/excise/perception/shadow.ts shadowReport exciseInvoiceShadow.findMany',
    ],
  },
  {
    why: 'The console of the platform: only a platform administrator gets there.',
    calls: [
      'core/pac/pac-interventions.ts updatePlatformIntervention pacIntervention.update',
      'core/pac/pac-interventions.ts archivePlatformIntervention pacIntervention.update',
      'core/pac/pac-rules.service.ts lockRule raw',
      'core/usage/usage-quotas.ts platformStorage practiceAttachment.groupBy',
      'core/usage/usage-quotas.ts platformStorage companyDocumentVersion.groupBy',
      'core/usage/usage-quotas.ts platformStorage sectorRecordAttachment.groupBy',
      'core/usage/usage-quotas.ts platformStorage tenant.findMany',
      'core/usage/usage.service.ts platformUsage usageEvent.groupBy',
      'core/usage/usage.service.ts platformUsage usageEvent.findMany',
      'core/usage/usage.service.ts reverseUsageEvent usageEvent.findUnique',
    ],
  },
  {
    why: 'Looks outside the company on purpose, and says nothing it should not: a person invited by email, the companies of an import, the name of an organization, a link or code that opens itself.',
    calls: [
      'core/delegation/delegation.service.ts issueGrant user.findFirst',
      'core/network/member-import.ts check tenant.findMany',
      'core/network/member-import.ts check raw',
      'core/network/network-stats.service.ts networkStats tenant.findUnique',
      'core/network/network.service.ts requireNetwork tenant.findUnique',
      'core/outbox/pac-anomaly.handler.ts orgName tenant.findUnique',
      'core/outbox/pac-request.handler.ts orgName tenant.findUnique',
      'core/tenant/tenant.invite.store.ts getTenantIdByInvite inviteCode.findUnique',
      'core/upload-links/upload-link.service.ts usable uploadLink.findUnique',
    ],
  },
  {
    why: 'Reads no row of anybody: a check of the connection, a lock on a name.',
    calls: [
      'devtools/db.prismaCheck.ts prismaRawCheck raw',
      'runtime/runtime.db.health.ts checkDatabaseHealth raw',
      'core/excise/excise-rate-tables.service.ts lockQuarter raw',
      'core/field-book/official-catalog.ts commitOfficialImport raw',
      'data/db/db.health.ts checkDatabaseConnection raw',
      'devtools/db/prisma.verify.ts verifyPrismaConnection raw',
    ],
  },
];

function toReview() {
  const { calls, found } = scanProgram(ROOT);
  const count = new Map<string, number>();
  for (const f of found) {
    const [file, , what] = f.key.split(' ') as [string, string, string];
    if (what.split('.')[0] in COMMON_TABLES || COMMON_FILES.some((c) => c.test(file))) continue;
    count.set(f.key, (count.get(f.key) ?? 0) + 1);
  }
  return { calls, keys: [...count].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).sort() };
}

describe('whose the rows are (A2-4)', () => {
  it('is said by every call to the database, or written here with the reason', () => {
    const { calls, keys } = toReview();
    expect(calls).toBeGreaterThan(1300);
    expect(keys).toEqual(REVIEWED.flatMap((r) => r.calls).sort());
  });

  it('knows a call without its filter from one that has it', () => {
    const models = modelNames(ROOT);
    const flagged = (body: string) =>
      scanSource('x.ts', `async function f(db, actor, id, orgId) { ${body} }`, models).found.length;
    // Without: by id alone, by a name, without a filter, in SQL.
    expect(flagged('return db.practice.findUnique({ where: { id } });')).toBe(1);
    expect(flagged('return db.practice.findMany({ where: { name: actor.name } });')).toBe(1);
    expect(flagged('return db.practice.findMany();')).toBe(1);
    expect(flagged('await db.practice.update({ where: { id }, data: { tenantId: orgId } });')).toBe(
      1,
    );
    expect(flagged('return db.$queryRaw`SELECT * FROM practice WHERE id = ${id}`;')).toBe(1);
    // With: in the filter, in a variable, through the parent, after the check, from a found row.
    expect(flagged('return db.practice.findFirst({ where: { id, tenantId: orgId } });')).toBe(0);
    expect(
      flagged('const where = { id, tenantId: orgId }; return db.practice.findFirst({ where });'),
    ).toBe(0);
    expect(
      flagged(
        'return db.practiceAttachment.findFirst({ where: { practice: { tenantId: orgId } } });',
      ),
    ).toBe(0);
    expect(
      flagged('await owned(db, actor, id); await db.practice.update({ where: { id }, data: {} });'),
    ).toBe(0);
    // A check of another id does not count, nor one that comes later.
    expect(
      flagged('await owned(db, actor, 1); await db.practice.update({ where: { id }, data: {} });'),
    ).toBe(1);
    expect(
      flagged('await db.practice.update({ where: { id }, data: {} }); await owned(db, actor, id);'),
    ).toBe(1);
  });
});
