/**
 * M11-2: every screen of SinfonIA Mobile, with the colour chosen by the administrator: names,
 * contrast, one heading, room for the finger, the focus of the keyboard, narrow screens, larger
 * text. The checks are those of the dashboard (web/e2e/helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test';

import { accessibilityProblems, keyboardFocusProblems } from '../helpers';

import { enterCode, goTo, PHONE_ADMIN, tell } from './helpers';

test.describe.configure({ mode: 'serial' });

let page: Page;

const MODULES = [
  'risk_assessment',
  'field_book',
  'cap_file',
  'farm_fuel',
  'organic_certification',
  'training_safety',
  'trade_licenses',
  'land',
  'pac_campaign',
  'grants',
  'waste_records',
  'food_safety',
  'winery',
];
const REGISTERS = MODULES.slice(0, 7);
/** Those only of the crafts, seen in the other organization of the same person. */
const WORKSHOP = ['excise_refund'].flatMap((m) => [`/moduli/${m}`, `/moduli/${m}/nuova`]);
const SCREENS = [
  '/',
  '/attivita',
  '/parla',
  '/assistente',
  '/documenti',
  '/account',
  ...MODULES.map((m) => `/moduli/${m}`),
  ...REGISTERS.map((m) => `/moduli/${m}/nuova`),
  '/moduli/waste_records/nuova',
];

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  await page.goto('/m/');
  expect(await problemsHere(), 'accesso').toEqual([]);
  await enterCode(page, PHONE_ADMIN);
  const farm = page.getByRole('button', { name: /Azienda Telefono E2E/ });
  await expect(farm).toBeVisible();
  expect(await problemsHere(), 'scelta dell’organizzazione').toEqual([]);
  await farm.click();
  await expect(page.getByRole('navigation')).toBeVisible();
});

test.afterAll(async () => {
  await page.context().close();
});

async function open(path: string) {
  await goTo(page, path);
  await expect(page.locator('main')).toBeVisible();
  // A module that is off, or not allowed, sends to the home: it would be checked by mistake.
  expect(new URL(page.url()).pathname).toBe(`/m${path}`);
  // The screen with its data, not the waiting for them.
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Caricamento…')).toHaveCount(0);
}

async function problemsHere(): Promise<string[]> {
  return [...(await accessibilityProblems(page)), ...(await smallTargets()), ...(await tooWide())];
}

/** Buttons, tabs and fields a finger may miss: under 44 px. Links inside a text are excluded. */
async function smallTargets(): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    for (const el of document.querySelectorAll('button, select, input, textarea, nav a')) {
      const input = el as HTMLInputElement;
      // The whole label is the target of a tick or of a hidden file field.
      const target = ['checkbox', 'radio', 'file'].includes(input.type)
        ? (el.closest('label') ?? el)
        : el;
      const box = target.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.height < 43.5 || box.width < 43.5) {
        const name = (el.textContent ?? '').trim().slice(0, 30) || el.getAttribute('aria-label');
        found.push(
          `piccolo ${Math.round(box.width)}×${Math.round(box.height)}: ${el.tagName} ${el.className} «${name ?? el.id}»`,
        );
      }
    }
    return found;
  });
}

async function tooWide(): Promise<string[]> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  return over > 0 ? [`largo ${over} px in più dello schermo`] : [];
}

test('every screen passes the checks', async () => {
  test.setTimeout(240_000);
  const found: Record<string, string[]> = {};
  for (const path of SCREENS) {
    await open(path);
    const problems = await problemsHere();
    if (problems.length > 0) found[path] = problems;
  }
  expect(found).toEqual({});
});

test('every screen fits 320 px, and larger text', async () => {
  test.setTimeout(240_000);
  const found: Record<string, string[]> = {};
  const normal = page.viewportSize()!;
  for (const [name, width, font] of [
    ['320 px', 320, '100%'],
    ['testo al 200%', 390, '200%'],
  ] as const) {
    await page.setViewportSize({ width, height: 640 });
    await page.evaluate((size) => (document.documentElement.style.fontSize = size), font);
    for (const path of SCREENS) {
      await open(path);
      const problems = await tooWide();
      if (problems.length > 0) found[`${name} ${path}`] = problems;
    }
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ''));
  await page.setViewportSize(normal);
  expect(found).toEqual({});
});

test('every screen longer than the phone scrolls under the finger', async () => {
  test.setTimeout(240_000);
  const normal = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 480 });
  const touch = await page.context().newCDPSession(page);
  const stuck: string[] = [];
  const tried: string[] = [];
  for (const path of SCREENS) {
    await open(path);
    await page.evaluate(() => window.scrollTo(0, 0));
    const longer = await page.evaluate(
      () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
    );
    // «Parla» and the assistant are as high as the screen, and scroll inside.
    if (longer < 40) continue;
    tried.push(path);
    // A real finger: `scrollTo` would move also a page that a person cannot scroll.
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 195, y: 330 }],
    });
    for (let y = 310; y >= 130; y -= 20) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 195, y }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const moved = await page
      .waitForFunction(() => window.scrollY > 0, undefined, { timeout: 1500 })
      .then(() => true)
      .catch(() => false);
    if (!moved) stuck.push(path);
  }
  await touch.detach();
  await page.setViewportSize(normal);
  expect(stuck).toEqual([]);
  expect(tried).toEqual(expect.arrayContaining(['/documenti', '/moduli/field_book/nuova']));
});

test('shows where the keyboard is', async () => {
  test.setTimeout(240_000);
  const found: Record<string, string[]> = {};
  for (const path of [
    '/',
    '/attivita',
    '/assistente',
    '/documenti',
    '/account',
    '/moduli/field_book/nuova',
  ]) {
    await open(path);
    const problems = await keyboardFocusProblems(page, 25);
    if (problems.length > 0) found[path] = problems;
  }
  expect(found).toEqual({});
});

test('the panels of the home and the other organization pass the checks', async () => {
  const found: Record<string, string[]> = {};
  const note = async (name: string) => {
    const problems = await problemsHere();
    if (problems.length > 0) found[name] = problems;
  };
  await open('/');
  for (const name of ['Moduli aziendali', /Mostra/]) {
    await page.getByRole('button', { name }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await note(String(name));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.getByRole('button', { name: /Mostra/ }).click();
  await page.getByRole('button', { name: 'Scatta una foto' }).click();
  await expect(page.getByRole('button', { name: 'Scatta', exact: true })).toBeEnabled();
  await note('fotocamera');
  await page.getByRole('button', { name: 'Scatta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Usa la foto' })).toBeVisible();
  await note('foto scattata');
  // «Indietro» closes the camera and leaves the panel, then the panel.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The page of a practice and of an entry, written by app.spec.ts, and a conversation.
  for (const [from, list] of [
    ['/documenti', 'Pratiche'],
    ['/moduli/trade_licenses', 'Voci'],
  ] as const) {
    await open(from);
    await page.getByRole('list', { name: list }).getByRole('link').first().click();
    await expect(page.getByRole('list', { name: list })).toHaveCount(0);
    // The title comes with the data: before it the page is only waiting for them.
    await expect(page.locator('main h1')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await note(`dettaglio da ${from}`);
  }
  await open('/assistente');
  await tell(page, 'aiuto');
  await note('conversazione');
  await open('/account');
  await page.getByRole('button', { name: /Officina Telefono E2E/ }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: /Officina Telefono E2E/ }),
  ).toBeVisible();
  for (const path of WORKSHOP) {
    await open(path);
    await note(path);
  }
  expect(found).toEqual({});
});
