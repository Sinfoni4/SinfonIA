import { describe, expect, it } from 'vitest';

import { contrast, MIN_CONTRAST, paletteFrom } from './palette';

const SURFACES = ['--gg-bg', '--gg-bg-elevated', '--gg-field', '--gg-card', '--gg-card-strong'];
const TEXTS = ['--gg-fg', '--gg-fg-soft', '--gg-muted', '--gg-nav', '--gg-danger', '--gg-alert'];

/** Una griglia di colori fitta: quelli che il server accetta e quelli che rifiuta. */
function everyColor(): string[] {
  const steps = Array.from({ length: 18 }, (_, i) => (i * 15).toString(16).padStart(2, '0'));
  // #767676 è il grigio più chiaro ammesso.
  return [
    '#767676',
    ...steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`))),
  ];
}

describe('i colori dal fondo dell’organizzazione', () => {
  it('sul grigio più chiaro ammesso anche la barra in basso diventa quasi bianca', () => {
    const nav = paletteFrom('#767676')!['--gg-nav'];
    expect(contrast(nav, '#ffffff')).toBeLessThan(1.02);
  });

  it('senza una scelta, o con un colore non ammesso, resta il grigio di SinfonIA', () => {
    for (const value of [null, undefined, '', 'red', '#fff', '#ffffff', '#1234567', '#777777']) {
      expect(paletteFrom(value)).toBeNull();
    }
  });

  it('su ogni colore ammesso tutti i testi si leggono su tutti i riquadri', () => {
    let accepted = 0;
    const unreadable: string[] = [];
    for (const color of everyColor()) {
      const palette = paletteFrom(color);
      expect(palette === null).toBe(contrast(color, '#ffffff') < MIN_CONTRAST);
      if (!palette) continue;
      accepted += 1;
      const pairs = [
        ...SURFACES.flatMap((s) => [...TEXTS, '--gg-review', '--gg-ok'].map((t) => [t, s])),
        ['--gg-alert', '--gg-alert-badge'],
        ['--gg-ok', '--gg-ok-badge'],
      ];
      for (const [text, on] of pairs) {
        if (contrast(palette[text], palette[on]) < MIN_CONTRAST) {
          unreadable.push(`${color}: ${text} su ${on}`);
        }
      }
    }
    expect(accepted).toBeGreaterThan(1000);
    expect(unreadable).toEqual([]);
  });

  it('i riquadri si distinguono dal fondo anche quando il colore è al limite', () => {
    for (const color of ['#000000', '#5a3e2b', '#1b3a5c', '#767676']) {
      const palette = paletteFrom(color)!;
      expect(palette['--gg-card']).not.toBe(palette['--gg-bg']);
      expect(palette['--gg-card-strong']).not.toBe(palette['--gg-card']);
    }
  });
});
