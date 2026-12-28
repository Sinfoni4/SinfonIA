import { expect, type Page } from '@playwright/test';

/** The accounts of scripts/e2e/mobile-seed.ts. */
export const PHONE_ADMIN = 'e2e.telefono@sinfonia.test';
export const PHONE_MEMBER = 'e2e.telefono.socio@sinfonia.test';

/** Logs in with the development code shown on screen; who has two organizations is asked which. */
export async function enterApp(page: Page, email: string): Promise<void> {
  await enterCode(page, email);
  const farm = page.getByRole('button', { name: /Azienda Telefono E2E/ });
  await expect(page.getByRole('navigation').or(farm).first()).toBeVisible();
  if (await farm.isVisible()) await farm.click();
  await expect(page.getByRole('navigation')).toBeVisible();
}

export async function enterCode(page: Page, email: string): Promise<void> {
  await page.goto('/m/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Ricevi il codice' }).click();
  const note = page.getByText(/il codice è \d{6}/);
  await expect(note).toBeVisible();
  const code = /(\d{6})/.exec((await note.textContent()) ?? '')?.[1];
  if (!code) throw new Error('No development code on screen');
  await page.getByLabel('Codice').fill(code);
  await page.getByRole('button', { name: 'Entra' }).click();
}

/** Opens a section from the bar at the bottom. */
export async function section(page: Page, name: string): Promise<void> {
  const link = page.getByRole('navigation').getByRole('link', { name, exact: true });
  await link.click();
  // The new page is drawn: what is looked for next is not found in the one just left.
  await expect(link).toHaveAttribute('aria-current', 'page');
}

/** Moves inside the app without reloading it. */
export async function goTo(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    window.history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  }, `/m${path}`);
}

/** Writes to the assistant and waits for its answer. */
export async function tell(page: Page, text: string): Promise<string> {
  const log = page.getByRole('log', { name: 'Conversazione' });
  // Counting does not wait: the page may still be the previous one.
  await expect(log).toBeVisible();
  const answers = log.getByRole('listitem').filter({ hasText: /^Assistente: / });
  const before = await answers.count();
  await page.getByLabel('Messaggio per l’assistente').fill(text);
  await page.getByRole('button', { name: 'Invia' }).click();
  await expect(answers).toHaveCount(before + 1);
  return (await answers.last().textContent()) ?? '';
}
