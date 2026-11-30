import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { INLINE, tab } from './helpers.js';

// The editor opened from a link (`#model=`, lib/model-link) and the way
// back, Copy. The unit tests pin the decoding; these pin what the page
// does with it — the address cleared, the model open, the clipboard
// holding the same model minified, and the by-hand fallback.

const MODEL = readFileSync(resolve(INLINE, 'cuboidy.json'), 'utf8');
const linkTo = (text: string): string =>
  `/#model=${deflateRawSync(Buffer.from(text, 'utf8')).toString('base64url')}`;

test('a link opens its model and leaves the address clean', async ({ page }) => {
  await page.goto(linkTo(MODEL));
  await expect(tab(page, 'Parts')).toBeVisible();
  await expect(page.locator('.tree-name', { hasText: /^head$/ })).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toBe('');
});

test('a bad link says why and leaves the editor at its start', async ({ page }) => {
  await page.goto(linkTo('{ "name": 42 }'));
  await expect(page.locator('.notice.error')).toContainText(
    'The model in this link could not be opened: it is not a Cuboidy model',
  );
  await expect(tab(page, 'Parts')).toHaveCount(0);
  expect(await page.evaluate(() => window.location.hash)).toBe('');
});

test('Copy puts the same model on the clipboard, minified', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(linkTo(MODEL));
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(JSON.stringify(JSON.parse(MODEL)));
});

test('a refused clipboard shows the model selected, to copy by hand', async ({
  page,
}) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await page.goto(linkTo(MODEL));
  await page.getByRole('button', { name: 'Copy' }).click();
  const box = page.getByRole('dialog', { name: 'Copy by hand' });
  await expect(box).toContainText('press Ctrl+C');
  const text = box.locator('textarea');
  await expect(text).toHaveValue(JSON.stringify(JSON.parse(MODEL)));
  // Selected whole, so Ctrl+C is the only step left.
  expect(
    await text.evaluate(
      (t: HTMLTextAreaElement) => t.selectionEnd - t.selectionStart === t.value.length,
    ),
  ).toBe(true);
});

test('a one-file model downloads minified', async ({ page }) => {
  await page.goto(linkTo(MODEL));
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
