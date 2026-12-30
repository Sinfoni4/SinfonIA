/**
 * V3 (docs/consolidamento/PIANO.md): what the web app shows when something changes under the
 * person at work: the access that ends, a permission taken away, a module turned off, the network
 * that goes, a double send, another organization. The administrator acts through the real API.
 */
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

import { unique } from '../helpers';

import { enterCode, goTo, section } from './helpers';

test.describe.configure({ mode: 'serial' });

const BOSS = 'e2e.turno.capo@sinfonia.test';
const WORKER = 'e2e.turno@sinfonia.test';
const REGISTER = '/mobile/sector/trade_licenses/records';

type Boss = { call: <T>(method: string, path: string, data?: unknown) => Promise<T> };

let page: Page;
let boss: Boss;
let workerId: string;
let http: APIRequestContext;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  http = await request.newContext({ baseURL });
  boss = await administrator();
  const people = await boss.call<Array<{ userId: string; email: string | null }>>(
    'GET',
    '/members',
  );
  workerId = people.find((p) => p.email === WORKER)!.userId;
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  await enterCode(page, WORKER);
  await page.getByRole('button', { name: /Azienda Turno E2E/ }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
});

test.afterAll(async () => {
  await page.context().close();
  await http.dispose();
});

test('goes on by itself when the access token has expired', async () => {
  const holder = unique('Token scaduto');
  await newEntry(holder);
  let expired = true;
  const renewed = page.waitForRequest('**/auth/token');
  await page.route('**/mobile/sector/**', async (route) => {
    if (!expired) return route.continue();
    expired = false;
    return route.continue({
      headers: { ...route.request().headers(), authorization: 'Bearer scaduto' },
    });
  });
  await save();
  await renewed;
  await expect(page.getByText(holder).first()).toBeVisible();
  await page.unroute('**/mobile/sector/**');
  expect(await written(holder)).toBe(1);
});

test('keeps what is written without network, and saves it when it is back', async () => {
  const holder = unique('Senza rete');
  await newEntry(holder);
  await page.context().setOffline(true);
  await save();
  await expect(page.getByRole('alert')).toContainText('Sei senza rete');
  await expect(page.getByLabel(/^Titolare/)).toHaveValue(holder);
  await page.context().setOffline(false);
  // Nothing is sent by itself: the person says when.
  expect(await written(holder)).toBe(0);
  await save();
  await expect(page.getByLabel(/^Titolare/)).toHaveCount(0);
  await expect(page.getByText(holder).first()).toBeVisible();
  expect(await written(holder)).toBe(1);
});

test('shows the entry that did arrive when only the answer got lost', async () => {
  const holder = unique('Risposta persa');
  await newEntry(holder);
  await page.route(`**${REGISTER}`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    return route.abort();
  });
  await save();
  await expect(page.getByRole('alert')).toContainText('Non so se la voce è arrivata');
  // Among the latest entries, so nobody writes it twice.
  await expect(page.getByRole('listitem').filter({ hasText: holder })).toBeVisible();
  await page.unroute(`**${REGISTER}`);
  expect(await written(holder)).toBe(1);
  await leave();
});

test('saves once also with two quick taps', async () => {
  const holder = unique('Doppio tocco');
  await newEntry(holder);
  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith(REGISTER)) posts += 1;
  });
  // Both taps in the same moment, before the page can be drawn again.
  await page.getByRole('button', { name: 'Salva', exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect(page.getByLabel(/^Titolare/)).toHaveCount(0);
  await expect(page.getByText(holder).first()).toBeVisible();
  expect(posts).toBe(1);
  expect(await written(holder)).toBe(1);
});

test('takes away a module turned off while it is open, and says so', async () => {
  const holder = unique('Modulo spento');
  await newEntry(holder);
  await boss.call('POST', '/organization/features', {
    feature: 'trade_licenses',
    enabled: false,
    channel: 'dashboard',
  });
  try {
    await save();
    await expect(page.getByRole('alert')).toContainText('Questo modulo è stato spento');
    await expectModule(false);
    expect(await refusedNow()).toBe(403);
  } finally {
    await boss.call('POST', '/organization/features', {
      feature: 'trade_licenses',
      enabled: true,
      channel: 'dashboard',
    });
  }
  await page.reload();
  await expectModule(true);
  expect(await written(holder)).toBe(0);
});

test('takes away a permission removed while the person works, and says so', async () => {
  const catalog = await boss.call<Record<string, Record<string, string>>>('GET', '/roles/catalog');
  const permissions = Object.fromEntries(
    Object.entries(catalog.OPERATOR).filter(([p]) => !p.startsWith('trade_licenses.')),
  );
  const role = await boss.call<{ id: string }>('POST', '/roles', {
    name: unique('Senza patentini').slice(0, 40),
    baseRole: 'OPERATOR',
    permissions,
  });
  const holder = unique('Permesso tolto');
  await newEntry(holder);
  await boss.call('POST', `/members/${workerId}/custom-role`, { roleId: role.id });
  try {
    await save();
    await expect(page.getByRole('alert')).toContainText('non hai più il permesso');
    await expectModule(false);
    expect(await refusedNow()).toBe(403);
  } finally {
    await boss.call('POST', `/members/${workerId}/custom-role`, { roleId: null });
    await boss.call('DELETE', `/roles/${role.id}`);
  }
  await page.reload();
  await expectModule(true);
  expect(await written(holder)).toBe(0);
});

test('shows nothing of the organization just left, also when an answer comes late', async () => {
  const holder = unique('Altra organizzazione');
  await newEntry(holder);
  await save();
  await expect(page.getByText(holder).first()).toBeVisible();
  // The list of the first organization is still on its way when the person changes.
  let free = () => {};
  const late = new Promise<void>((resolve) => (free = resolve));
  let held = 0;
  await page.route('**/mobile/sector/trade_licenses/**', async (route) => {
    held += 1;
    const answer = await route.fetch();
    await late;
    return route.fulfill({ response: answer }).catch(() => undefined);
  });
  await section(page, 'Home');
  await goTo(page, '/moduli/trade_licenses?altro=1');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await goTo(page, '/account');
  await page.getByRole('button', { name: /Bottega Turno E2E/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Bottega Turno E2E/ })).toBeVisible();
  free();
  await page.unroute('**/mobile/sector/trade_licenses/**');
  expect(held).toBeGreaterThan(0);
  await goTo(page, '/moduli/trade_licenses');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(holder)).toHaveCount(0);
  // What is written now goes to the new organization only.
  const here = unique('Nella bottega');
  await newEntry(here);
  await save();
  await expect(page.getByText(here).first()).toBeVisible();
  expect(await written(here)).toBe(0);
  await goTo(page, '/account');
  await page.getByRole('button', { name: /Azienda Turno E2E/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Azienda Turno E2E/ })).toBeVisible();
});

test('sends who is no longer in the organization to the login, with nothing left behind', async () => {
  const holder = unique('Persona tolta');
  await newEntry(holder);
  await boss.call('POST', `/members/${workerId}/revoke`, { reason: 'dato di prova' });
  try {
    await save();
    await expect(page.getByRole('button', { name: 'Ricevi il codice' })).toBeVisible();
    await expect(page.getByText(/sessione è terminata/)).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    const left = await page.evaluate(() => Object.values(localStorage).join(' '));
    expect(left).not.toMatch(/[0-9a-f-]{36}|eyJ/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ricevi il codice' })).toBeVisible();
  } finally {
    await boss.call('POST', `/members/${workerId}/reactivate`);
  }
  expect(await written(holder)).toBe(0);
});

/** The administrator, from a program: the same routes the dashboard uses. */
async function administrator(): Promise<Boss> {
  const read = async <T>(answer: Awaited<ReturnType<APIRequestContext['fetch']>>): Promise<T> => {
    if (!answer.ok()) throw new Error(`${answer.url()}: ${answer.status()} ${await answer.text()}`);
    return ((await answer.json()) as { data: T }).data;
  };
  const started = await read<{ challengeId: string; devCode: string }>(
    await http.post('/auth/login/start', { data: { email: BOSS } }),
  );
  const { organizations } = await read<{ organizations: Array<{ orgId: string }> }>(
    await http.post('/auth/login/verify', {
      data: { challengeId: started.challengeId, code: started.devCode },
    }),
  );
  const { accessToken } = await read<{ accessToken: string }>(
    await http.post('/auth/token', { data: { orgId: organizations[0].orgId } }),
  );
  return {
    call: async (method, path, data) =>
      read(
        await http.fetch(path, {
          method,
          headers: { authorization: `Bearer ${accessToken}` },
          ...(data !== undefined ? { data } : {}),
        }),
      ),
  };
}

/** How many entries with that holder are in the register of the first organization. */
async function written(holder: string): Promise<number> {
  const found = await boss.call<{ items: unknown[] }>(
    'GET',
    `/sector/trade_licenses/records?search=${encodeURIComponent(holder)}`,
  );
  return found.items.length;
}

/** What the server answers to the person now, with their own token. */
async function refusedNow(): Promise<number> {
  return page.evaluate(async (path) => {
    const { orgId } = { orgId: localStorage.getItem('sinfonia.mobile.lastOrganization') };
    const grant = await fetch('/auth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId }),
    }).then((r) => r.json() as Promise<{ data: { accessToken: string } }>);
    const answer = await fetch(path, {
      headers: { authorization: `Bearer ${grant.data.accessToken}` },
    });
    return answer.status;
  }, REGISTER);
}

async function newEntry(holder: string): Promise<void> {
  await goTo(page, '/moduli/trade_licenses/nuova');
  await page.getByLabel(/^Titolare/).fill(holder);
  await page.getByLabel(/^Tipo/).selectOption({ label: 'Abilitazione trattori' });
}

async function save(): Promise<void> {
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
}

/** Leaves a form with something unsaved. */
async function leave(): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Esci senza salvare' }).click();
  await expect(page.getByLabel(/^Titolare/)).toHaveCount(0);
}

/** Whether the module is offered in the panel of the Home, without reloading the app. */
async function expectModule(offered: boolean): Promise<void> {
  await section(page, 'Home');
  await page.getByRole('button', { name: 'Moduli aziendali' }).click();
  const list = page.getByRole('list', { name: 'Moduli accesi' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('link', { name: /Abilitazioni e patentini/ })).toHaveCount(
    offered ? 1 : 0,
  );
  await page.getByRole('button', { name: 'Chiudi' }).click();
}
