import { createRequire } from 'node:module';

import { WorkerThread } from '../../ocr/worker-thread.js';

import { MAX_CODES, photoCode, type PhotoCode, type RawCode } from './codes.js';

import type { PhotoMeasures } from './quality.js';

/**
 * SPE F6a: the pixels of a photo, in a worker thread as the other work on files: how well it can be
 * read, and the barcodes, QR and DataMatrix on it (zxing-wasm, on the server: no photo is sent
 * anywhere). By default the library downloads its WebAssembly from a public site: here it is given
 * the one of the installed package, and the network is closed inside the worker.
 */
export interface PhotoReader {
  measure(photo: Buffer): Promise<PhotoMeasures>;
  codes(photo: Buffer): Promise<PhotoCode[]>;
  terminate(): Promise<void>;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
globalThis.fetch = () => Promise.reject(new Error('no network in the photo worker'));
const canvas = require(workerData.canvasPath);
let zxing = null;
let queue = Promise.resolve();

function pixels(image, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.createCanvas(w, h).getContext('2d');
  // A transparent background is read as paper.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

function measure(image) {
  const { w, h, data } = pixels(image, 1000);
  const gray = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    sum += gray[i];
  }
  // By tiles: a label sharp in front of a blurred background is sharp.
  const side = Math.max(8, Math.round(Math.max(w, h) / 20));
  const edges = [];
  const means = [];
  let burnt = 0;
  for (let y0 = 0; y0 < h; y0 += side) {
    for (let x0 = 0; x0 < w; x0 += side) {
      let n = 0, s = 0, white = 0, ln = 0, ls = 0, l2 = 0;
      for (let y = y0; y < Math.min(h, y0 + side); y++) {
        for (let x = x0; x < Math.min(w, x0 + side); x++) {
          const i = y * w + x;
          n++; s += gray[i];
          if (gray[i] >= 252) white++;
          if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
            const l = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * gray[i];
            ln++; ls += l; l2 += l * l;
          }
        }
      }
      means.push(s / n);
      if (white / n >= 0.98) burnt++;
      if (ln) edges.push(l2 / ln - (ls / ln) ** 2);
    }
  }
  const at = (list, q) => list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))];
  const background = at(means, 0.5);
  const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
  return {
    width: image.width,
    height: image.height,
    brightness: round(sum / (w * h), 1),
    sharpness: round(at(edges, 0.95) || 0, 1),
    glare: background < 225 ? round(burnt / means.length, 4) : 0,
  };
}

async function codes(image, maxCodes) {
  if (!zxing) {
    zxing = require(workerData.zxingPath);
    const wasm = readFileSync(workerData.wasmPath);
    zxing.prepareZXingModule({
      overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length) },
    });
  }
  const seen = new Map();
  // Small codes on a large photo need its pixels: a second look only when the first finds nothing.
  for (const maxSide of [2000, 4096]) {
    const { w, h, data } = pixels(image, maxSide);
    const found = await zxing.readBarcodes(
      { data, width: w, height: h },
      { tryHarder: true, tryRotate: true, tryInvert: true, maxNumberOfSymbols: maxCodes, textMode: 'Plain' },
    );
    for (const code of found) {
      if (!code.isValid || !code.text) continue;
      const corners = [code.position.topLeft, code.position.topRight, code.position.bottomLeft, code.position.bottomRight];
      const clamp = (v) => Math.min(1, Math.max(0, v));
      const xs = corners.map((p) => clamp(p.x / w));
      const ys = corners.map((p) => clamp(p.y / h));
      const x = Math.min(...xs), y = Math.min(...ys);
      const key = code.format + ' ' + code.text;
      if (!seen.has(key)) {
        seen.set(key, {
          format: String(code.format),
          text: code.text,
          symbology: code.symbologyIdentifier || '',
          box: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
        });
      }
    }
    if (seen.size || Math.max(image.width, image.height) <= maxSide) break;
  }
  return [...seen.values()];
}

parentPort.on('message', (request) => {
  queue = queue.then(async () => {
    try {
      const image = await canvas.loadImage(Buffer.from(request.data));
      const result = request.op === 'codes' ? await codes(image, request.maxCodes) : measure(image);
      parentPort.postMessage({ id: request.id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({ id: request.id, ok: false, error: String((err && err.message) || err) });
    }
  });
});
`;

export class PhotoWorker implements PhotoReader {
  private readonly thread: WorkerThread;

  constructor(timeoutMs = 30_000) {
    this.thread = new WorkerThread('Photo', timeoutMs, () => {
      const require = createRequire(import.meta.url);
      return {
        source: WORKER_SOURCE,
        data: {
          canvasPath: require.resolve('@napi-rs/canvas'),
          zxingPath: require.resolve('zxing-wasm/reader'),
          wasmPath: require.resolve('zxing-wasm/reader/zxing_reader.wasm'),
        },
      };
    });
  }

  async measure(photo: Buffer): Promise<PhotoMeasures> {
    return (await this.thread.request({ op: 'measure' }, photo)) as PhotoMeasures;
  }

  async codes(photo: Buffer): Promise<PhotoCode[]> {
    const raw = (await this.thread.request(
      { op: 'codes', maxCodes: MAX_CODES },
      photo,
    )) as RawCode[];
    return raw.map((code) => photoCode(code));
  }

  terminate(): Promise<void> {
    return this.thread.terminate();
  }
}
