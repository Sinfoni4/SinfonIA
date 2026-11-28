import { NotFoundError } from '../../data/errors/errors.js';
import {
  catalogOf,
  profileDefinitionOf,
  sectorFeature,
  sectorFeatureApplies,
  suggestModules,
  type CatalogModule,
  type ComplianceState,
  type TechnicalState,
} from '../../modules/registry.js';

import { CompanyProfileError, profileApplies } from './company-profile.service.js';

import type { OrganizationType, PrismaClient } from '@prisma/client';

/**
 * Fase 1D: the catalog of the modules of the organization's sector, as it stands for it: the real
 * state of each module, the functions that cover it and whether they are on, and the modules its
 * company profile suggests, with why.
 *
 * Reading only. Nothing here switches anything on or charges anything: the functions are switched
 * on by the platform from the console, as before; a suggestion is a reason to look at a module.
 */

export type CatalogFeatureView = {
  id: string;
  label: string;
  /** Built (it has its register), or still «in preparazione». */
  ready: boolean;
  /** Offered to organizations of this sector (some are still only for another sector). */
  inSector: boolean;
  /** Switched on for the organization, on the dashboard or in the Mini App. */
  on: boolean;
};

export type CatalogModuleView = {
  code: string;
  title: string;
  description: string;
  limits: string;
  technical: TechnicalState;
  compliance: ComplianceState;
  features: CatalogFeatureView[];
  /** At least one of its functions is on. */
  on: boolean;
  /** Suggested by the profile: by its activities, or always to evaluate. */
  suggested: boolean;
  /** The activities of the profile that suggest it; empty when it is only always to evaluate. */
  becauseOf: Array<{ id: string; label: string }>;
};

export type ModuleCatalogView = {
  edition: string;
  /** Whether the company profile has been filled in at least once. */
  profiled: boolean;
  activities: Array<{ id: string; label: string }>;
  modules: CatalogModuleView[];
  /** Functions of the sector outside the AGR codes. */
  extraFeatures: CatalogFeatureView[];
};

type CatalogOrg = {
  module: string;
  type: OrganizationType;
  enabledFeatures: readonly string[];
  miniAppFeatures: readonly string[];
};

/**
 * The catalog as it stands for an organization, from the activities of its latest profile (null:
 * never filled in). Undefined when its sector or its kind has no catalog.
 */
export function buildModuleCatalog(
  org: CatalogOrg,
  activities: readonly string[] | null,
): ModuleCatalogView | undefined {
  const catalog = catalogOf(org.module);
  const definition = profileDefinitionOf(org.module);
  if (!catalog || !definition || !profileApplies(org)) return undefined;
  const on = new Set([...org.enabledFeatures, ...org.miniAppFeatures]);
  const label = (id: string) => definition.activities.find((a) => a.id === id)?.label ?? id;
  const feature = (id: string): CatalogFeatureView => {
    const f = sectorFeature(id);
    const inSector = sectorFeatureApplies(id, org.module);
    return {
      id,
      label: f?.label ?? id,
      ready: f?.ready ?? false,
      inSector,
      on: inSector && on.has(id),
    };
  };
  const suggestions = new Map(suggestModules(activities ?? []).map((s) => [s.code, s.becauseOf]));
  const view = (m: CatalogModule): CatalogModuleView => {
    const features = m.features.map(feature);
    const becauseOf = suggestions.get(m.code);
    return {
      code: m.code,
      title: m.title,
      description: m.description,
      limits: m.limits,
      technical: m.technical,
      compliance: m.compliance,
      features,
      on: features.some((f) => f.on),
      suggested: becauseOf !== undefined,
      becauseOf: (becauseOf ?? []).map((id) => ({ id, label: label(id) })),
    };
  };
  return {
    edition: catalog.edition,
    profiled: activities !== null,
    activities: (activities ?? []).map((id) => ({ id, label: label(id) })),
    modules: catalog.modules.map(view),
    extraFeatures: catalog.extraFeatures.map(feature),
  };
}

/** The catalog of an organization, or 404 when its sector or its kind has none. */
export async function getModuleCatalog(
  prisma: PrismaClient,
  orgId: string,
): Promise<ModuleCatalogView> {
  const org = await prisma.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, type: true, enabledFeatures: true, miniAppFeatures: true },
  });
  if (!org) throw new NotFoundError('Organization not found');
  const latest = await prisma.companyProfileVersion.findFirst({
    where: { orgId },
    orderBy: { version: 'desc' },
    select: { activities: true },
  });
  const view = buildModuleCatalog(org, latest ? latest.activities : null);
  if (!view) {
    throw new CompanyProfileError(
      'Il catalogo dei moduli non è previsto per questa organizzazione',
      404,
      'CATALOG_NOT_AVAILABLE',
    );
  }
  return view;
}

/**
 * What the platform console sees: the suggested modules with the activities behind them and
 * whether they are on. Only from the activities declared, never from the details of the profile.
 */
export type ModuleSuggestionSummary = Array<{
  code: string;
  title: string;
  becauseOf: string[];
  on: boolean;
}>;

export function suggestionSummary(view: ModuleCatalogView): ModuleSuggestionSummary {
  return view.modules
    .filter((m) => m.suggested)
    .map((m) => ({
      code: m.code,
      title: m.title,
      becauseOf: m.becauseOf.map((a) => a.label),
      on: m.on,
    }));
}
