/**
 * SPE F6a: whether a photo can be read, from numbers measured on it (photo-reader.ts). Decision 3a
 * of docs/perception/phases/F6.md: a poor photo is an advice, and the person may keep it; only one
 * too small to hold any text is refused.
 * The thresholds are provisional until they are checked on real photos of labels and plates.
 */
export type PhotoMeasures = {
  /** Pixels, upright. */
  width: number;
  height: number;
  /** Mean luminance, 0–255. */
  brightness: number;
  /** How marked the edges are where they are most marked (variance of the Laplacian). */
  sharpness: number;
  /** Share of the photo burnt by a reflection, 0–1; 0 when the background itself is white. */
  glare: number;
};

export const PHOTO_ISSUES = ['LOW_RESOLUTION', 'BLURRED', 'DARK', 'GLARE'] as const;
export type PhotoIssue = (typeof PHOTO_ISSUES)[number];

export const PHOTO_ADVICE: Record<PhotoIssue, string> = {
  LOW_RESOLUTION: 'La foto è piccola: avvicinati o inviala senza comprimerla',
  BLURRED:
    'La foto è mossa o sfocata: tieni fermo il telefono e tocca il testo per mettere a fuoco',
  DARK: 'La foto è scura: cerca più luce',
  GLARE: 'C’è un riflesso: evita il flash o cambia angolo',
};

export const PHOTO_LIMITS = {
  /** Below either of these no text can be read: refused. */
  minShortSide: 200,
  minLongSide: 400,
  /** Above it the photo is not even decoded. */
  maxPixels: 50_000_000,
  lowLongSide: 1000,
  dark: 60,
  blurred: 120,
  glare: 0.02,
} as const;

export const tooSmall = (p: { width: number; height: number }) =>
  Math.min(p.width, p.height) < PHOTO_LIMITS.minShortSide ||
  Math.max(p.width, p.height) < PHOTO_LIMITS.minLongSide;

export const tooLarge = (p: { width: number; height: number }) =>
  p.width * p.height > PHOTO_LIMITS.maxPixels;

export function photoIssues(m: PhotoMeasures): PhotoIssue[] {
  const issues: PhotoIssue[] = [];
  if (Math.max(m.width, m.height) < PHOTO_LIMITS.lowLongSide) issues.push('LOW_RESOLUTION');
  const dark = m.brightness < PHOTO_LIMITS.dark;
  if (dark) issues.push('DARK');
  // In the dark the edges are faint anyway: one advice at a time.
  else if (m.sharpness < PHOTO_LIMITS.blurred) issues.push('BLURRED');
  if (m.glare >= PHOTO_LIMITS.glare) issues.push('GLARE');
  return issues;
}

/** What is kept with the file: numbers and codes, nothing of what the photo shows. */
export type PhotoQuality = PhotoMeasures & { issues: PhotoIssue[] };

export const qualityOf = (m: PhotoMeasures): PhotoQuality => ({ ...m, issues: photoIssues(m) });

export function qualityView(q: PhotoQuality) {
  return {
    width: q.width,
    height: q.height,
    ok: q.issues.length === 0,
    issues: q.issues.map((code) => ({ code, message: PHOTO_ADVICE[code] })),
  };
}
