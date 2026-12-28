/**
 * SinfonIA Mobile M11 (docs/mobile/PIANO_M11.md): the service worker keeps every file of the app
 * from the first opening, one cache per version, and never an answer of the server.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fillWorker, listFiles } from '../mobile/build/app-files.js';

const ORIGIN = 'https://sinfonia.test';

describe('the files kept on the phone (M11)', () => {
  let dir: string;
  let source: string;

  beforeAll(async () => {
    source = await readFile('mobile/public/sw.js', 'utf8');
    dir = await mkdtemp(path.join(tmpdir(), 'sinfonia-m11-'));
    await mkdir(path.join(dir, 'assets'));
    await mkdir(path.join(dir, 'icons'));
    for (const file of [
      'index.html',
      'sw.js',
      'manifest.webmanifest',
      'icons/icon.png',
      'assets/index-a.js',
      'assets/font.woff',
      'assets/font.woff2',
    ]) {
      await writeFile(path.join(dir, file), file);
    }
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('lists all but the worker, the page and the fonts of old browsers', () => {
    expect(listFiles(dir).files).toEqual([
      'assets/font.woff2',
      'assets/index-a.js',
      'icons/icon.png',
      'manifest.webmanifest',
    ]);
  });

  it('changes version when any file changes, also one without its content in the name', async () => {
    const before = listFiles(dir).version;
    expect(listFiles(dir).version).toBe(before);
    await writeFile(path.join(dir, 'icons/icon.png'), 'altra icona');
    expect(listFiles(dir).version).not.toBe(before);
  });

  it('refuses a worker without the places to fill', () => {
    expect(() => fillWorker('self.x = 1;', [], 'abc')).toThrow();
    expect(fillWorker(source, ['a.js'], 'abc')).toContain('const FILES = ["a.js"];');
  });

  /** The worker of a version, with a network and a memory simulated. */
  function worker(version: string) {
    type Handler = (event: Record<string, unknown>) => void;
    const on: Record<string, Handler> = {};
    const stores = new Map<string, Map<string, string>>();
    const state = { online: true, asked: [] as string[] };
    class FakeRequest {
      constructor(readonly url: string) {}
    }
    const fetchIt = (request: { url: string }) => {
      state.asked.push(request.url);
      return state.online
        ? Promise.resolve(`rete:${request.url}`)
        : Promise.reject(new Error('no'));
    };
    const open = (name: string) => {
      const store = stores.get(name) ?? new Map<string, string>();
      stores.set(name, store);
      return Promise.resolve({
        addAll: (all: FakeRequest[]) => {
          for (const r of all) store.set(r.url, `salvato:${r.url}`);
          return Promise.resolve();
        },
        match: (p: string) => Promise.resolve(store.get(p)),
      });
    };
    runInNewContext(fillWorker(source, ['assets/index-a.js'], version), {
      URL,
      Request: FakeRequest,
      Response: { error: () => 'errore' },
      fetch: fetchIt,
      caches: {
        open,
        keys: () => Promise.resolve([...stores.keys()]),
        delete: (k: string) => Promise.resolve(stores.delete(k)),
      },
      self: {
        registration: { scope: `${ORIGIN}/m/` },
        location: { origin: ORIGIN },
        clients: { claim: () => Promise.resolve() },
        skipWaiting: () => Promise.resolve(),
        addEventListener: (name: string, run: Handler) => void (on[name] = run),
      },
    });
    const run = async (name: string) => {
      let done: unknown;
      on[name]({ waitUntil: (p: unknown) => (done = p) });
      await done;
    };
    const ask = async (url: string, mode = 'cors', method = 'GET') => {
      let answer: unknown = 'non toccata';
      on.fetch({
        request: { url: `${ORIGIN}${url}`, mode, method },
        respondWith: (p: unknown) => (answer = p),
      });
      return (await answer) as string;
    };
    return { run, ask, state, stores };
  }

  it('saves everything at once and opens without network', async () => {
    const w = worker('v2');
    await w.run('install');
    await w.run('activate');
    expect([...w.stores.keys()]).toEqual(['sinfonia-mobile-shell-v2:/m/']);
    w.state.online = false;
    expect(await w.ask('/m/attivita', 'navigate')).toBe('salvato:/m/');
    expect(await w.ask('/m/assets/index-a.js')).toBe('salvato:/m/assets/index-a.js');
  });

  it('takes the page from the network when there is one, and leaves the rest alone', async () => {
    const w = worker('v2');
    await w.run('install');
    expect(await w.ask('/m/', 'navigate')).toBe(`rete:${ORIGIN}/m/`);
    for (const url of ['/auth/me', '/documents/x/content', '/m/assets/altro.js', '/m/sw.js']) {
      expect(await w.ask(url), url).toBe('non toccata');
    }
    expect(await w.ask('/app/', 'navigate')).toBe('non toccata');
    expect(await w.ask('/m/', 'navigate', 'POST')).toBe('non toccata');
    // Nothing is added while the app is used.
    expect([...w.stores.get('sinfonia-mobile-shell-v2:/m/')!.keys()]).toEqual([
      '/m/',
      '/m/assets/index-a.js',
    ]);
  });
});
