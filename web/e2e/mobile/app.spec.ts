/**
 * M11-2 (docs/mobile/PIANO_M11.md): SinfonIA Mobile in a real browser, on a phone, against the
 * server of scripts/e2e/server.ts: a day of work, a colleague without permission, the network that
 * goes away, a new version. The codes are 5 per email and hour: one login each.
 */
import { expect, test, type Page } from '@playwright/test';

import { unique } from '../helpers';

import { enterApp, goTo, PHONE_ADMIN, PHONE_MEMBER, section, tell } from './helpers';

test.describe.configure({ mode: 'serial' });

let page: Page;
const practice = unique('Prova telefono');
const deadline = unique('Prova revisione');

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  await enterApp(page, PHONE_ADMIN);
});

test.afterAll(async () => {
  await page.context().close();
});

test('opens on the home of the organization', async () => {
  await expect(page.getByRole('heading', { level: 1, name: /Azienda Telefono E2E/ })).toBeVisible();
});

test('writes an entry of a register and finds it in the list', async () => {
  const holder = unique('Titolare di prova');
  await page.getByRole('button', { name: 'Moduli aziendali' }).click();
  await page.getByRole('link', { name: /Abilitazioni e patentini/ }).click();
  await page.getByRole('link', { name: 'Nuova voce' }).click();
  await page.getByLabel(/^Titolare/).fill(holder);
  await page.getByLabel(/^Tipo/).selectOption({ label: 'Abilitazione trattori' });
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText(holder).first()).toBeVisible();
  await goTo(page, '/moduli/trade_licenses');
  await expect(
    page.getByRole('list', { name: 'Voci' }).getByText(holder, { exact: false }),
  ).toBeVisible();
});

test('opens a practice from the assistant only after a yes, and sends it a document', async () => {
  await section(page, 'Assistente');
  await tell(page, `crea pratica ${practice}`);
  // Nothing is written before the confirmation.
  await section(page, 'Documenti');
  await page.getByPlaceholder('Cerca una pratica').fill(practice);
  await expect(page.getByText(/Nessuna pratica/)).toBeVisible();
  await expect(page.getByRole('link', { name: practice })).toHaveCount(0);
  await section(page, 'Assistente');
  await tell(page, 'sì');

  await section(page, 'Documenti');
  await page.getByPlaceholder('Cerca una pratica').fill(practice);
  await page.getByRole('link', { name: practice }).click();
  await expect(page.getByRole('heading', { level: 1, name: practice })).toBeVisible();
  await page.getByRole('button', { name: /^Manda (il|un altro) documento$/ }).click();
  await page.getByLabel('Scegli un file').setInputFiles({
    name: 'visura-di-prova.pdf',
    mimeType: 'application/pdf',
    buffer: smallPdf(practice),
  });
  await page.getByRole('button', { name: 'Manda', exact: true }).click();
  await expect(page.getByText('visura-di-prova.pdf').first()).toBeVisible();
});

test('takes a photo without leaving the app, and archives it', async () => {
  await section(page, 'Home');
  await page.getByRole('button', { name: 'Mostra a SinfonIA' }).click();
  await page.getByRole('button', { name: 'Scatta una foto' }).click();
  const camera = page.getByRole('dialog', { name: 'Scatta una foto' });
  // In the pictures of the drawn camera something moves: no two are the same.
  await camera.getByRole('button', { name: 'Scatta', exact: true }).click();
  await page.getByRole('button', { name: 'Rifai' }).click();
  await camera.getByRole('button', { name: 'Scatta', exact: true }).click();
  await expect(page.getByRole('img', { name: 'La foto scattata' })).toBeVisible();
  await page.getByRole('button', { name: 'Usa la foto' }).click();
  await expect(page.getByRole('img', { name: 'La foto scelta' })).toBeVisible();
  await page.getByRole('button', { name: /Archivia nei Documenti/ }).click();
  await expect(page.getByRole('heading', { name: 'Documento inviato' })).toBeVisible({
    timeout: 40_000,
  });
  await page.getByRole('link', { name: 'Vedi i file' }).click();
  await expect(
    page
      .getByRole('list', { name: 'File' })
      .getByText(/^foto-\d{4}-/)
      .first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Pratiche', exact: true }).click();
});

test('archives a photo from the camera of the phone, also heavier than what the server takes', async () => {
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 1200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#e8e4da';
    context.fillRect(0, 0, 1600, 1200);
    context.fillStyle = '#1c2a3a';
    // Different at every run: the archive says when it already has the same file.
    for (let i = 0; i < 12; i += 1) {
      context.fillRect(Math.random() * 1400, Math.random() * 1000, 160, 90);
    }
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  // As heavy as a picture of a recent phone: what follows the end of a JPEG is not read.
  const buffer = Buffer.concat([Buffer.from(photo, 'base64'), Buffer.alloc(11 * 1024 * 1024)]);
  await section(page, 'Home');
  await page.getByRole('button', { name: 'Mostra a SinfonIA' }).click();
  await page.getByRole('button', { name: 'Scatta una foto' }).click();
  await page
    .getByLabel('Usa la fotocamera del telefono')
    .setInputFiles({ name: `${unique('scatto')}.jpg`, mimeType: 'image/jpeg', buffer });
  await page.getByRole('button', { name: /Archivia nei Documenti/ }).click();
  await expect(page.getByRole('heading', { name: 'Documento inviato' })).toBeVisible({
    timeout: 40_000,
  });
  await page.getByRole('link', { name: 'Vedi i file' }).click();
  await expect(
    page
      .getByRole('list', { name: 'File' })
      .getByText(/^scatto/)
      .first(),
  ).toBeVisible();
  // The page remembers the tab: the next tests look for a practice.
  await page.getByRole('button', { name: 'Pratiche', exact: true }).click();
});

test('creates a deadline said in plain words, after a yes', async () => {
  const day = new Date(Date.now() + 6 * 86_400_000).toLocaleDateString('it-IT', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Europe/Rome',
  });
  await section(page, 'Assistente');
  await tell(page, `crea una scadenza per ${deadline} il ${day}`);
  await section(page, 'Attività');
  await expect(page.getByRole('heading', { level: 1, name: 'Attività' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(deadline)).toHaveCount(0);
  await section(page, 'Assistente');
  await tell(page, 'sì');
  await section(page, 'Attività');
  await expect(page.getByText(deadline)).toBeVisible();
});

test('a colleague without permission does not see that practice', async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use);
  const colleague = await context.newPage();
  await enterApp(colleague, PHONE_MEMBER);
  await section(colleague, 'Documenti');
  await colleague.getByPlaceholder('Cerca una pratica').fill(practice);
  await expect(colleague.getByText(/Nessuna pratica/)).toBeVisible();
  await expect(colleague.getByText(practice)).toHaveCount(0);
  // Nor from its address.
  const id = await practiceId(page);
  await goTo(colleague, `/pratiche/${id}`);
  await expect(colleague.getByRole('alert')).toBeVisible();
  await expect(colleague.getByText(practice)).toHaveCount(0);
  await context.close();
});

test('says when a new version is out and updates only when asked', async () => {
  await section(page, 'Home');
  await page.clock.install();
  await page.reload();
  await expect(page.getByRole('navigation')).toBeVisible();
  // The page of the server now names another program file.
  await page.route('**/m/', async (route) => {
    if (route.request().isNavigationRequest()) return route.fallback();
    const answer = await route.fetch();
    const html = (await answer.text()).replace(/assets\/index-[\w-]+\.js/, 'assets/index-NUOVA.js');
    return route.fulfill({ response: answer, body: html });
  });
  await page.clock.fastForward('31:00');
  await expect(page.getByText(/C.è una nuova versione/)).toBeVisible();
  await page.getByRole('button', { name: 'Più tardi' }).click();
  await expect(page.getByText(/C.è una nuova versione/)).toHaveCount(0);
  await page.unroute('**/m/');
});

test('opens without network after one opening, and resumes when it is back', async () => {
  const ready = await page.evaluate(() =>
    Promise.race([
      navigator.serviceWorker.ready.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
    ]),
  );
  // As for the dashboard (installable.spec.ts): the Chromium of the CI may not register it.
  test.skip(!ready && !!process.env.CI, 'service worker not registered in the CI');
  expect(ready).toBe(true);
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByText('Servizio non raggiungibile')).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByRole('heading', { level: 1, name: /Azienda Telefono E2E/ })).toBeVisible();
});

/** The id of the practice, from its link. */
async function practiceId(from: Page): Promise<string> {
  await section(from, 'Documenti');
  await from.getByPlaceholder('Cerca una pratica').fill(practice);
  const href = await from.getByRole('link', { name: practice }).getAttribute('href');
  return href!.split('/').pop()!;
}

/** A PDF of one page, different at every run: the server refuses the same file twice. */
function smallPdf(text: string): Buffer {
  const content = `BT /F1 12 Tf 40 780 Td (${text}, dato di prova) Tj ET`;
  return Buffer.from(
    `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${content.length}>>stream
${content}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`,
    'latin1',
  );
}
