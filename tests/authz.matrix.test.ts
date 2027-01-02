/**
 * Expected permissions per role, declared here independently of src/core/authz/permissions.ts:
 * an accidental change to the catalog fails this test. Rules still to be decided stay as todo
 * (docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md, §3.3-§3.5).
 */
import { describe, expect, it } from 'vitest';

import {
  authorize,
  can,
  PermissionDeniedError,
  scopedUserId,
} from '../src/core/authz/authorization.service.js';
import {
  PERMISSIONS,
  type ExportPermission,
  type Permission,
  type SectorPermission,
} from '../src/core/authz/permissions.js';

import type { UserRole } from '@prisma/client';

type Expected = 'tenant' | 'own' | 'denied';

// Functions of a sector: staff read and change the whole register, members only their entries.
const SECTOR_FUNCTIONS = [
  'risk_assessment',
  'field_book',
  'cap_file',
  'farm_fuel',
  'organic_certification',
  'training_safety',
  'trade_licenses',
  // Fase 3A: «Terreni». In the catalog like the registers; the land routes also require the
  // organization-wide scope to change it, so a member only reads (tests/land-3a.test.ts).
  'land',
  // Fase 5A: «Campagne PAC», a page of its own like «Terreni»: a member only reads
  // (tests/pac-campaign-5a.test.ts).
  'pac_campaign',
  'grants',
  'business_startup',
  'waste_records',
  // Fase 7C-1: «HACCP e autocontrollo», a page of its own: a member only reads.
  'food_safety',
  // Fase 7D-1: «Cantina e registri vitivinicoli», a page of its own: a member only reads.
  'winery',
  // Fase ART-A1-2b: «Rimborso accise», a page of its own: a member only reads.
  'excise_refund',
] as const;
const SECTOR_EXPECTED = Object.fromEntries(
  SECTOR_FUNCTIONS.flatMap((f) =>
    (['read', 'manage'] as const).map((op) => [
      `${f}.${op}`,
      { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
    ]),
  ),
) as Record<SectorPermission, Record<UserRole, Expected>>;
// A4-2: exporting apart from reading. Members take out the entries they wrote, never the files of
// the whole company; «Terreni» and the CAP campaigns have no permission of this kind.
const EXPORTS_EXPECTED = Object.fromEntries(
  [
    ...SECTOR_FUNCTIONS.slice(0, 7).map((f) => [f, 'own'] as const),
    ['grants', 'own'] as const,
    ...(['waste_records', 'food_safety', 'winery', 'excise_refund'] as const).map(
      (f) => [f, 'denied'] as const,
    ),
  ].map(([f, member]) => [`${f}.export`, { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: member }]),
) as Record<ExportPermission, Record<UserRole, Expected>>;

const EXPECTED: Record<Permission, Record<UserRole, Expected>> = {
  ...SECTOR_EXPECTED,
  ...EXPORTS_EXPECTED,
  'practice.create': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'practice.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'practice.export': { ADMIN: 'tenant', OPERATOR: 'own', MEMBER: 'own' },
  'practice.transition': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'practice.delete': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'attachment.create': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'attachment.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'attachment.validate': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'document.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'document.create': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'document.validate': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'document.manage': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'document.confidential': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'document.export': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'ai.execute': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'ai.traces.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'compliance.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'compliance.manage': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'audit.read': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'members.read': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'members.manage': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'organization.manage': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'assistance.request': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  'assistance.manage': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'practice.assign': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  // Fase 2B: comments (members on their own practices), notes, cancellation and priority.
  'practice.comment': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'own' },
  'practice.note': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'practice.cancel': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'practice.prioritize': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'network.manage': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'network.stats': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'memberships.manage': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'grant.issue': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'grant.beneficiaries': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
  'grant.use': { ADMIN: 'own', OPERATOR: 'own', MEMBER: 'own' },
  // Fase 2D: staff of a network write; everyone of a company reads, staff answer.
  'communications.send': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  'communications.read': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'tenant' },
  'communications.reply': { ADMIN: 'tenant', OPERATOR: 'tenant', MEMBER: 'denied' },
  // Fase 4B: operators review the field book only when an administrator allows it.
  'field_book.review': { ADMIN: 'tenant', OPERATOR: 'own', MEMBER: 'denied' },
  // Fase ART-A4a: only administrators approve the excise declaration.
  'excise_refund.approve': { ADMIN: 'tenant', OPERATOR: 'denied', MEMBER: 'denied' },
};

const ROLES: UserRole[] = ['ADMIN', 'OPERATOR', 'MEMBER'];
const principal = (role: UserRole) => ({
  tenantId: 't-1',
  userId: 'u-1',
  role,
  customPermissions: null,
});

describe('permission matrix', () => {
  it('declares an expectation for every permission of the catalog', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...PERMISSIONS].sort());
  });

  for (const permission of PERMISSIONS) {
    for (const role of ROLES) {
      const expected = EXPECTED[permission][role];
      it(`${role} → ${permission}: ${expected}`, () => {
        if (expected === 'denied') {
          expect(can(role, permission)).toBe(false);
          expect(() => authorize(principal(role), permission)).toThrow(PermissionDeniedError);
          return;
        }
        expect(can(role, permission)).toBe(true);
        const grant = authorize(principal(role), permission);
        expect(grant.scope).toBe(expected);
        // Own grants always filter by the caller, whatever the request asks for.
        expect(scopedUserId(grant, 'u-other')).toBe(expected === 'own' ? 'u-1' : 'u-other');
      });
    }
  }

  it('denies with a message the chat channels turn into the Italian reply', () => {
    expect(() => authorize(principal('MEMBER'), 'practice.transition')).toThrow(
      /^PERMISSION_DENIED/,
    );
  });

  // Decisions still open: the expectations above describe today's behaviour for these cases.
  // C2 is decided and covered by tests/mf2b.chat-view.test.ts.
  it.todo('C3: deletion only by ORG_ADMIN, with confirmation, per rules R1-R13 (§3.5)');
  // D5 (approved): an ADMIN can widen the export of an OPERATOR, and nothing else.
  it('widens only the grantable scopes, only for the allowed roles', () => {
    const extra = (role: UserRole, extraPermissions: string[]) => ({
      ...principal(role),
      extraPermissions,
    });
    expect(authorize(extra('OPERATOR', ['practice.export:tenant']), 'practice.export').scope).toBe(
      'tenant',
    );
    expect(authorize(extra('MEMBER', ['practice.export:tenant']), 'practice.export').scope).toBe(
      'own',
    );
    expect(authorize(extra('OPERATOR', ['practice.delete:tenant']), 'practice.delete').scope).toBe(
      'own',
    );
    expect(() => authorize(extra('MEMBER', ['audit.read:tenant']), 'audit.read')).toThrow(
      /PERMISSION_DENIED/,
    );
  });
});
