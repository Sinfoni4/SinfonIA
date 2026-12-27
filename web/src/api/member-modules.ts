/**
 * Fase MOD-1: the modules of the companies a network or a CAA follows, and switching their
 * functions on or off directly. Only names and which functions are on: never data of the
 * companies.
 */
import { dateTimeText } from './foodSafety';

import type { ComplianceState, TechnicalState } from './module-catalog';

export type MemberChannel = 'dashboard' | 'miniapp';

export type MemberFeature = {
  id: string;
  label: string;
  description: string;
  ready: boolean;
  /** The companies with it on (their ids). */
  dashboard: string[];
  miniApp: string[];
  /** M10b-2: who switched it last, by company (absent: older server). */
  lastChanges?: Record<string, MemberFeatureChange>;
};

export type MemberFeatureChange = {
  at: string;
  by: 'self' | 'company' | 'platform' | 'other';
};

/** «Ultima modifica: l'azienda, 27/12/26, 10:30»: never which person, nor which other body. */
export function memberChangeText(change: MemberFeatureChange): string {
  const who = {
    self: 'la tua organizzazione',
    company: 'l’azienda',
    platform: 'la piattaforma',
    other: 'un altro ente che la segue',
  }[change.by];
  return `Ultima modifica: ${who}, ${dateTimeText(change.at)}`;
}

export type MemberModule = {
  code: string;
  title: string;
  description: string;
  technical: TechnicalState;
  compliance: ComplianceState;
  features: MemberFeature[];
  companiesOn: number;
};

export type MemberSector = {
  module: string;
  label: string;
  edition: string | null;
  companies: Array<{ orgId: string; name: string }>;
  modules: MemberModule[];
  extraFeatures: MemberFeature[];
};

export type MemberModules = {
  kind: 'network' | 'caa';
  companies: number;
  sectors: MemberSector[];
};

export const MEMBER_MODULES_PATH = '/network/member-modules';

export function memberFeaturePath(orgId: string): string {
  return `${MEMBER_MODULES_PATH}/${encodeURIComponent(orgId)}/features`;
}

export const MEMBER_CHANNEL_LABELS: Record<MemberChannel, string> = {
  dashboard: 'dashboard',
  miniapp: 'Mini App',
};

/** Whether a company has a function on in a channel. */
export function isOn(feature: MemberFeature, orgId: string, channel: MemberChannel): boolean {
  return (channel === 'dashboard' ? feature.dashboard : feature.miniApp).includes(orgId);
}

/** «Attiva per 2 aziende su 5», as a module card says it. */
export function companiesOnLabel(on: number, total: number): string {
  if (on === 0) return 'Non attivo per nessuna azienda';
  return `Attivo per ${on} ${on === 1 ? 'azienda' : 'aziende'} su ${total}`;
}
