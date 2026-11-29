import type { PracticeExportFilter } from './practice.export.js';
import type { PracticeState } from '../types/workflow.types.js';

export type PracticeCommand =
  | { type: 'CREATE_PRACTICE'; payload: { name: string } }
  | { type: 'GET_PRACTICE_STATUS'; payload: { name: string } }
  | { type: 'DELETE_PRACTICE'; payload: { name: string } }
  | { type: 'LIST_PRACTICES'; payload: Record<string, never> }
  // AGX-12b: the documents of one's practices (all open ones, or the one named).
  | { type: 'LIST_PRACTICE_DOCUMENTS'; payload: { name: string | null } }
  | {
      type: 'EXPORT_PRACTICES';
      payload: { filter: PracticeExportFilter; send: boolean };
    }
  // Explicit requests on the whole organization (C2): the chat default view is the caller's own.
  | { type: 'LIST_ORG_PRACTICES'; payload: { page: number } }
  | { type: 'GET_ORG_PRACTICE_STATUS'; payload: { name: string } }
  | { type: 'TRANSITION_ORG_PRACTICE'; payload: { name: string; nextState: ChatTransition } }
  // Never parsed from text: sent by the chat after the person confirms a transition, asked by a
  // command on another person's practice (C2) or proposed by the AI (S02).
  | { type: 'CONFIRM_TRANSITION'; payload: { practiceId: string; nextState: PracticeState } }
  // Never parsed from text: sent by the chat after the person confirms a deletion (S05).
  | { type: 'CONFIRM_DELETE'; payload: { practiceId: string } }
  // Fase 2B: «annulla pratica <nome>: <motivo>»; the reason is required (null: asked for).
  | { type: 'CANCEL_PRACTICE'; payload: { name: string; reason: string | null } }
  // Never parsed from text: sent by the chat after the person confirms a cancellation.
  | { type: 'CONFIRM_CANCEL'; payload: { practiceId: string; reason: string } };

/** States a practice can be moved to with a chat command. */
export type ChatTransition = Extract<PracticeState, 'VALIDATED' | 'COMPLETED'>;

const DOCUMENTS = /^(?:i\s+miei\s+)?documenti(?:\s+(?:della\s+)?(?:pratica\s+)?(.+?))?[.!?]?$/i;
const ORG_LIST = /^(?:lista\s+)?pratiche\s+(?:dell['’]\s*)?azienda(?:\s+(\d{1,4}))?$/i;
const ORG_TRANSITIONS = [
  ['valida pratica azienda ', 'VALIDATED'],
  ['completa pratica azienda ', 'COMPLETED'],
] as const;

function extractAfterPrefix(trimmed: string, prefixLower: string): string | null {
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith(prefixLower)) return null;
  const name = trimmed.slice(prefixLower.length).trim();
  return name || null;
}

export function parsePracticeCommand(input: string): PracticeCommand | null {
  const trimmed = input.trim();

  // Organization forms first: «stato pratica azienda X» is not the practice named «azienda X».
  const orgList = ORG_LIST.exec(trimmed);
  if (orgList) {
    return { type: 'LIST_ORG_PRACTICES', payload: { page: Math.max(1, Number(orgList[1] ?? 1)) } };
  }
  const orgStatusName = extractAfterPrefix(trimmed, 'stato pratica azienda ');
  if (orgStatusName !== null) {
    return { type: 'GET_ORG_PRACTICE_STATUS', payload: { name: orgStatusName } };
  }
  for (const [prefix, nextState] of ORG_TRANSITIONS) {
    const name = extractAfterPrefix(trimmed, prefix);
    if (name !== null) return { type: 'TRANSITION_ORG_PRACTICE', payload: { name, nextState } };
  }

  // Fase 2B: «annulla pratica X: motivo» or «annulla pratica X perché motivo».
  const toCancel = extractAfterPrefix(trimmed, 'annulla pratica ');
  if (toCancel !== null) {
    const split = /^(.+?)\s*(?::|\s+perch[eé]\s+)\s*(.+)$/i.exec(toCancel);
    const name = (split?.[1] ?? toCancel).trim();
    const reason = split?.[2]?.trim() ?? '';
    return {
      type: 'CANCEL_PRACTICE',
      payload: { name, reason: reason.length >= 3 ? reason.slice(0, 500) : null },
    };
  }

  const createName = extractAfterPrefix(trimmed, 'crea pratica ');
  // "crea pratica per Mario Rossi" is natural language, not an exact command:
  // let the AI flow extract the name.
  if (createName !== null && !/^(per|di|del|della|dei|degli|delle|da|con)\b/i.test(createName)) {
    return { type: 'CREATE_PRACTICE', payload: { name: createName } };
  }

  const statusName = extractAfterPrefix(trimmed, 'stato pratica ');
  if (statusName !== null) {
    return { type: 'GET_PRACTICE_STATUS', payload: { name: statusName } };
  }

  const deleteName = extractAfterPrefix(trimmed, 'elimina pratica ');
  if (deleteName !== null) {
    return { type: 'DELETE_PRACTICE', payload: { name: deleteName } };
  }

  if (trimmed.toLowerCase() === 'lista pratiche') {
    return { type: 'LIST_PRACTICES', payload: {} };
  }

  // AGX-12b: «documenti», «i miei documenti», «documenti <pratica>», «documenti pratica <pratica>».
  const docs = DOCUMENTS.exec(trimmed);
  if (docs) {
    return { type: 'LIST_PRACTICE_DOCUMENTS', payload: { name: docs[1]?.trim() || null } };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('export pratiche')) {
    const parts = trimmed.split(/\s+/);
    const send = parts.includes('invia');

    let filter: PracticeExportFilter = { type: 'all' };

    if (parts.length >= 3) {
      const token = parts[2]?.toLowerCase();

      if (token === 'oggi') {
        filter = { type: 'today' };
      } else if (token === 'mese') {
        filter = { type: 'month' };
      } else if (token !== undefined && /^\d{4}$/.test(token)) {
        filter = { type: 'year', value: Number(token) };
      }
    }

    return {
      type: 'EXPORT_PRACTICES',
      payload: { filter, send },
    };
  }

  return null;
}
