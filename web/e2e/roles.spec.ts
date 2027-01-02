/**
 * A4-1: with every kind of role, what the pages show can be opened. One person in an invented farm
 * with every module on gets one role after the other (scripts/e2e/role-seed.ts), opens all the
 * sections of the menu with their tabs, a practice and the Telegram Mini App: the server must
 * never answer «non permesso».
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { enterCode } from './helpers';

const PERSON = 'e2e.ruoli@sinfonia.test';

/** What each role must see and must not, next to the rule that holds for all. */
const ROLES: Array<{ role: string; sees: string[]; hidden: string[] }> = [
  {
    role: 'amministratore',
    sees: ['Persone', 'Attività', 'Adesioni', 'Impostazioni', 'Bacheca', 'Terreni'],
    hidden: [],
  },
  {
    role: 'operatore',
    sees: ['Bacheca', 'Richieste', 'Assistenza', 'Terreni'],
    hidden: ['Persone', 'Attività', 'Adesioni', 'Impostazioni'],
  },
  {
    role: 'collaboratore',
    sees: ['Pratiche', 'Archivio', 'Terreni'],
    hidden: ['Bacheca', 'Richieste', 'Assistenza', 'Persone', 'Impostazioni', 'Dati raccolti'],
  },
  { role: 'agronomo', sees: ['Terreni'], hidden: ['Persone', 'Impostazioni', 'Assistenza'] },
  { role: 'revisore', sees: [], hidden: ['Impostazioni'] },
  {
    role: 'auditor',
    sees: ['Persone', 'Attività', 'Archivio'],
    hidden: ['Impostazioni', 'Adesioni', 'Assistenza'],
  },
  { role: 'sola lettura', sees: ['Pratiche'], hidden: ['Bacheca', 'Persone', 'Assistenza'] },
  {
    role: 'ufficio amministrativo',
    sees: ['Pratiche', 'Archivio'],
    hidden: ['Persone', 'Impostazioni', 'Terreni', 'Assistenza', 'HACCP e autocontrollo'],
  },
  {
    role: 'operatore di reparto',
    sees: ['Pratiche', 'HACCP e autocontrollo'],
    hidden: ['Archivio', 'Persone', 'Impostazioni', 'Terreni', 'Assistenza'],
  },
  {
    role: 'lettore',
    sees: ['Pratiche', 'Archivio', 'Terreni'],
    hidden: ['Persone', 'Impostazioni', 'Assistenza'],
  },
  {
    role: 'direttore',
    sees: ['Pratiche', 'Archivio', 'Attività', 'Assistenza'],
    hidden: ['Persone', 'Impostazioni', 'Adesioni'],
  },
  {
    role: 'socio lavoratore',
    sees: ['Pratiche', 'Archivio'],
    hidden: ['Bacheca', 'Persone', 'Assistenza', 'Terreni', 'HACCP e autocontrollo'],
  },
  {
    role: 'socio non lavoratore',
    sees: ['Archivio'],
    hidden: ['Pratiche', 'Bacheca', 'Persone', 'Assistenza', 'Terreni', 'Scadenze'],
  },
  {
    role: 'consulente',
    sees: ['Pratiche'],
    hidden: ['Archivio', 'Persone', 'Assistenza', 'Terreni', 'Scadenze'],
  },
  {
    role: 'sportello',
    sees: ['Pratiche', 'Assistenza'],
    hidden: ['Archivio', 'Persone', 'Terreni', 'Scadenze'],
  },
  {
    role: 'segreteria',
    sees: ['Archivio', 'Assistenza'],
    hidden: ['Pratiche', 'Persone', 'Impostazioni', 'Terreni'],
  },
  {
    role: 'solo un modulo',
    sees: ['HACCP e autocontrollo'],
    hidden: ['Pratiche', 'Bacheca', 'Archivio', 'Terreni', 'Deleghe', 'Richieste', 'Scadenze'],
  },
  {
    role: 'solo le proprie cose',
    sees: ['Pratiche', 'Terreni'],
    hidden: ['Bacheca', 'Persone', 'Assistenza'],
  },
  {
    role: 'pratiche senza documenti',
    sees: ['Pratiche', 'Bacheca'],
    hidden: ['Archivio', 'Da verificare', 'Richieste', 'Scadenze', 'Terreni'],
  },
  {
    role: 'solo la gestione',
    sees: ['Persone', 'Impostazioni'],
    hidden: ['Pratiche', 'Attività', 'Adesioni', 'Terreni'],
  },
];

function give(role: string): void {
  const done = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/e2e/role-seed.ts', role], {
    cwd: path.resolve('..'),
    stdio: 'inherit',
  });
  if (done.status !== 0) throw new Error(`Ruolo di prova «${role}» non assegnato`);
}

/** Opens every tab of the page: what it loads is asked only then. */
async function openTabs(page: Page): Promise<void> {
  const tabs = page.locator('#contenuto nav.tabs button');
  for (let i = 0; i < (await tabs.count()); i += 1) {
    await tabs.nth(i).click();
    await page.waitForLoadState('networkidle');
  }
}

test.describe.configure({ mode: 'serial' });
// The sections are the same on a phone: once is enough.
test.skip(({ isMobile }) => isMobile, 'solo sul computer');

let page: Page;
const refused: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  give('amministratore');
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  page.on('response', (r) => {
    if (r.status() === 403)
      refused.push(`${new URL(page.url()).pathname}: ${r.request().method()} ${r.url()}`);
  });
  await enterCode(page, PERSON);
  await expect(page.getByRole('heading', { level: 1, name: /Azienda Ruoli/ })).toBeVisible();
});

test.afterAll(async () => {
  await page.context().close();
});

for (const { role, sees, hidden } of ROLES) {
  test(`shows to «${role}» only what can be opened`, async () => {
    test.setTimeout(180_000);
    give(role);
    await page.goto('./');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: /Azienda Ruoli/ })).toBeVisible();
    await page.waitForLoadState('networkidle');
    refused.length = 0;

    const toggle = page.getByRole('button', { name: 'Menu', exact: true });
    if (await toggle.isVisible()) await toggle.click();
    const menu = page.getByRole('navigation', { name: 'Sezioni', exact: true });
    await expect(menu).toBeVisible();
    const links = await menu.getByRole('link').evaluateAll((all) =>
      all.map((a) => ({
        name: a.textContent?.trim() ?? '',
        href: (a as HTMLAnchorElement).href,
      })),
    );
    const names = links.map((l) => l.name);
    expect.soft(names).toEqual(expect.arrayContaining(sees));
    expect.soft(names.filter((n) => hidden.includes(n))).toEqual([]);

    // The links inside the pages too: the home sends to the pages of its boxes.
    const inside = await page
      .locator('#contenuto a[href*="/app/"]')
      .evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    for (const href of new Set([...links.map((l) => l.href), ...inside])) {
      await page.goto(href);
      await expect(page.locator('#contenuto')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await openTabs(page);
    }
    if (names.includes('Pratiche')) {
      await page.goto('./pratiche');
      await page.locator('#contenuto').getByRole('link', { name: 'Pratica propria' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Pratica propria' })).toBeVisible();
      await page.waitForLoadState('networkidle');
    }

    // The Mini App, with the same session.
    await page.goto('./tg');
    await expect(page.locator('main.ma .ma-home')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const screens = await page
      .locator('main.ma a[href*="/app/tg"]')
      .evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    await page.getByRole('button', { name: 'Altre azioni' }).click();
    const modules = await page
      .locator('.ma-sheet h3 ~ button strong')
      .evaluateAll((all) => all.map((b) => b.textContent ?? ''));
    await page.getByRole('button', { name: 'Chiudi', exact: true }).click();
    for (const href of new Set(screens)) {
      await page.goto(href);
      await page.waitForLoadState('networkidle');
    }
    for (const name of modules) {
      await page.goto('./tg');
      await page.getByRole('button', { name: 'Altre azioni' }).click();
      await page.locator('.ma-sheet').getByRole('button', { name }).first().click();
      await page.waitForLoadState('networkidle');
    }

    // Soft: the other roles are tried all the same.
    expect.soft([...new Set(refused)]).toEqual([]);
  });
}
