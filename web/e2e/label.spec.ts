/**
 * SPE F8b: the photo of a label up to a treatment of the field book, with the real server: the
 * photo is sent, read there, reviewed, and attached to the entry its save writes. The photo is
 * drawn with shapes only (the server of the tests has no fonts), so the number is written by the
 * person: the product then comes from the catalog. All invented (dato di prova).
 */
import { expect, test, type Page } from '@playwright/test';

import { accessibilityProblems, login, unique } from './helpers';

const GROWER = 'e2e.etichette@sinfonia.test';
let page: Page;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use);
  page = await context.newPage();
  await login(page, GROWER);
});
test.afterAll(async () => {
  await page.context().close();
});

/** Different at every call: the same file twice in a request would be refused. */
async function drawnPhoto() {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 960;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#d8d4c8';
    g.fillRect(0, 0, 1280, 960);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = i % 2 ? '#1f4d3a' : '#7a2b1c';
      g.fillRect((i % 8) * 160 + Math.random() * 40, Math.floor(i / 8) * 190 + 20, 90, 120);
    }
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  return { name: 'etichetta.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(data, 'base64') };
}

async function readLabel() {
  await page.getByRole('button', { name: 'Fotografa l’etichetta' }).click();
  await page.getByLabel('Scegli dalle foto').setInputFiles([await drawnPhoto()]);
  const photo = page.getByRole('img', { name: 'Foto 1 dell’etichetta' });
  await expect(photo).toBeVisible();
  // Drawn, not only in the page: the policy of the server lets a photo of the phone be shown.
  await expect
    .poll(() => photo.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBe(1280);
  expect(await accessibilityProblems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Leggi l’etichetta' }).click();
  await expect(page.getByRole('button', { name: 'Usa nel trattamento' })).toBeVisible({
    timeout: 45_000,
  });
  expect(await accessibilityProblems(page)).toEqual([]);
}

async function noSideways() {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('a photographed label becomes a treatment, with the photo attached', async () => {
  const crop = unique('Vite');
  await page.goto('./settore/field_book');
  await page.getByRole('button', { name: 'Nuova voce' }).click();
  await page.getByLabel('Tipo di voce').selectOption({ label: 'Trattamento fitosanitario' });
  await readLabel();
  await page.getByRole('button', { name: 'Scrivi: Numero di registrazione' }).click();
  await page.getByLabel('Numero di registrazione: valore giusto').fill('1');
  await page.getByRole('button', { name: 'Conferma', exact: true }).click();
  await expect(page.getByText('Rametto E2E (dato di prova)').first()).toBeVisible();
  await expect(page.getByText('Dal catalogo, con quello che hai scritto')).toHaveCount(2);
  await noSideways();
  await page.getByRole('button', { name: 'Usa nel trattamento' }).click();
  await expect(page.getByLabel('Prodotto commerciale *')).toHaveValue(
    'Rametto E2E (dato di prova)',
  );

  await page.getByLabel('Data *').fill('2026-05-04');
  await page
    .getByLabel(/^Appezzamento/)
    .last()
    .fill('Vigna di prova');
  await page
    .getByLabel(/^Coltura/)
    .last()
    .fill(crop);
  await page.getByLabel(/^Quantità/).fill('2,5');
  await page.getByLabel(/^Unità/).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Salva come bozza' }).click();
  await expect(page.getByRole('heading', { name: 'Nuova voce' })).toBeHidden();
  const row = page.getByRole('row').filter({ hasText: crop });
  await expect(row).toBeVisible();
  await expect(row.getByTitle('File allegati')).toContainText('1');
});

test('the same reader opens in the Mini App', async () => {
  await page.goto('./tg/settore/field_book');
  await page.getByRole('button', { name: 'Nuova voce' }).click();
  await page.getByLabel('Tipo di voce').selectOption({ label: 'Trattamento fitosanitario' });
  await readLabel();
  await noSideways();
  await page.getByRole('button', { name: 'Usa nel trattamento' }).click();
  await expect(page.getByText(/Compilato dall’etichetta/)).toBeVisible();
});
