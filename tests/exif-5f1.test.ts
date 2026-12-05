import { describe, expect, it } from 'vitest';

import { distanceMetres, isEditor, readImageMeta } from '../src/shared/exif.js';

import { buildTiff, jpegWith, phoneTiff, pngWith, webpWith } from './helpers/exif-images.js';

describe('EXIF of photos (Fase 5F-1)', () => {
  it('reads date, position, altitude, accuracy, make and model from a JPEG', () => {
    for (const little of [true, false]) {
      const meta = readImageMeta(jpegWith(phoneTiff(little)), 'image/jpeg');
      expect(meta).toEqual({
        hasExif: true,
        takenAt: '2026-12-03T10:15:30',
        takenOffset: '+01:00',
        gps: { lat: 45.95, lon: 13.47, altitude: 61.2, accuracy: 4.5 },
        make: 'Samsung',
        model: 'SM-A546B',
        software: null,
      });
    }
  });

  it('reads the same from PNG and WEBP', () => {
    const png = readImageMeta(pngWith(phoneTiff()), 'image/png');
    const webp = readImageMeta(webpWith(phoneTiff()), 'image/webp');
    const webpHeader = readImageMeta(webpWith(phoneTiff(false), true), 'image/webp');
    for (const meta of [png, webp, webpHeader]) {
      expect(meta?.hasExif).toBe(true);
      expect(meta?.gps).toEqual({ lat: 45.95, lon: 13.47, altitude: 61.2, accuracy: 4.5 });
      expect(meta?.takenAt).toBe('2026-12-03T10:15:30');
    }
  });

  it('tells a photo without metadata, without position, south and west, below the sea', () => {
    expect(readImageMeta(jpegWith(null), 'image/jpeg')).toMatchObject({
      hasExif: false,
      gps: null,
    });
    expect(readImageMeta(pngWith(null), 'image/png')?.hasExif).toBe(false);
    expect(readImageMeta(webpWith(null), 'image/webp')?.hasExif).toBe(false);
    const noGps = readImageMeta(
      jpegWith(buildTiff({ 0x0131: { ascii: 'Adobe Photoshop 25.0' } }, null, null)),
      'image/jpeg',
    );
    expect(noGps).toMatchObject({ hasExif: true, gps: null, takenAt: null });
    expect(isEditor(noGps?.software ?? null)).toBe(true);

    const sw = buildTiff({}, null, {
      1: { ascii: 'S' },
      2: {
        rational: [
          [33, 1],
          [30, 1],
          [0, 1],
        ],
      },
      3: { ascii: 'W' },
      4: {
        rational: [
          [70, 1],
          [15, 1],
          [0, 1],
        ],
      },
      5: { byte: 1 },
      6: { rational: [[20, 1]] },
    });
    expect(readImageMeta(jpegWith(sw), 'image/jpeg')?.gps).toEqual({
      lat: -33.5,
      lon: -70.25,
      altitude: -20,
      accuracy: null,
    });
    // 0,0 is no fix.
    const zero = buildTiff({}, null, {
      2: { rational: [[0, 1], [0, 1], [0, 1]] }, // prettier-ignore
      4: { rational: [[0, 1], [0, 1], [0, 1]] }, // prettier-ignore
    });
    expect(readImageMeta(jpegWith(zero), 'image/jpeg')?.gps).toBeNull();
  });

  it('never fails on damaged files and reads only images', () => {
    const good = jpegWith(phoneTiff());
    for (let cut = 0; cut < good.length; cut += 7) {
      expect(() => readImageMeta(good.subarray(0, cut), 'image/jpeg')).not.toThrow();
    }
    const broken = Buffer.from(good);
    broken.fill(0xff, 30, 60);
    expect(() => readImageMeta(broken, 'image/jpeg')).not.toThrow();
    expect(readImageMeta(Buffer.from('%PDF-1.7'), 'application/pdf')).toBeNull();
    expect(readImageMeta(Buffer.from('nothing'), 'image/png')?.hasExif).toBe(false);
    expect(
      readImageMeta(
        jpegWith(buildTiff({}, { 0x9003: { ascii: '0000:00:00 00:00:00' } }, null)),
        'image/jpeg',
      )?.takenAt,
    ).toBeNull();
  });

  it('tells editors from the firmware of a phone, and measures distances', () => {
    expect(isEditor('Adobe Lightroom 7.0')).toBe(true);
    expect(isEditor('Snapseed 2.0')).toBe(true);
    expect(isEditor('A546BXXU5BWK1')).toBe(false);
    expect(isEditor('HDR+ 1.0.540104767zd')).toBe(false);
    expect(isEditor(null)).toBe(false);
    const d = distanceMetres({ lat: 45.95, lon: 13.47 }, { lat: 45.951, lon: 13.47 });
    expect(Math.round(d)).toBe(111);
  });
});
