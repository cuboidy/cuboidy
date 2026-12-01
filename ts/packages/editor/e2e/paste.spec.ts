import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INLINE, tab } from './helpers.js';

// A model handed over on the clipboard (Paste, Ctrl+V, lib/paste-model) and
// the way back, Copy. The unit tests pin the checks; these pin what the
// page does — the model open, the reason when it is refused, the box to
// paste into when the browser will not read the clipboard, and the
// clipboard holding the same model minified after Copy.

const MODEL = readFileSync(resolve(INLINE, 'cuboidy.json'), 'utf8');

async function withClipboard(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
}

test('Paste opens the model on the clipboard', async ({ page }) => {
  await withClipboard(page, MODEL);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(tab(page, 'Parts')).toBeVisible();
  await expect(page.locator('.tree-name', { hasText: /^head$/ })).toBeVisible();
});

test('Ctrl+V on the start screen opens it too', async ({ page }) => {
  await withClipboard(page, MODEL);
  await page.locator('.dropzone').click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(tab(page, 'Parts')).toBeVisible();
});

test('a clipboard that holds no model says why and leaves the start screen', async ({ page }) => {
  await withClipboard(page, '{ "name": 42 }');
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(page.locator('.notice.error')).toContainText(
    'The model on the clipboard could not be opened: it is not a Cuboidy model',
  );
  await expect(tab(page, 'Parts')).toHaveCount(0);
});

test('a refused clipboard opens a box to paste into', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-write']);
  await page.addInitScript(() => {
    navigator.clipboard.readText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await page.goto('/');
  await page.evaluate((t) => navigator.clipboard.writeText(t), MODEL);
  await page.getByRole('button', { name: 'Paste' }).click();
  const box = page.getByRole('textbox', { name: 'Paste the model here' });
  await expect(box).toBeFocused();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(tab(page, 'Parts')).toBeVisible();
});

test('an old #model= address says to paste instead, and is cleared', async ({ page }) => {
  await page.goto('/#model=AAAA');
  await expect(page.locator('.notice')).toContainText('no longer opens a model carried in its address');
  expect(await page.evaluate(() => window.location.hash)).toBe('');
  await expect(tab(page, 'Parts')).toHaveCount(0);
});

test('Copy puts the same model on the clipboard, minified', async ({ page }) => {
  await withClipboard(page, MODEL);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(tab(page, 'Parts')).toBeVisible();
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(JSON.stringify(JSON.parse(MODEL)));
});

test('a refused clipboard shows the model selected, to copy by hand', async ({ page }) => {
  await withClipboard(page, MODEL);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(tab(page, 'Parts')).toBeVisible();
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await page.getByRole('button', { name: 'Copy' }).click();
  const box = page.getByRole('dialog', { name: 'Copy by hand' });
  await expect(box).toContainText('press Ctrl+C');
  const text = box.locator('textarea');
  await expect(text).toHaveValue(JSON.stringify(JSON.parse(MODEL)));
  expect(
    await text.evaluate(
      (t: HTMLTextAreaElement) => t.selectionEnd - t.selectionStart === t.value.length,
    ),
  ).toBe(true);
});

test('a one-file model downloads minified', async ({ page }) => {
  await withClipboard(page, MODEL);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(tab(page, 'Parts')).toBeVisible();
  await page.getByRole('button', { name: 'Export' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'Download cuboidy.json' }).click(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  expect(Buffer.concat(chunks).toString('utf8')).toBe(JSON.stringify(JSON.parse(MODEL)));
});
