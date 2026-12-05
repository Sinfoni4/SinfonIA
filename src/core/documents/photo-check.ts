/**
 * Fase 5F-1 (PAC-08): what the archive tells of a photo from its metadata. The coordinates are
 * never shown here: only whether there is a position, its accuracy and how far the nearest plot
 * with a reference point is (5F-2 shows them, after a person confirms they are used as evidence).
 */
import { distanceMetres, isEditor, type ImageMeta } from '../../shared/exif.js';
import { romeOffsetMinutes } from '../notifications/quiet-hours.js';

export const PHOTO_FLAGS = [
  'NO_METADATA',
  'NO_POSITION',
  'EDITED',
  'TAKEN_AFTER_UPLOAD',
  'FAR_FROM_PLOT',
] as const;
export type PhotoFlag = (typeof PHOTO_FLAGS)[number];

export type PhotoView = {
  flags: PhotoFlag[];
  /** When it was taken, as an instant (ISO), or null. */
  takenAt: string | null;
  hasPosition: boolean;
  /** Accuracy of the position in metres, when the device wrote it. */
  accuracy: number | null;
  /** Make and model of the camera or phone. */
  device: string | null;
  software: string | null;
  /** The nearest plot with a reference point, and how far (metres, rounded). */
  nearestPlot: { name: string; distance: number } | null;
};

/** The plots with a reference point and the distance of the company. */
export type PhotoPlaces = {
  distance: number;
  plots: Array<{ name: string; lat: number; lon: number }>;
};

/** A photo is «taken after the upload» only beyond this margin (clocks of cameras drift). */
const MARGIN_MS = 10 * 60_000;

/** The instant of a date taken: with its offset, else read as the time of Italy. */
export function takenInstant(meta: Pick<ImageMeta, 'takenAt' | 'takenOffset'>): Date | null {
  if (!meta.takenAt) return null;
  if (meta.takenOffset) {
    const at = new Date(`${meta.takenAt}${meta.takenOffset}`);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  const wall = new Date(`${meta.takenAt}Z`);
  if (Number.isNaN(wall.getTime())) return null;
  let at = new Date(wall.getTime() - romeOffsetMinutes(wall) * 60_000);
  at = new Date(wall.getTime() - romeOffsetMinutes(at) * 60_000);
  return at;
}

function isImageMeta(value: unknown): value is ImageMeta {
  return !!value && typeof value === 'object' && 'hasExif' in value;
}

/** The view of a photo from its stored metadata; null for files that are not read photos. */
export function photoView(
  stored: unknown,
  uploadedAt: Date,
  places: PhotoPlaces | null,
): PhotoView | null {
  if (!isImageMeta(stored)) return null;
  const meta = stored;
  const flags: PhotoFlag[] = [];
  if (!meta.hasExif) flags.push('NO_METADATA');
  else if (!meta.gps) flags.push('NO_POSITION');
  if (isEditor(meta.software)) flags.push('EDITED');
  const taken = takenInstant(meta);
  if (taken && taken.getTime() > uploadedAt.getTime() + MARGIN_MS) {
    flags.push('TAKEN_AFTER_UPLOAD');
  }
  let nearestPlot: PhotoView['nearestPlot'] = null;
  if (meta.gps && places && places.plots.length > 0) {
    const gps = meta.gps;
    const nearest = places.plots
      .map((p) => ({ name: p.name, distance: distanceMetres(gps, p) }))
      .sort((a, b) => a.distance - b.distance)[0];
    nearestPlot = { name: nearest.name, distance: roundDistance(nearest.distance) };
    if (nearest.distance > places.distance) flags.push('FAR_FROM_PLOT');
  }
  const device = [meta.make, meta.model].filter(Boolean).join(' ') || null;
  return {
    flags,
    takenAt: taken?.toISOString() ?? null,
    hasPosition: meta.gps !== null,
    accuracy: meta.gps?.accuracy ?? null,
    device,
    software: meta.software,
    nearestPlot,
  };
}

/** To ten metres below a kilometre, to a hundred above: never the exact place. */
function roundDistance(metres: number): number {
  return metres < 1000 ? Math.round(metres / 10) * 10 : Math.round(metres / 100) * 100;
}
