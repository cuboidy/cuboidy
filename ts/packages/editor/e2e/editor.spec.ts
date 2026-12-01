import { expect, test } from '@playwright/test';
import { EXTENSIONS, INLINE, MULTIFILE, REST_VISIBILITY, loadFolder, openTab, tab } from './helpers.js';

// Editor E2E regression suite (audit D-1). Covers the workflows the
// 2026-07-10 audit flagged as untested and the A-6 text/AST races. Those
// races used to be a debounce-timing problem; text is now parsed as it is
// typed, so what these pin down is that a structural edit always works
// from the AST of the text currently on screen. the multi-file corpus model doubles as the fixture:
// a multi-file package (geometry list + external palette).

test('a multi-file model loads all parts with no errors', async ({ page }) => {
  await loadFolder(page, MULTIFILE);

  await openTab(page, 'Parts');
  // All six parts across body.json + limbs.json load through the shared
  // project layer.
  for (const part of ['body', 'head', 'arm-l', 'arm-r', 'leg-l', 'leg-r']) {
    await expect(
      page.locator('.tree-name', { hasText: new RegExp(`^${part}$`) }),
    ).toBeVisible();
  }

  // Console panel reports no project errors.
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

test('A-6: structural edit right after typing keeps the typed text', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'body.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();

  // Type a voxel change (arm-l hand row "1." → "11").
  const typed = original.replace('"1."', '"11"');
  expect(typed).not.toBe(original);
  await textarea.fill(typed);

  // Immediately rename a part (structural edit → serializes the AST). The
  // text was parsed as it was typed, so the rename works from THAT AST.
  await openTab(page, 'Parts');
  await page
    .locator('.tree-name', { hasText: /^head$/ })
    .dblclick();
  const rename = page.getByLabel('Rename head');
  await rename.fill('noggin');
  await rename.press('Enter');

  // The rename landed…
  await expect(
    page.locator('.tree-name', { hasText: /^noggin$/ }),
  ).toBeVisible();
  // …AND the just-typed voxel edit survived the re-serialize. A stale
  // pre-typing AST would have overwritten it.
  await openTab(page, 'body.json');
  await expect(textarea).toHaveValue(/"11"/);
  await expect(textarea).toHaveValue(/noggin/);
});

test('A-6: a broken source text blocks structural edits, not just aborts them', async ({
  page,
}) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'body.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();

  // Break the document (drop arm-l's required `size`). The text stays
  // well-formed JSON, so this exercises schema rejection rather than a
  // tokenizer failure. No fake clock: the text is parsed as it is typed,
  // so the error is known before the next interaction can start.
  const broken = original.replace(/^ +"size": \[2, 3, 1\],\r?\n/m, '');
  expect(broken).not.toBe(original);
  await textarea.fill(broken);

  // The error is reported, naming the line the broken part starts on (a
  // schema error knows only a document path, so the reader maps it back).
  const banner = page.locator('.parse-error-banner');
  await expect(banner).toBeVisible();
  const partLine = broken.slice(0, broken.indexOf('"name": "arm-l"')).split('\n')
    .length;
  await expect(banner).toHaveText(
    new RegExp(`line ${partLine - 1}: parts\\.2\\.size:`),
  );

  // A structural edit is now UNAVAILABLE rather than merely rejected: the
  // rename affordance never opens, because the gate reads the current
  // text's parse state instead of a pending timer.
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).dblclick();
  await expect(page.getByLabel('Rename head')).toHaveCount(0);
  await expect(page.locator('.tree-name', { hasText: /^head$/ })).toBeVisible();

  // …and the broken text is preserved verbatim.
  await openTab(page, 'body.json');
  await expect(textarea).toHaveValue(broken);
});

test('A-6: undo right after editing a non-primary file stays consistent', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Files');
  await page.locator('.file-tree').getByText('limbs.json').click();
  await openTab(page, 'limbs.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();

  // Edit a NON-primary file, then undo. Text and derived state move
  // together in one history entry, so the restore cannot leave an AST
  // from the edited text sitting on the restored text. (Blur first: the
  // app-level Ctrl+Z intentionally defers to the browser's native undo
  // while a text field has focus.)
  await textarea.fill(original.replace('leg-l', 'leg-x'));
  await textarea.blur();
  await page.keyboard.press('Control+z');

  await expect(textarea).toHaveValue(original);
  await openTab(page, 'Parts');
  await expect(
    page.locator('.tree-name', { hasText: /^leg-l$/ }),
  ).toBeVisible();
});

// The regression this suite was extended for: an edit path that is NOT
// gated by a disabled control. PartTree's drag-reparent is enabled
// whenever a manifest exists, so it is the one way to reach a manifest
// write with a broken manifest on screen. It used to clobber the typed
// text, because the guard asked whether a debounce timer was pending
// rather than whether the text parsed.
test('A-6: a drag-reparent cannot clobber broken manifest text', async ({
  page,
}) => {
  const row = (name: string) =>
    page.locator('.tree-row').filter({
      has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }),
    });

  await loadFolder(page, MULTIFILE);
  await openTab(page, 'cuboidy.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();

  // Break the manifest: schema-invalid but well-formed JSON.
  const broken = original.replace('"name": "multifile"', '"name": 42');
  expect(broken).not.toBe(original);
  await textarea.fill(broken);
  await expect(page.locator('.parse-error-banner')).toBeVisible();

  // Reparent by drag. PartTree's dndEnabled only checks that a manifest
  // exists, so nothing stops the gesture — the handler has to refuse.
  await openTab(page, 'Parts');
  await row('leg-l').dragTo(row('head'));

  // The reparent did NOT happen: head gains no children.
  await expect(row('head').locator('.tree-caret-btn')).toHaveCount(0);

  // …and the typed text survives verbatim.
  await openTab(page, 'cuboidy.json');
  await expect(textarea).toHaveValue(broken);
});

test('lint findings appear in the Console and follow the edit', async ({ page }) => {
  // Core's lint runs in the CLI; until now the editor never called it, so
  // the one place a model is authored was the one place that could not say
  // the model was wrong. The finding must also track the CURRENT text, not
  // a snapshot from load time.
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Console');
  // `.panel-empty` is shared by every panel's empty state, so scope to the
  // Console's own.
  await expect(page.locator('.console-empty')).toBeVisible();

  // Push `body`'s pivot far outside its 4x4x2 grid — W01.
  await openTab(page, 'body.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();
  const broken = original.replace(
    '"name": "body",',
    '"name": "body",\n      "pivot": { "pos": [99, 0, 0] },',
  );
  expect(broken).not.toBe(original);
  await textarea.fill(broken);

  await openTab(page, 'Console');
  const entry = page.locator('.console-entry');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('outside grid bounds');
  await expect(entry.locator('.console-rule')).toHaveText('[W01]');
  await expect(entry.locator('.console-source')).toHaveText('body.json');
  // A warning, not an error: the model still loads.
  await expect(entry).toHaveClass(/warning/);

  // Undo the edit and the finding goes away.
  await openTab(page, 'body.json');
  await textarea.fill(original);
  await openTab(page, 'Console');
  // `.panel-empty` is shared by every panel's empty state, so scope to the
  // Console's own.
  await expect(page.locator('.console-empty')).toBeVisible();
});

test('a cross-file lint finding is attributed to the project', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  // Name a part in the manifest that no geometry file defines.
  await openTab(page, 'cuboidy.json');
  const textarea = page.locator('.source-textarea').first();
  const original = await textarea.inputValue();
  const withGhost = original.replace(
    '"parts": [',
    '"parts": [ { "name": "ghost" },',
  );
  expect(withGhost).not.toBe(original);
  await textarea.fill(withGhost);

  await openTab(page, 'Console');
  const entry = page.locator('.console-entry');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('ghost');
  await expect(entry.locator('.console-source')).toHaveText('<cross-file>');
  await expect(entry).toHaveClass(/error/);
});

// SPEC §6.12 — a socket's name lives in the geometry file and its
// publication in the manifest, so every socket edit has to move both or
// leave the package with a cross-file error (§11.6). This drives the whole
// life cycle through the UI, checking cuboidy.json after each step.
test('publishing a socket keeps the manifest in step with the geometry', async ({
  page,
}) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).click();
  await openTab(page, 'Properties');

  // Declare a socket. Geometry only so far — nothing published.
  await page.locator('.socket-add').click();
  await expect(page.getByLabel('Socket name')).toHaveValue('socket1');
  await openTab(page, 'cuboidy.json');
  const manifestText = page.locator('.source-textarea').first();
  await expect(manifestText).not.toHaveValue(/"sockets"/);

  // Publish it under a name that is NOT the socket's own — publication is
  // an alias, so the two must be tracked separately.
  await openTab(page, 'Properties');
  const published = page.getByLabel('Published name for socket socket1');
  await expect(published).toHaveValue('');
  await published.fill('headwear');
  await published.press('Enter');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"headwear"/);
  await expect(manifestText).toHaveValue(/"part": "head"/);
  await expect(manifestText).toHaveValue(/"socket": "socket1"/);
  // Written where §6.1 puts it, not appended after the animations block.
  await expect(manifestText).toHaveValue(/"sockets"[\s\S]*"animations"/);

  // Renaming the socket retargets the publication; the published name is
  // what consumers hold, so it must NOT change.
  await openTab(page, 'Properties');
  const socketName = page.getByLabel('Socket name');
  await socketName.fill('crest');
  await socketName.press('Enter');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"socket": "crest"/);
  await expect(manifestText).toHaveValue(/"headwear"/);

  // Renaming the PART retargets it too.
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).dblclick();
  const rename = page.getByLabel('Rename head');
  await rename.fill('noggin');
  await rename.press('Enter');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"part": "noggin"/);

  // No cross-file error at any point — the two files never disagreed.
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);

  // Removing the socket removes its publication, and the now-empty map is
  // dropped rather than written as `"sockets": {}`.
  await openTab(page, 'Properties');
  await page.getByRole('button', { name: 'Remove socket' }).click();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).not.toHaveValue(/"sockets"/);
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §6.13 / §3 — a model whose every part's geometry lives in the
// manifest. The editor's whole document model is keyed by file path, so
// the thing under test is that a part with NO file still loads, renders,
// lints and edits.
test('a single-file model loads, renders and edits', async ({ page }) => {
  await loadFolder(page, INLINE);

  // Both inline parts are in the tree.
  await openTab(page, 'Parts');
  for (const part of ['body', 'head']) {
    await expect(
      page.locator('.tree-name', { hasText: new RegExp(`^${part}$`) }),
    ).toBeVisible();
  }

  // No geometry file exists, so the Files tree shows only cuboidy.json.
  await openTab(page, 'Files');
  await expect(page.locator('.tree-name', { hasText: /^voxels\.json$/ })).toHaveCount(0);

  // Nothing wrong with it — in particular no "cannot read voxels.json",
  // which the ["voxels.json"] default would have produced.
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);

  // Editing an inline part's geometry rewrites the MANIFEST.
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).click();
  await openTab(page, 'Properties');
  const sizeW = page.getByLabel('w', { exact: true });
  await sizeW.fill('5');
  await sizeW.blur();
  await openTab(page, 'cuboidy.json');
  await expect(page.locator('.source-textarea').first()).toHaveValue(/"size": \[\s*5/);
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §6.15 — the model's one-line description. Optional: empty is not a
// value (`wrong-arity`), so clearing the field must drop the key.
test('the model description is written, kept to one line, and cleared', async ({
  page,
}) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Model');
  const field = page.getByLabel('Model description');
  await expect(field).toHaveValue('');

  // A pasted line break becomes a space; Enter commits rather than breaking.
  await field.fill('A small robot\nwith a round head.');
  await expect(field).toHaveValue('A small robot with a round head.');
  await field.press('Enter');

  await openTab(page, 'cuboidy.json');
  const manifestText = page.locator('.source-textarea').first();
  await expect(manifestText).toHaveValue(
    /"description": "A small robot with a round head\."/,
  );
  // Seated after the name, not appended at the end.
  await expect(manifestText).toHaveValue(/"name"[^\n]*\n[\s\S]*"description"[\s\S]*"parts"/);

  // Never more than §6.15's 200 code points.
  await openTab(page, 'Model');
  await field.fill('x'.repeat(250));
  await expect(field).toHaveValue('x'.repeat(200));
  await field.press('Escape');
  await expect(field).toHaveValue('A small robot with a round head.');

  // Empty removes the key.
  await field.fill('');
  await field.press('Enter');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).not.toHaveValue(/"description"/);

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §6.2 — a part's rest scale. Every factor must be > 0 and absent means
// [1,1,1], so the checkbox writes and drops the field, and a zero or a
// negative never reaches the file.
test('a part rest scale is written, refused when not positive, and dropped', async ({
  page,
}) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).click();
  await openTab(page, 'Properties');

  const toggle = page.locator('.property-check:has(> span:text-is("scale")) input');
  await toggle.check();
  const x = page
    .locator('.property-check:has(> span:text-is("scale")) + .property-position input')
    .first();
  await expect(x).toHaveValue('1');

  const manifestText = page.locator('.source-textarea').first();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"scale": \[\s*1,\s*1,\s*1\s*\]/);

  await openTab(page, 'Properties');
  await x.fill('0.5');
  await x.press('Enter');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"scale": \[\s*0\.5,\s*1,\s*1\s*\]/);

  // Zero and negatives are `invalid-value`: the field snaps back.
  for (const bad of ['0', '-2']) {
    await openTab(page, 'Properties');
    await x.fill(bad);
    await x.press('Enter');
    await expect(x).toHaveValue('0.5');
  }
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"scale": \[\s*0\.5,\s*1,\s*1\s*\]/);

  await openTab(page, 'Properties');
  await toggle.uncheck();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).not.toHaveValue(/"scale"/);

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §6.14 — open boundaries at both scopes. Planes are written in the
// spec's order whatever order they were switched on in, and none open drops
// the key: an empty list is `invalid-value`.
test('open boundaries are toggled at model and part scope', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  const manifestText = page.locator('.source-textarea').first();

  await openTab(page, 'Model');
  const model = page.getByRole('group', { name: 'Model open boundaries' });
  await model.getByRole('button', { name: '+z' }).click();
  await model.getByRole('button', { name: '−x' }).click();
  await expect(model.getByRole('button', { name: '+z' })).toHaveAttribute('aria-pressed', 'true');
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(/"openBoundaries": \[\s*"-x",\s*"\+z"\s*\]/);

  await openTab(page, 'Model');
  await model.getByRole('button', { name: '+z' }).click();
  await model.getByRole('button', { name: '−x' }).click();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).not.toHaveValue(/"openBoundaries"/);

  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^head$/ }).click();
  await openTab(page, 'Properties');
  const part = page.getByRole('group', { name: 'Part open boundaries' });
  await part.getByRole('button', { name: '+y' }).click();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).toHaveValue(
    /"name": "head"[^}]*"openBoundaries": \[\s*"\+y"\s*\]/,
  );

  await openTab(page, 'Properties');
  await part.getByRole('button', { name: '+y' }).click();
  await openTab(page, 'cuboidy.json');
  await expect(manifestText).not.toHaveValue(/"openBoundaries"/);

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §7.13 — the region view. The toggle only shows regions, so while it
// is on the voxel tools are locked (their colours are hidden); regions are
// painted with a tool of their own, which shows the colours for as long as
// it is in hand.
test('the region view locks the voxel tools; the region tool shows it by itself', async ({
  page,
}) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Regions');
  await expect(page.getByText('No part has regions yet.')).toBeVisible();

  const voxelTools = ['Add voxels', 'Erase voxels', 'Paint voxels'].map((name) =>
    page.getByRole('button', { name }),
  );
  const toggle = page.getByLabel('Colour the preview by region');
  await page.getByRole('button', { name: 'Colour the model by region' }).click();
  await expect(toggle).toBeChecked();
  for (const t of voxelTools) await expect(t).toBeDisabled();
  await toggle.uncheck();
  for (const t of voxelTools) await expect(t).toBeEnabled();

  // The tool turns the colours on, and putting it down turns them off.
  const regionTool = page.getByRole('button', { name: 'Paint regions' });
  await regionTool.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('option', { name: 'none' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole('option', { name: 'none' })).toHaveCount(0);

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §7.13 — a region made in the panel exists in the editor until a cell
// is painted with it (the file cannot hold an empty region), is checked as a
// §5 name, and puts the Paint regions tool in hand with it picked.
test('a new region is named, checked, and picked for the region tool', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  await openTab(page, 'Regions');

  await page.getByRole('button', { name: 'New region' }).click();
  const name = page.getByLabel('New region name');
  await name.fill('9lives');
  await expect(page.getByText('starting with a letter or _')).toBeVisible();
  await name.fill('hair');
  await name.press('Enter');

  await expect(page.locator('.region-row', { hasText: 'hair' })).toContainText('not painted yet');
  await expect(page.getByRole('button', { name: 'Paint regions' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('option', { name: 'hair' })).toHaveAttribute('aria-selected', 'true');

  // A second one, made from the strip over the preview; the same name twice
  // is refused there too.
  const strip = page.locator('.region-strip');
  await strip.getByRole('button', { name: 'New region' }).click();
  const stripName = strip.getByLabel('New region name');
  await stripName.fill('hair');
  await expect(strip.getByText('There is already a region with that name')).toBeVisible();
  await stripName.fill('skin');
  await stripName.press('Enter');
  await expect(page.getByRole('option', { name: 'skin' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.region-row', { hasText: 'skin' })).toHaveCount(1);

  // Nothing was painted, so the file has no regions.
  await openTab(page, 'body.json');
  await expect(page.locator('.source-textarea').first()).not.toHaveValue(/"regions"/);
});

// SPEC §7.13 — regions are model-wide, so renaming or deleting one rewrites
// every file it is written in, as one undo step.
test('a region is renamed and deleted across files, each as one undo', async ({ page }) => {
  await loadFolder(page, MULTIFILE);
  const source = page.locator('.source-textarea').first();
  // Put `skin` on a part in each geometry file, by hand in the source.
  for (const [file, part] of [
    ['body.json', 'head'],
    ['limbs.json', 'leg-l'],
  ] as const) {
    await openTab(page, 'Files');
    await page.locator('.tree-name', { hasText: new RegExp(`^${file.replace('.', '\.')}$`) }).dblclick();
    await openTab(page, file);
    const doc = JSON.parse(await source.inputValue()) as { parts: { name: string; regions?: string }[] };
    doc.parts.find((p) => p.name === part)!.regions = 'skin';
    await source.fill(JSON.stringify(doc, null, 2));
  }

  await openTab(page, 'Regions');
  const row = page.locator('.region-row', { hasText: 'skin' });
  await expect(row).toContainText('2 parts');

  await row.locator('.region-name').dblclick();
  const rename = page.getByLabel('Rename region skin');
  await rename.fill('flesh');
  await rename.press('Enter');
  await expect(page.locator('.region-row', { hasText: 'flesh' })).toContainText('2 parts');
  for (const file of ['body.json', 'limbs.json']) {
    await openTab(page, file);
    await expect(source).toHaveValue(/"regions": "flesh"/);
  }

  // One undo brings the old name back in both files.
  await page.keyboard.press('Control+z');
  for (const file of ['body.json', 'limbs.json']) {
    await openTab(page, file);
    await expect(source).toHaveValue(/"regions": "skin"/);
  }

  await openTab(page, 'Regions');
  await page.locator('.region-row', { hasText: 'skin' }).hover();
  await page.getByRole('button', { name: 'Delete region skin' }).click();
  await expect(page.getByText('No part has regions yet.')).toBeVisible();
  for (const file of ['body.json', 'limbs.json']) {
    await openTab(page, file);
    await expect(source).not.toHaveValue(/"regions"/);
  }

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// SPEC §6.16 — a consumer's own data. The editor shows it and never writes
// into it: it rides through a duplicate and a rename, and stays as written.
test('extensions are shown read-only and carried by duplicate and rename', async ({
  page,
}) => {
  await loadFolder(page, EXTENSIONS);
  const manifest = async () => {
    await openTab(page, 'cuboidy.json');
    const text = await page.locator('.source-textarea').first().inputValue();
    return JSON.parse(text) as {
      extensions?: unknown;
      parts: Array<{ name: string; extensions?: unknown }>;
    };
  };
  const before = await manifest();

  await openTab(page, 'Model');
  await expect(page.getByRole('group', { name: 'Model extensions' })).toContainText('acme');
  await expect(page.getByRole('group', { name: 'Model extensions' })).toContainText('zeta');

  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^base$/ }).click();
  await openTab(page, 'Properties');
  const partExt = page.getByRole('group', { name: 'Part extensions' });
  await expect(partExt).toContainText('acme');
  await partExt.locator('summary').click();
  await expect(partExt.locator('.extensions-json')).toContainText('"solid"');

  await page.getByRole('button', { name: 'Duplicate' }).click();
  let m = await manifest();
  const baseExt = before.parts.find((p) => p.name === 'base')?.extensions;
  expect(m.parts.find((p) => p.name === 'base-copy')?.extensions).toEqual(baseExt);

  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^base$/ }).click();
  await openTab(page, 'Properties');
  const name = page.getByLabel('Part name');
  await name.fill('hull');
  await name.press('Enter');
  m = await manifest();
  expect(m.parts.find((p) => p.name === 'hull')?.extensions).toEqual(baseExt);
  expect(m.extensions).toEqual(before.extensions);

  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});

// A model of one file has no geometry FILE, so there is no geometry tab to
// show it in -- an empty one used to stand beside cuboidy.json. A model with
// files has one, named after its first geometry file, and gets it back when
// it is opened after one without.
test('the geometry tab is there only when the model has a geometry file', async ({ page }) => {
  await loadFolder(page, INLINE);
  await expect(tab(page, 'cuboidy.json')).toBeVisible();
  await expect(tab(page, 'voxels.json')).toHaveCount(0);
  // Not after Reset layout either, which restores the default arrangement.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Reset layout' }).click();
  await expect(tab(page, 'cuboidy.json')).toBeVisible();
  await expect(tab(page, 'voxels.json')).toHaveCount(0);

  await page.getByRole('button', { name: 'Load another' }).click();
  await page.setInputFiles('input[webkitdirectory]', MULTIFILE);
  await expect(tab(page, 'body.json')).toBeVisible();
  // Put back behind the source tabs, not in front of the preview.
  await expect(page.locator('.dock-tab.active', { hasText: /^Preview$/ })).toHaveCount(1);
});

// SPEC §6.2 — a part hidden at rest. The checkbox reads it and writes only
// `false`: showing the part again drops the field.
test('visible at rest is read and written on a part', async ({ page }) => {
  await loadFolder(page, REST_VISIBILITY);
  const part = async (name: string) => {
    await openTab(page, 'cuboidy.json');
    const text = await page.locator('.source-textarea').first().inputValue();
    return (JSON.parse(text) as { parts: Array<{ name: string; visible?: boolean }> }).parts.find(
      (p) => p.name === name,
    );
  };
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^eye_closed$/ }).click();
  await openTab(page, 'Properties');
  const box = page.getByLabel('Visible at rest');
  await expect(box).not.toBeChecked();
  await box.check();
  expect(await part('eye_closed')).not.toHaveProperty('visible');
  await openTab(page, 'Properties');
  await page.getByLabel('Visible at rest').uncheck();
  expect((await part('eye_closed'))?.visible).toBe(false);
  await openTab(page, 'Console');
  await expect(page.locator('.console-entry.error')).toHaveCount(0);
});
