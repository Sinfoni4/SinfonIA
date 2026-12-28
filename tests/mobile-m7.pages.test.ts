/**
 * SinfonIA Mobile M7 (docs/mobile/PIANO.md): its pages are served under /m only when configured,
 * beside the dashboard, and the service workers of the two never touch each other's caches.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isPublicPath } from '../src/interface/http/auth/auth.hook.js';
import { MOBILE_BASE, WEB_BASE, webRoutes } from '../src/interface/http/routes/web.routes.js';

describe('the pages of SinfonIA Mobile (M7)', () => {
  let dir: string;
  let app: FastifyInstance;
  const get = (url: string) => app.inject({ method: 'GET', url });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sinfonia-mobile-'));
    for (const name of ['web', 'mobile']) {
      await mkdir(path.join(dir, name, 'assets'), { recursive: true });
      await writeFile(path.join(dir, name, 'index.html'), `<title>${name}</title>`);
      await writeFile(path.join(dir, name, 'assets', `${name}-abc.js`), '1;');
    }
    await writeFile(path.join(dir, 'mobile', 'sw.js'), '1;');
    app = fastify();
    void app.register(webRoutes, { distDir: path.join(dir, 'web'), base: WEB_BASE });
    void app.register(webRoutes, { distDir: path.join(dir, 'mobile'), base: MOBILE_BASE });
    await app.ready();
  });
  afterAll(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('serves each app from its own folder', async () => {
    expect((await get('/m')).headers.location).toBe('/m/');
    expect((await get('/m/')).body).toContain('mobile');
    expect((await get('/m/attivita')).body).toContain('mobile');
    expect((await get('/app/pratiche')).body).toContain('web');
    expect((await get('/m/assets/mobile-abc.js')).headers['cache-control']).toContain('immutable');
    expect((await get('/m/sw.js')).headers['cache-control']).toBe('no-cache');
    expect((await get('/m/assets/web-abc.js')).statusCode).toBe(404);
    expect((await get('/m/%2e%2e/web/assets/web-abc.js')).statusCode).toBe(404);
  });

  it('needs no login for the pages, and still does for every other path', () => {
    for (const p of ['/m', '/m/', '/m/parla', '/app', '/app/tg']) {
      expect(isPublicPath(p), p).toBe(true);
    }
    for (const p of ['/miniapp/summary', '/members', '/memberships', '/mx', '/application']) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});

/** The caches left after the worker of an app takes over. */
async function cachesAfter(file: string, scope: string, before: string[]): Promise<string[]> {
  const left = new Set(before);
  const on: Record<string, (event: { waitUntil: (p: Promise<unknown>) => void }) => void> = {};
  let done: Promise<unknown> = Promise.resolve();
  runInNewContext(await readFile(file, 'utf8'), {
    URL,
    Response,
    fetch: () => Promise.reject(new Error('no network in this test')),
    caches: {
      keys: () => Promise.resolve([...left]),
      delete: (key: string) => Promise.resolve(left.delete(key)),
    },
    self: {
      registration: { scope: `https://sinfonia.test${scope}` },
      location: { origin: 'https://sinfonia.test' },
      clients: { claim: () => Promise.resolve() },
      addEventListener: (name: string, run: (typeof on)[string]) => void (on[name] = run),
    },
  });
  on.activate({
    waitUntil: (p) => {
      done = p;
    },
  });
  await done;
  return [...left];
}

describe('the service workers on the same address', () => {
  const MOBILE = 'sinfonia-mobile-shell-v1:/m/';

  it('the dashboard drops its old caches and keeps those of the mobile app', async () => {
    const left = await cachesAfter('web/public/sw.js', '/app/', [
      'sinfonia-shell-v0',
      'sinfonia-shell-v1',
      MOBILE,
    ]);
    expect(left).toEqual(['sinfonia-shell-v1', MOBILE]);
  });

  it('the mobile app drops its old caches and keeps those of the dashboard', async () => {
    const left = await cachesAfter('mobile/public/sw.js', '/m/', [
      MOBILE,
      'sinfonia-mobile-shell-dev:/m/',
      'sinfonia-mobile-shell-altra:/',
      'sinfonia-shell-v1',
    ]);
    // M11: one cache per version («dev» in the source, before the build writes it).
    expect(left).toEqual([
      'sinfonia-mobile-shell-dev:/m/',
      'sinfonia-mobile-shell-altra:/',
      'sinfonia-shell-v1',
    ]);
  });
});
