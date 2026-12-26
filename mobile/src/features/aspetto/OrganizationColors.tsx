import { useLayoutEffect } from 'react';

import { useBackground } from './useOrganization';

import { paletteFrom } from '@/design-system/palette';

/**
 * Veste l'app con il fondo dell'organizzazione, barra del telefono compresa. Sta solo dentro
 * l'app aperta: uscendo o cambiando organizzazione torna il grigio di SinfonIA. Sul telefono
 * non resta nulla.
 */
export function OrganizationColors() {
  const background = useBackground();
  useLayoutEffect(() => {
    const palette = paletteFrom(background);
    if (!palette) return undefined;
    const root = document.documentElement;
    for (const [name, value] of Object.entries(palette)) root.style.setProperty(name, value);
    const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const before = bar?.content;
    if (bar) bar.content = palette['--gg-bg'];
    return () => {
      for (const name of Object.keys(palette)) root.style.removeProperty(name);
      if (bar && before !== undefined) bar.content = before;
    };
  }, [background]);
  return null;
}
