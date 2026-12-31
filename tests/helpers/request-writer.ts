/**
 * A2: writes the smallest request a route accepts, from what its own checks ask for. The checks
 * are Zod schemas: each problem they find says where and what, so an empty request is completed one
 * answer at a time. A new route needs nothing here, unless its rules go beyond the schema.
 */
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

type Problem = {
  code?: string;
  path?: PropertyKey[];
  expected?: string;
  format?: string;
  values?: unknown[];
  minimum?: number;
  origin?: string;
  errors?: Problem[][];
};
export type Ids = (field: string) => string | undefined;

let heard: Problem[] | null = null;

/** Listens to every check of the server; the messages stay the ones of the server. */
export function listenToChecks(): void {
  z.config({
    customError: (problem) => {
      heard?.push(problem as Problem);
      return undefined;
    },
  });
}

/** Numbers people may also write as a text. */
const NUMBER = /(quantity|liters|amount|value|km|reading|area)$/i;
const DATE = /([a-z]On|[dD]ate|^from|^to|From|To|[dD]ay|[uU]ntil)$/;

function guess(field: string, problem: Problem, ids: Ids): unknown {
  if (problem.values?.length) return problem.values[0];
  if (problem.expected === 'array') return [];
  if (problem.format === 'uuid' || /Ids?$/.test(field)) return ids(field) ?? randomUUID();
  if (problem.format === 'email') return `prova-${randomUUID()}@a2.local`;
  if (problem.format === 'datetime') return '2026-06-02T10:00:00.000Z';
  if (field === 'contentBase64') return 'JVBERi0xLjQK';
  if (field === 'fileName') return 'prova.pdf';
  if (/quarter$/i.test(field)) return '2026-Q1';
  if (/^year$/i.test(field)) return 2026;
  switch (problem.expected) {
    case 'boolean':
      return true;
    case 'number':
    case 'int':
      return /year$/i.test(field) ? 2026 : 1;
    case 'object':
    case 'record':
      return {};
  }
  if (NUMBER.test(field)) return problem.expected === 'string' ? '1' : 1;
  if (DATE.test(field)) return '2026-06-02';
  return 'Prova';
}

/** Puts right one problem; false when it does not know how. */
function mend(request: Record<string, unknown>, problem: Problem, ids: Ids): boolean {
  const path = (problem.path ?? []).map(String);
  if (problem.code === 'invalid_union') {
    const first = problem.errors?.[0]?.[0];
    return first ? mend(request, { ...first, path: [...path, ...(first.path ?? [])] }, ids) : false;
  }
  const field = path.at(-1);
  if (field === undefined) return false;
  let at: Record<string, unknown> = request;
  for (const step of path.slice(0, -1)) {
    if (typeof at[step] !== 'object' || at[step] === null) at[step] = {};
    at = at[step] as Record<string, unknown>;
  }
  const named = /^\d+$/.test(field) ? (path.at(-2) ?? field) : field;
  if (problem.code === 'too_small' && problem.origin === 'array') {
    at[field] = [undefined];
    const inside = { path: [...path, '0'], expected: 'string' };
    // What the array holds is said by the next answer; the ids are known by the name.
    if (/Ids$/.test(named)) return mend(request, { ...inside, format: 'uuid' }, ids);
    at[field] = [{}];
    return true;
  }
  if (problem.code === 'too_small' && problem.origin !== 'string') {
    at[field] = problem.minimum ?? 1;
    return true;
  }
  at[field] = guess(named, problem, ids);
  return true;
}

/** Sends a request, completing it until the checks of the route have nothing to say. */
export async function sendComplete<T>(
  send: (request: Record<string, unknown>) => Promise<T>,
  ids: Ids,
  start: Record<string, unknown> = {},
): Promise<{ answer: T; request: Record<string, unknown> }> {
  // «@»: an id of who sends the request, by the name of the field.
  const request = Object.fromEntries(
    Object.entries(structuredClone(start)).map(([k, v]) => [k, v === '@' ? ids(k) : v]),
  );
  for (let turn = 0; ; turn += 1) {
    heard = [];
    const answer = await send(request);
    const problems = heard;
    heard = null;
    const before = JSON.stringify(request);
    for (const problem of problems) mend(request, problem, ids);
    if (turn === 12 || JSON.stringify(request) === before) return { answer, request };
  }
}
