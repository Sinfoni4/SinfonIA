/**
 * M10b-2: the functions of one's own organization, turned on and off by its administrator among
 * those the platform allows (the server refuses the others).
 */
import { dateTimeText } from './foodSafety';

import type { MemberChannel } from './member-modules';

export type FeatureChange = {
  at: string;
  by: 'platform' | 'network' | 'caa' | 'organization';
  name: string | null;
};

export type OwnCommonFeature = {
  id: string;
  label: string;
  on: boolean;
  /** Only the platform turns it on and off. */
  locked: boolean;
  lastChange: FeatureChange | null;
};

export type OwnSectorFeature = {
  id: string;
  label: string;
  description: string;
  ready: boolean;
  available: boolean;
  dashboard: boolean;
  miniApp: boolean;
  lastChange: FeatureChange | null;
};

export type OwnFeatures = {
  sector: { module: string; label: string };
  common: OwnCommonFeature[];
  features: OwnSectorFeature[];
};

export const OWN_FEATURES_PATH = '/organization/features';

/** Where a module is used. */
export const OWN_CHANNEL_LABELS: Record<MemberChannel, string> = {
  dashboard: 'Dashboard',
  miniapp: 'Mini App',
};

/** «Ultima modifica: rete «Colline», 27/12/26, 10:30». */
export function lastChangeText(change: FeatureChange): string {
  const who =
    change.by === 'platform'
      ? 'gestore della piattaforma'
      : change.by === 'organization'
        ? (change.name ?? 'un amministratore')
        : `${change.by === 'caa' ? 'CAA' : 'rete'}${change.name ? ` «${change.name}»` : ''}`;
  return `Ultima modifica: ${who}, ${dateTimeText(change.at)}`;
}

/** Why a module of the sector cannot be turned on from here; undefined when it can. */
export function whyNot(f: OwnSectorFeature): string | undefined {
  if (!f.ready) return 'In preparazione: lo attiva solo la piattaforma.';
  if (!f.available) return 'Non disponibile: chiedi alla piattaforma.';
  return undefined;
}
