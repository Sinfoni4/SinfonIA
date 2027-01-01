/**
 * FE5 (item 31): the platform console in a real browser, on a computer and on a phone. The
 * administrator of the test platform (scripts/e2e/server.ts) logs in, chooses the console and
 * goes through its sections; every page must fit the screen and pass the accessibility checks.
 */
import { expect, test, type Page } from '@playwright/test';

import {
  accessibilityProblems,
  appCode,
  enterCode,
  focusPageStart,
  login,
  openSection,
  OWNER_SECRET,
  PLATFORM_ADMIN,
  TECHNICIAN,
} from './helpers';

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  await enterCode(page, PLATFORM_ADMIN);
});

test.afterAll(async () => {
  await page.context().close();
});

const SECTIONS = [
  ['Organizzazioni', 'Organizzazioni'],
  ['Registro', 'Registro della piattaforma'],
  ['Salute', 'Salute del sistema'],
  ['Consumi IA', 'Consumi IA'],
  ['Sicurezza', 'Sicurezza'],
  // A3-1: the part of the owner.
  ['Tecnici', 'Titolare e Tecnici'],
  ['Consumi', 'Consumi'],
] as const;

test('chooses the console after the login and lists the organizations', async () => {
  await page.getByRole('button', { name: /Console di piattaforma/ }).click();
  // A3-2: the code of the app first. The other project may have used the one of these thirty
  // seconds: then the next.
  const home = page.getByRole('heading', { level: 1, name: 'Organizzazioni' });
  const refused = page.getByRole('alert');
  for (const ahead of [0, 1]) {
    await page.getByLabel('Codice dell’app').fill(appCode(OWNER_SECRET, ahead));
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    await expect(home.or(refused)).toBeVisible();
    if (await home.isVisible()) break;
  }
  await expect(home).toBeVisible();
  // The test database holds many organizations: the search finds the one of the tests.
  await page.getByRole('searchbox', { name: 'Cerca' }).fill('Azienda E2E');
  await expect(page.getByRole('link', { name: 'Azienda E2E' }).first()).toBeVisible();
});

test('reaches the content of the console from the keyboard with «Vai al contenuto»', async ({
  isMobile,
}) => {
  test.skip(isMobile, 'keyboard path');
  await focusPageStart(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Vai al contenuto' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main#contenuto')).toBeFocused();
});

test('goes through every section of the console, which fits the screen and passes the checks', async () => {
  const found: Record<string, string[]> = {};
  for (const [link, heading] of SECTIONS) {
    await openSection(page, link, 'Sezioni della console');
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, link).toBeLessThanOrEqual(0);
    const problems = await accessibilityProblems(page);
    if (problems.length > 0) found[link] = problems;
  }
  expect(found).toEqual({});
});

test('opens the page of an organization', async () => {
  await openSection(page, 'Organizzazioni', 'Sezioni della console');
  await page.getByRole('searchbox', { name: 'Cerca' }).fill('Azienda E2E');
  await page.getByRole('link', { name: 'Azienda E2E' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Azienda E2E' })).toBeVisible();
  // A3-3: the form that invites another administrator is part of the page.
  await page.getByRole('button', { name: 'Invita un amministratore…' }).click();
  await expect(page.getByLabel('Email del nuovo amministratore')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Invia l’invito' })).toBeDisabled();
  const fits = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
  expect(fits).toBe(true);
  expect(await accessibilityProblems(page)).toEqual([]);
});

test('reads a company only after its administrator accepts, until it closes (A3-4)', async ({
  browser,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, 'one request at a time: the small screen is checked here too');
  test.setTimeout(120_000);
  const fitsAndPasses = async (p: Page, what: string) => {
    for (const size of [
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ]) {
      await p.setViewportSize(size);
      await p.mouse.move(0, 0);
      const overflow = await p.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${what} ${size.width}`).toBeLessThanOrEqual(0);
      expect(await accessibilityProblems(p), `${what} ${size.width}`).toEqual([]);
    }
  };
  await openSection(page, 'Organizzazioni', 'Sezioni della console');
  await page.getByRole('searchbox', { name: 'Cerca' }).fill('Azienda E2E');
  await page.getByRole('link', { name: 'Azienda E2E' }).first().click();
  const card = page.getByRole('region', { name: 'Consultare i dati' });
  await card.getByRole('button', { name: 'Chiedi l’accesso…' }).click();
  // A3-4b: every part the company has, so that each page is looked at too.
  for (const box of await card.getByRole('checkbox').all()) await box.check();
  await card.getByLabel(/^Motivo/).fill('Prova nel browser (dato di prova)');
  await fitsAndPasses(page, 'request');
  // A code works once: when the login used the one of these thirty seconds, the next.
  const waiting = card.getByText(/in attesa di risposta/);
  const refused = card.getByRole('alert');
  for (const ahead of [0, 1]) {
    await card.getByLabel('Codice di conferma').fill(appCode(OWNER_SECRET, ahead));
    await card.getByRole('button', { name: 'Invia la richiesta' }).click();
    await expect(waiting.or(refused)).toBeVisible();
    if (await waiting.isVisible()) break;
  }
  await expect(waiting).toBeVisible();

  const context = await browser.newContext(testInfo.project.use);
  try {
    const company = await context.newPage();
    await login(company);
    await company.getByRole('link', { name: 'Vedi la richiesta' }).click();
    const request = company.getByRole('region', { name: 'Richiesta di accesso' });
    await expect(request.getByText(/Prova nel browser/)).toBeVisible();
    await fitsAndPasses(company, 'answer');
    await request.getByLabel('Per quanto').selectOption('1');
    await request.getByRole('button', { name: 'Accetta' }).click();
    const open = company.getByRole('region', { name: 'Accesso di SinfonIA', exact: true });
    await expect(open).toBeVisible();

    await page.reload();
    const notice = page.getByRole('region', { name: 'Accessi aperti' });
    await notice.getByRole('link', { name: 'Consulta' }).click();
    await expect(page.getByRole('region', { name: 'Pratiche' })).toBeVisible();
    await expect(page.getByText(/In tutto: \d+|Pagina 1 di/)).toBeVisible();
    await fitsAndPasses(page, 'reading');
    const parts = page.getByRole('navigation', { name: 'Parti concesse' }).getByRole('link');
    for (const name of await parts.allTextContents()) {
      await parts.filter({ hasText: name }).click();
      await expect(page.getByText('Caricamento…')).toBeHidden();
      await expect(page.getByRole('alert')).toBeHidden();
      await fitsAndPasses(page, name);
    }

    await company.getByRole('button', { name: 'Mostra che cosa è stato letto' }).first().click();
    await expect(company.getByText('Pratiche: elenco').first()).toBeVisible();
    await fitsAndPasses(company, 'log');
    await open.getByRole('button', { name: 'Chiudi l’accesso' }).click();
    await expect(open).toBeHidden();

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Accesso non aperto' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('gathers the changes of the functions before asking for a code', async ({ isMobile }) => {
  test.skip(isMobile, 'the same page');
  await openSection(page, 'Funzioni', 'Sezioni della console');
  await page.getByRole('searchbox', { name: 'Cerca' }).fill('Azienda E2E');
  const first = page
    .getByRole('checkbox', { name: /: la gestisce anche l’amministratore di Azienda E2E$/ })
    .first();
  await first.focus();
  await page.keyboard.press('Space');
  // The keyboard keeps its place in the table.
  await expect(first).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Una modifica da salvare' })).toBeVisible();
  expect(await accessibilityProblems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Annulla le modifiche' }).click();
  await expect(page.getByRole('heading', { name: 'Una modifica da salvare' })).toBeHidden();
});

test('sets the app up at the first entry of a technician', async ({
  browser,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, 'once for each run: the app stays on');
  const context = await browser.newContext(testInfo.project.use);
  const own = await context.newPage();
  await enterCode(own, TECHNICIAN);
  await expect(own.getByRole('img', { name: 'QR per l’app di autenticazione' })).toBeVisible();
  await own.getByText('Non riesci a inquadrarlo?').click();
  const key = ((await own.locator('details code').textContent()) ?? '').replace(/\s/g, '');
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...key].map((c) => letters.indexOf(c).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  // On a phone too it fits the screen.
  await own.setViewportSize({ width: 360, height: 740 });
  const fits = () =>
    own.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
  expect(await fits()).toBe(true);
  expect(await accessibilityProblems(own)).toEqual([]);
  await own.getByLabel(/Scrivi le 6 cifre/).fill(appCode(secret));
  await own.getByRole('button', { name: 'Attiva' }).click();
  const codes = own.getByRole('list', { name: 'Codici di recupero' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  // The next button is under the pointer now, and the check cannot read the colour it takes there
  // (color-mix): the pointer moves away first.
  await own.mouse.move(0, 0);
  await own.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
  expect(await fits()).toBe(true);
  expect(await accessibilityProblems(own)).toEqual([]);
  const recovery = (await codes.first().textContent()) ?? '';
  await own.getByRole('button', { name: /Li ho salvati/ }).click();
  await expect(own.getByRole('heading', { level: 1, name: 'Organizzazioni' })).toBeVisible();
  await context.close();

  // Another computer, without the phone: a recovery code opens it.
  const other = await browser.newContext(testInfo.project.use);
  const again = await other.newPage();
  await enterCode(again, TECHNICIAN);
  await again.getByRole('button', { name: /uso un codice di recupero/ }).click();
  await again.getByLabel('Codice di recupero').fill(recovery);
  await again.getByRole('button', { name: 'Entra', exact: true }).click();
  await expect(again.getByRole('heading', { level: 1, name: 'Organizzazioni' })).toBeVisible();
  await openSection(again, 'Sicurezza', 'Sezioni della console');
  await expect(again.getByText(/Codici di recupero ancora validi: 9 su 10/)).toBeVisible();
  await other.close();
});
