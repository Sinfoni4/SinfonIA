import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mark = readFileSync(join(root, 'public/brand/sinfonia-logo-white.svg'), 'utf8');
const inner = mark.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

function iconSvg(size, padRatio) {
  const pad = size * padRatio;
  const box = size - pad * 2;
  const scale = Math.min(box / 741, box / 884);
  const w = 741 * scale;
  const h = 884 * scale;
  const x = (size - w) / 2;
  const y = (size - h) / 2;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="#202123"/>
  <g transform="translate(${x} ${y}) scale(${scale})">${inner}</g>
</svg>`;
}

function writePng(name, size, padRatio) {
  const resvg = new Resvg(iconSvg(size, padRatio), {
    fitTo: { mode: 'width', value: size },
  });
  writeFileSync(join(root, 'public/icons', name), resvg.render().asPng());
}

writePng('icon-192.png', 192, 0.18);
writePng('icon-512.png', 512, 0.18);
writePng('icon-maskable-512.png', 512, 0.22);
writePng('apple-touch-icon.png', 180, 0.18);
console.log('icons written');
