/** SPE F6a: photos drawn for the tests («dato di prova»): real image files, never real photos. */
import { randomUUID } from 'node:crypto';

import { createCanvas, type Canvas } from '@napi-rs/canvas';

import type { PhotoMeasures } from '../../src/ai/perception/vision/quality.js';

type Look = {
  width?: number;
  height?: number;
  lines?: string[];
  blur?: number;
  /** 0–1: how much black is laid on it. */
  dark?: number;
  glare?: boolean;
  background?: string;
};

export function drawLabel(look: Look = {}): Canvas {
  const w = look.width ?? 1600;
  const h = look.height ?? 1200;
  const canvas = createCanvas(w, h);
  const g = canvas.getContext('2d');
  g.fillStyle = '#8a7f70';
  g.fillRect(0, 0, w, h);
  g.fillStyle = look.background ?? '#e6e3da';
  g.fillRect(w * 0.1, h * 0.1, w * 0.8, h * 0.8);
  g.fillStyle = '#222';
  g.font = `${Math.max(8, Math.round(w / 45))}px sans-serif`;
  const lines = look.lines ?? [`Etichetta di prova ${randomUUID()}`, 'Registrazione n. 12345'];
  for (let i = 0; i < 12; i++) {
    g.fillText(lines[i % lines.length], w * 0.13, h * (0.18 + i * 0.055));
  }
  if (look.glare) {
    const light = g.createRadialGradient(w / 2, h / 2, w * 0.1, w / 2, h / 2, w * 0.2);
    light.addColorStop(0, '#fff');
    light.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = light;
    g.fillRect(0, 0, w, h);
  }
  if (!look.blur && !look.dark) return canvas;
  const out = createCanvas(w, h);
  const o = out.getContext('2d');
  if (look.blur) o.filter = `blur(${look.blur}px)`;
  o.drawImage(canvas, 0, 0);
  o.filter = 'none';
  if (look.dark) {
    o.fillStyle = `rgba(0,0,0,${look.dark})`;
    o.fillRect(0, 0, w, h);
  }
  return out;
}

/** A PNG that opens, different at every call. */
export const testPng = (look: Look = {}) => drawLabel(look).toBuffer('image/png');

/** For the tests that are not about the quality of a photo. */
export const goodPhotos = {
  measure: (): Promise<PhotoMeasures> =>
    Promise.resolve({ width: 1600, height: 1200, brightness: 180, sharpness: 5000, glare: 0 }),
};
