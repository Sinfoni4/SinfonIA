/**
 * I colori dell'app dal fondo scelto dall'amministratore (docs/mobile/PIANO_M10B.md), lo stesso
 * della Mini App. Il server accetta solo colori su cui il bianco si legge (4,5:1); qui anche i
 * riquadri e i testi più tenui restano leggibili, qualunque sia il colore.
 */

/** Il contrasto minimo dei testi (WCAG AA). */
export const MIN_CONTRAST = 4.5;
/** Quello dei bordi dei campi. */
const MIN_BORDER_CONTRAST = 3;

type Rgb = [number, number, number];

const HEX = /^#[0-9a-f]{6}$/i;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

const rgb = (hex: string): Rgb => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
};
const hex = (color: Rgb): string =>
  `#${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

const mix = (from: Rgb, to: Rgb, amount: number): Rgb =>
  from.map((c, i) => Math.round(c + (to[i] - c) * amount)) as Rgb;

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** Il contrasto tra due colori #rrggbb, da 1 a 21. */
export const contrast = (a: string, b: string): number => ratio(rgb(a), rgb(b));

/** Un riquadro: se il bianco non ci si leggerebbe, si scurisce quanto basta. */
function surface(color: Rgb): Rgb {
  let out = color;
  for (let step = 1; ratio(out, WHITE) < MIN_CONTRAST && step <= 50; step += 1) {
    out = mix(color, BLACK, step / 50);
  }
  return out;
}

/** Un colore chiaro che si legge su tutti i riquadri dati: se serve, va verso il bianco. */
function readable(color: string, on: Rgb[], min = MIN_CONTRAST): string {
  const start = rgb(color);
  let out = start;
  for (let step = 1; on.some((s) => ratio(out, s) < min) && step <= 20; step += 1) {
    out = mix(start, WHITE, step / 20);
  }
  return hex(out);
}

/**
 * Le variabili di tokens.css per un fondo scelto; null dove vale il grigio di SinfonIA (nessuna
 * scelta, o un colore che il server non avrebbe dovuto accettare).
 */
export function paletteFrom(background: string | null | undefined): Record<string, string> | null {
  if (!background || !HEX.test(background)) return null;
  const bg = rgb(background);
  if (ratio(bg, WHITE) < MIN_CONTRAST) return null;

  // Su un fondo già al limite un riquadro più chiaro non lascerebbe leggere il bianco: va più scuro.
  const lighter = (amount: number): Rgb => {
    const lit = mix(bg, WHITE, amount);
    return ratio(lit, WHITE) >= MIN_CONTRAST ? lit : mix(bg, BLACK, amount * 1.6);
  };
  const elevated = lighter(0.03);
  const field = lighter(0.014);
  const card = lighter(0.045);
  const strong = lighter(0.12);
  const alertBadge = surface(mix(bg, [168, 72, 72], 0.35));
  const okBadge = surface(mix(bg, [90, 140, 104], 0.35));
  const plain = [bg, elevated, field, card, strong];

  return {
    '--gg-bg': hex(bg),
    '--gg-bg-elevated': hex(elevated),
    '--gg-field': hex(field),
    '--gg-card': hex(card),
    '--gg-card-strong': hex(strong),
    '--gg-soft': hex(strong),
    '--gg-softer': hex(card),
    '--gg-alert-badge': hex(alertBadge),
    '--gg-ok-badge': hex(okBadge),
    '--gg-fg': readable('#fefefe', plain),
    '--gg-fg-soft': readable('#e8e8ea', plain),
    '--gg-muted': readable('#b8b9bc', plain),
    '--gg-nav': readable('#c5c6c9', plain),
    '--gg-faint': readable('#8d8e92', plain, MIN_BORDER_CONTRAST),
    '--gg-danger': readable('#f0a8a8', plain),
    '--gg-alert': readable('#f0b4b4', [...plain, alertBadge]),
    '--gg-review': readable('#e6d3a3', plain),
    '--gg-ok': readable('#b7ddc0', [...plain, okBadge]),
  };
}
