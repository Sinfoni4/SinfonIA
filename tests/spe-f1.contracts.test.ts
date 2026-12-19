/**
 * SPE F1a: the contracts of the perception engine. A field read without evidence, a float amount
 * where a decimal string is due, a reversed audio stretch or an unknown schema name are refused.
 * Dato di prova.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CheckResult,
  Draft,
  Evidence,
  fieldValue,
  PerceptionJob,
  ReadTrace,
} from '../src/ai/perception/drafts/contracts.js';

const HASH = 'a'.repeat(64);

const job = {
  id: 'job-1',
  orgId: 'org-1',
  createdBy: 'user-1',
  channel: 'web',
  schemaId: 'artigianato.fuel_invoice.v1',
  media: [
    {
      id: 'm-1',
      kind: 'pdf',
      role: 'invoice',
      contentHash: HASH,
      pages: 2,
      storageKey: 'org-1/x.pdf',
    },
  ],
  capturedAt: '2026-12-19T10:00:00+01:00',
  status: 'queued',
  mode: 'local_only',
};

const Liters = fieldValue(z.string().regex(/^-?\d+(\.\d+)?$/));

describe('a perception job', () => {
  it('is accepted as the API will send it', () => {
    expect(PerceptionJob.parse(job)).toMatchObject({ id: 'job-1', mode: 'local_only' });
  });

  it('refuses a job without media, an unknown schema name or an unknown field', () => {
    expect(PerceptionJob.safeParse({ ...job, media: [] }).success).toBe(false);
    expect(PerceptionJob.safeParse({ ...job, schemaId: 'fuel invoice' }).success).toBe(false);
    expect(PerceptionJob.safeParse({ ...job, extra: 1 }).success).toBe(false);
    expect(
      PerceptionJob.safeParse({ ...job, media: [{ ...job.media[0], contentHash: 'abc' }] }).success,
    ).toBe(false);
  });
});

describe('a field of a draft', () => {
  const evidence = { mediaId: 'm-1', page: 2, line: 14, text: 'GASOLIO del 01.07.2026 … 412,30' };

  it('carries its value with the evidence it was read from', () => {
    const field = {
      value: '412.30',
      confidence: null,
      source: 'layout_rule',
      evidence: [evidence],
    };
    expect(Liters.parse(field)).toEqual(field);
  });

  it('may stay null, and then needs no evidence', () => {
    expect(
      Liters.safeParse({ value: null, confidence: null, source: 'ocr_rule', evidence: [] }).success,
    ).toBe(true);
  });

  it('refuses a value read without evidence, unless a person wrote it', () => {
    const read = { value: '412.30', confidence: 0.9, source: 'llm_copy', evidence: [] };
    expect(Liters.safeParse(read).success).toBe(false);
    expect(Liters.safeParse({ ...read, source: 'user' }).success).toBe(true);
  });

  it('refuses a float where a decimal string is due', () => {
    expect(
      Liters.safeParse({ value: 412.3, confidence: null, source: 'xml', evidence: [evidence] })
        .success,
    ).toBe(false);
  });

  it('keeps the evidence within its limits', () => {
    expect(Evidence.safeParse({ mediaId: 'm-1', text: 'x'.repeat(301) }).success).toBe(false);
    expect(
      Evidence.safeParse({ mediaId: 'a-1', audio: { fromMs: 5000, toMs: 1000 } }).success,
    ).toBe(false);
    expect(
      Evidence.safeParse({ mediaId: 'p-1', box: { x: 0.1, y: 0.2, width: 1.2, height: 0.1 } })
        .success,
    ).toBe(false);
  });
});

describe('reads, checks and drafts', () => {
  const read = {
    mediaId: 'm-1',
    path: 'pdf_image',
    readBy: 'tesseract',
    reason: 'cloud_ocr_disabled_org',
    pages: 2,
    durationMs: 1400,
  };
  const check = {
    code: 'LINE_MATH',
    severity: 'BLOCKING',
    message: 'Riga 3: i conti non tornano.',
    ref: 'l-3',
    acceptable: true,
    accepted: null,
  };

  it('accepts a read with its reason and a check like those of the invoices', () => {
    expect(ReadTrace.parse(read).reason).toBe('cloud_ocr_disabled_org');
    expect(CheckResult.parse(check).code).toBe('LINE_MATH');
    expect(ReadTrace.safeParse({ ...read, reason: '' }).success).toBe(false);
    expect(CheckResult.safeParse({ ...check, code: 'line math' }).success).toBe(false);
  });

  it('accepts a draft waiting for review', () => {
    const draft = {
      id: 'd-1',
      jobId: 'job-1',
      orgId: 'org-1',
      schemaId: 'artigianato.fuel_invoice.v1',
      schemaVersion: '1',
      reads: [read],
      data: {},
      checks: [check],
      clarifications: [],
      conflicts: [],
      reviewPolicy: 'always',
      status: 'ready_for_review',
    };
    expect(Draft.parse(draft).status).toBe('ready_for_review');
    expect(Draft.safeParse({ ...draft, reviewPolicy: 'never' }).success).toBe(false);
  });
});
