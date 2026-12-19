/**
 * SPE F1b: the states of jobs and drafts are kept by the database. Every pair of states is tried on
 * the trigger and compared with src/ai/perception/states.ts, so the two lists cannot drift apart;
 * a job or a draft starts where it must, keeps its organization, and a media, a read or a draft
 * can never point to a job of another organization. Dato di prova.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PerceptionError } from '../src/ai/perception/errors.js';
import { moveDraft, moveJob } from '../src/ai/perception/jobs/jobs.service.js';
import {
  canMoveDraft,
  canMoveJob,
  DRAFT_INITIAL,
  DRAFT_TRANSITIONS,
  JOB_INITIAL,
  JOB_TRANSITIONS,
} from '../src/ai/perception/states.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';

import type { PerceptionDraftStatus, PerceptionJobStatus, PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const HASH = (n: number) => n.toString(16).padStart(64, '0');
// Refused by the trigger, or before it by the privileges of the application role (scripts/db/roles.ts,
// applied in CI).
const REFUSED_UPDATE = /updates are not allowed|permission denied/;

/** The shortest way from the first state to each state, along the allowed passages. */
function paths<S extends string>(initial: S, transitions: Readonly<Record<S, readonly S[]>>) {
  const way = new Map<S, S[]>([[initial, []]]);
  const queue: S[] = [initial];
  while (queue.length) {
    const from = queue.shift()!;
    for (const to of transitions[from]) {
      if (!way.has(to)) {
        way.set(to, [...way.get(from)!, to]);
        queue.push(to);
      }
    }
  }
  return way;
}

describe('the lists of passages', () => {
  it('reach every state from the first one, and end only in final states', () => {
    expect(paths(JOB_INITIAL, JOB_TRANSITIONS).size).toBe(Object.keys(JOB_TRANSITIONS).length);
    expect(paths(DRAFT_INITIAL, DRAFT_TRANSITIONS).size).toBe(
      Object.keys(DRAFT_TRANSITIONS).length,
    );
    const finals = Object.entries(DRAFT_TRANSITIONS)
      .filter(([, next]) => next.length === 0)
      .map(([s]) => s);
    expect(finals.sort()).toEqual(['COMPLETED', 'EXPIRED', 'REJECTED']);
    expect(canMoveDraft('VALIDATING', 'AUTO_APPROVED')).toBe(true);
    expect(canMoveDraft('EXTRACTED', 'APPROVED')).toBe(false);
    expect(canMoveJob('READ', 'PROCESSING')).toBe(false);
  });
});

describe.runIf(Boolean(DATABASE_URL))('the states in the database (SPE F1b)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  const org = { a: '', b: '' };
  let seq = 0;

  const newJob = (orgId = org.a) =>
    prisma.perceptionJob.create({
      data: { orgId, channel: 'API', mode: 'LOCAL_ONLY', capturedAt: new Date() },
    });
  const newDraft = async (orgId = org.a) => {
    const job = await newJob(orgId);
    return prisma.perceptionDraft.create({
      data: { jobId: job.id, orgId, schemaId: 'prova.documento.v1', schemaVersion: '1' },
    });
  };
  /** Whether the database lets a row go from its state to `to`. */
  const tries = async (table: 'perception_job' | 'perception_draft', id: string, to: string) => {
    const type = table === 'perception_job' ? 'PerceptionJobStatus' : 'PerceptionDraftStatus';
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "${table}" SET status = $1::"${type}" WHERE id = $2::uuid`,
        to,
        id,
      );
      return true;
    } catch {
      return false;
    }
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    org.a = (await tenants.createTenant({ name: `Percezione A ${run} (dato di prova)` })).id;
    org.b = (await tenants.createTenant({ name: `Percezione B ${run} (dato di prova)` })).id;
  });

  afterAll(async () => {
    // The organizations stay: the activity log they wrote is immutable; their jobs go with them.
    await prisma?.perceptionJob.deleteMany({ where: { orgId: { in: [org.a, org.b] } } });
    await prisma?.$disconnect();
  });

  it('allows exactly the passages of a job that the code allows', async () => {
    const way = paths(JOB_INITIAL, JOB_TRANSITIONS);
    const states = Object.keys(JOB_TRANSITIONS) as PerceptionJobStatus[];
    const differences: string[] = [];
    for (const from of states) {
      for (const to of states.filter((s) => s !== from)) {
        const job = await newJob();
        for (const step of way.get(from)!) {
          expect(await tries('perception_job', job.id, step)).toBe(true);
        }
        const db = await tries('perception_job', job.id, to);
        if (db !== canMoveJob(from, to)) differences.push(`${from}>${to}: db ${db}`);
      }
    }
    expect(differences).toEqual([]);
  });

  it('allows exactly the passages of a draft that the code allows', async () => {
    const way = paths(DRAFT_INITIAL, DRAFT_TRANSITIONS);
    const states = Object.keys(DRAFT_TRANSITIONS) as PerceptionDraftStatus[];
    const differences: string[] = [];
    for (const from of states) {
      for (const to of states.filter((s) => s !== from)) {
        const draft = await newDraft();
        for (const step of way.get(from)!) {
          expect(await tries('perception_draft', draft.id, step)).toBe(true);
        }
        const db = await tries('perception_draft', draft.id, to);
        if (db !== canMoveDraft(from, to)) differences.push(`${from}>${to}: db ${db}`);
      }
    }
    expect(differences).toEqual([]);
  }, 60_000);

  it('starts a job queued and a draft extracted, and keeps their organization', async () => {
    await expect(
      prisma.perceptionJob.create({
        data: {
          orgId: org.a,
          channel: 'API',
          mode: 'LOCAL_ONLY',
          capturedAt: new Date(),
          status: 'READ',
        },
      }),
    ).rejects.toThrow(/starts QUEUED/);
    const job = await newJob();
    await expect(
      prisma.perceptionDraft.create({
        data: {
          jobId: job.id,
          orgId: org.a,
          schemaId: 'prova.documento.v1',
          schemaVersion: '1',
          status: 'APPROVED',
        },
      }),
    ).rejects.toThrow(/starts EXTRACTED/);
    await expect(
      prisma.perceptionJob.update({ where: { id: job.id }, data: { orgId: org.b } }),
    ).rejects.toThrow();
  });

  it('never lets a file, a read or a draft point to a job of another organization', async () => {
    const job = await newJob(org.a);
    const media = (orgId: string) =>
      prisma.perceptionMedia.create({
        data: {
          jobId: job.id,
          orgId,
          kind: 'PDF',
          mimeType: 'application/pdf',
          fileName: 'prova.pdf',
          byteSize: 10,
          contentHash: HASH(++seq),
          storageKey: `${orgId}/prova.pdf`,
        },
      });
    await expect(media(org.b)).rejects.toThrow();
    const mine = await media(org.a);
    await expect(
      prisma.perceptionDraft.create({
        data: { jobId: job.id, orgId: org.b, schemaId: 'prova.documento.v1', schemaVersion: '1' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.perceptionRead.create({
        data: {
          jobId: job.id,
          mediaId: mine.id,
          orgId: org.b,
          path: 'pdf_text',
          readBy: 'text',
          reason: 'text_layer',
          pages: 1,
          durationMs: 5,
        },
      }),
    ).rejects.toThrow();
  });

  it('keeps reads, corrections and files as they were written', async () => {
    const draft = await newDraft();
    const media = await prisma.perceptionMedia.create({
      data: {
        jobId: draft.jobId,
        orgId: org.a,
        kind: 'IMAGE',
        mimeType: 'image/jpeg',
        fileName: 'foto.jpg',
        byteSize: 10,
        contentHash: HASH(++seq),
        storageKey: `${org.a}/foto.jpg`,
      },
    });
    const read = await prisma.perceptionRead.create({
      data: {
        jobId: draft.jobId,
        mediaId: media.id,
        orgId: org.a,
        path: 'photo',
        readBy: 'tesseract',
        reason: 'local_only',
        pages: 1,
        durationMs: 900,
      },
    });
    await expect(
      prisma.perceptionRead.update({ where: { id: read.id }, data: { reason: 'altro' } }),
    ).rejects.toThrow(REFUSED_UPDATE);
    const correction = await prisma.perceptionCorrection.create({
      data: { draftId: draft.id, orgId: org.a, field: 'liters', final: '41.2', source: 'user' },
    });
    await expect(
      prisma.perceptionCorrection.update({ where: { id: correction.id }, data: { reason: 'x' } }),
    ).rejects.toThrow(REFUSED_UPDATE);
    await expect(
      prisma.perceptionMedia.update({
        where: { id: media.id },
        data: { contentHash: HASH(++seq) },
      }),
    ).rejects.toThrow(/never changes/);
    // The date of deletion of a file may change (retention).
    await prisma.perceptionMedia.update({
      where: { id: media.id },
      data: { expiresAt: new Date() },
    });
  });

  it('refuses rows out of shape', async () => {
    const draft = await newDraft();
    const job = await newJob();
    const photo = await prisma.perceptionMedia.create({
      data: {
        jobId: draft.jobId,
        orgId: org.a,
        kind: 'AUDIO',
        mimeType: 'audio/ogg',
        fileName: 'nota.ogg',
        byteSize: 10,
        contentHash: HASH(++seq),
        storageKey: `${org.a}/nota.ogg`,
      },
    });
    const evidence = (audioFromMs: number, audioToMs: number) =>
      prisma.perceptionEvidence.create({
        data: {
          draftId: draft.id,
          orgId: org.a,
          field: 'x',
          mediaId: photo.id,
          audioFromMs,
          audioToMs,
        },
      });
    await expect(evidence(5000, 1000)).rejects.toThrow(/perception_evidence_audio/);
    await evidence(1000, 5000);
    await expect(
      prisma.perceptionCheck.create({
        data: {
          draftId: draft.id,
          orgId: org.a,
          code: 'line math',
          severity: 'BLOCKING',
          message: 'x',
          acceptable: true,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.perceptionCheck.create({
        data: {
          draftId: draft.id,
          orgId: org.a,
          code: 'LINE_MATH',
          severity: 'BLOCKING',
          message: 'x',
          acceptable: false,
          acceptedAt: new Date(),
          acceptedReason: 'va bene',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.perceptionMedia.create({
        data: {
          jobId: job.id,
          orgId: org.a,
          kind: 'PDF',
          mimeType: 'application/pdf',
          fileName: 'x.pdf',
          byteSize: 10,
          contentHash: 'non-un-hash',
          storageKey: 'x',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.perceptionJob.create({
        data: {
          orgId: org.a,
          channel: 'API',
          mode: 'LOCAL_ONLY',
          capturedAt: new Date(),
          schemaId: 'fattura carburante',
        },
      }),
    ).rejects.toThrow();
  });

  it('moves jobs and drafts one step at a time, with an audit event each', async () => {
    const draft = await newDraft();
    await moveJob(prisma, { orgId: org.a, id: draft.jobId, to: 'PROCESSING', userId: null });
    await moveDraft(prisma, { orgId: org.a, id: draft.id, to: 'VALIDATING', userId: null });
    const refused = await moveDraft(prisma, {
      orgId: org.a,
      id: draft.id,
      to: 'COMPLETED',
      userId: null,
    }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PerceptionError);
    expect(refused).toMatchObject({ code: 'PERCEPTION_INVALID_TRANSITION', statusCode: 409 });
    // Another organization does not find it.
    await expect(
      moveJob(prisma, { orgId: org.b, id: draft.jobId, to: 'READ', userId: null }),
    ).rejects.toMatchObject({ code: 'PERCEPTION_NOT_FOUND' });
    const events = await prisma.auditLog.findMany({
      where: { tenantId: org.a, eventType: { startsWith: 'perception.' } },
      select: { eventType: true, payload: true },
    });
    expect(events).toEqual(
      expect.arrayContaining([
        {
          eventType: 'perception.job.status',
          payload: { jobId: draft.jobId, from: 'QUEUED', to: 'PROCESSING' },
        },
        {
          eventType: 'perception.draft.status',
          payload: { draftId: draft.id, from: 'EXTRACTED', to: 'VALIDATING' },
        },
      ]),
    );
    expect(events.filter((e) => e.eventType.endsWith('.status'))).toHaveLength(2);
  });
});
