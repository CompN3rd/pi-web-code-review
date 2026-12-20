// npm run build && node scripts/check-browser.mjs /absolute/path/to/playwright/index.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
const { chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : '@playwright/test');
const server = await createServer({ configFile: false, root: process.cwd(), server: { host: '127.0.0.1', port: 5199, strictPort: true } });
await server.listen();
let browser;
const dir = 'artifacts/review-ui';
try {
  await mkdir(dir, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:5199/scripts/browser/');
  await page.waitForFunction(() => window.fixture?.panel?.shadowRoot);
  await page.locator('[data-source="git-unstaged"]').click();
  // Load the built worker, not a test double. Rows outside the scrollport should
  // remain plain until visited, even though tokenization covers both full sides.
  await page.evaluate(() => {
    const { peer } = window.fixture.context;
    const original = peer.request;
    peer.request = async (operation, input) => {
      if (operation !== 'diff' || input.path !== 'test/chips.test.ts') return original(operation, input);
      peer.request = original;
      return '@@ -1,2000 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, i) =>
        `-const x${i} = "old"; // a\n+const x${i} = "<img>"; // b\n`).join('');
    };
  });
  // Hold the real worker until a native drag has selected text in the shadow root.
  const gate = Promise.withResolvers();
  await page.route('**/assets/highlight.worker-*.js', async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const worker = page.waitForEvent('worker');
  await page.locator('.file-nav button[title="test/chips.test.ts"]').click();
  const additions = page.locator('.row.add code');
  const drag = await additions.first().evaluate(line => {
    const range = document.createRange();
    range.setStart(line.firstChild, 0);
    range.setEnd(line.firstChild, 8);
    const rect = range.getBoundingClientRect();
    return { start: rect.left + 1, end: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(drag.start, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.end, drag.y, { steps: 4 });
  await page.mouse.up();
  const selection = () => page.evaluate(() => document.getSelection().toString());
  assert.equal(await selection(), 'const x0');
  gate.resolve();
  assert.match((await worker).url(), /\/dist\/browser\/assets\/highlight\.worker-[\w-]+\.js$/);
  await additions.nth(1).locator('.hljs-keyword').waitFor();
  assert.equal(await selection(), 'const x0', 'Highlighting must preserve a selection in the source');
  assert.equal(await additions.first().locator('span').count(), 0);
  await page.evaluate(() => document.getSelection().removeAllRanges());
  await additions.first().locator('.hljs-keyword').waitFor();
  assert.equal(await additions.first().textContent(), 'const x0 = "<img>"; // b');
  assert.equal(await page.locator('.row code img').count(), 0);
  assert.equal(await additions.last().locator('span').count(), 0);
  await additions.last().scrollIntoViewIfNeeded();
  await additions.last().locator('.hljs-keyword').waitFor();
  assert.equal(await additions.last().textContent(), 'const x1999 = "<img>"; // b');
  assert.ok(await page.locator('.row .hljs-keyword').count() < 100, 'Only visited rows should be highlighted');
  await page.locator('.file-nav button[title="src/browser/chips.ts"]').click();
  const slot = page.locator('.panel-content');
  const viewer = page.locator('.viewer-content');
  const code = page.locator('.code');
  const readY = locator => locator.evaluate(el => el.scrollTop);
  const scrollRange = locator => locator.evaluate(el => el.scrollHeight - el.clientHeight);
  const wheelOverDiff = async (scroller, dx, dy) => {
    const { x, y, width, height } = await scroller.boundingBox();
    const diff = await code.boundingBox();
    const top = Math.max(y, diff.y), bottom = Math.min(y + height, diff.y + diff.height);
    assert.ok(bottom > top, 'The diff must be visible where we wheel');
    await page.mouse.move(x + width / 2, (top + bottom) / 2);
    await page.mouse.wheel(dx, dy);
  };
  const settleScroll = () => slot.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const firstChangedHunk = page.getByRole('button', { name: 'Current line 84', exact: true });
  await firstChangedHunk.waitFor();
  const hint = await page.locator('.hintbar').boundingBox();
  const nearFit = Math.round(hint.y + hint.height) - 5;
  await page.setViewportSize({ width: 1440, height: nearFit });
  assert.ok(await scrollRange(viewer) >= 3 && await scrollRange(viewer) <= 7, 'Fixture should overflow by only a few pixels');
  assert.equal(await scrollRange(slot), 0);
  await wheelOverDiff(viewer, 0, 40);
  await page.waitForFunction(() => window.fixture.panel.shadowRoot.querySelector('.viewer-content').scrollTop > 0);
  assert.equal(await readY(slot), 0);
  await page.setViewportSize({ width: 900, height: 670 });
  await viewer.evaluate(el => { el.scrollTop = 0; });
  const anchorTop = (await firstChangedHunk.boundingBox()).y;
  await page.getByLabel('Diff context', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor();
  assert.ok(Math.abs((await firstChangedHunk.boundingBox()).y - anchorTop) < 2, 'Expanding context should keep the visible hunk in place');
  assert.equal(await page.locator('.row.add').count(), 7);
  const fileHeading = page.locator('.file-heading');
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 900, height: 670 }]) {
    await page.setViewportSize(viewport);
    assert.equal(await slot.evaluate(el => el.scrollHeight - el.clientHeight), 0,
      `Review should fit without outer scrolling at ${viewport.width}×${viewport.height}`);
    assert.equal(await code.evaluate(el => el.scrollHeight - el.clientHeight), 0, 'Code should not have a second vertical scroll range');
    await viewer.evaluate(el => { el.scrollTop = 0; });
    const headingTop = (await fileHeading.boundingBox()).y;
    await wheelOverDiff(viewer, 0, 400);
    await page.waitForFunction(() => window.fixture.panel.shadowRoot.querySelector('.viewer-content').scrollTop > 0);
    assert.equal(await slot.evaluate(el => el.scrollTop), 0, 'Wheel over the diff should only move the viewer');
    assert.equal((await fileHeading.boundingBox()).y, headingTop, 'The file heading should stay visible');
  }
  const bounds = await viewer.boundingBox();
  const anchor = await code.locator('button.line').evaluateAll((lines, top) => {
    const line = lines.find(el => el.getBoundingClientRect().bottom > top);
    return { label: line.getAttribute('aria-label'), offset: line.getBoundingClientRect().top - top };
  }, bounds.y);
  const anchorLine = page.getByRole('button', { name: anchor.label, exact: true });
  const assertAnchor = async target => {
    assert.ok(Math.abs((await anchorLine.boundingBox()).y - (await target.boundingBox()).y - anchor.offset) < 2,
      'Switching scroll owners should preserve the first visible line and offset');
  };
  const resizeSlot = async style => page.evaluate(style => Object.assign(document.querySelector('#app').style, style), style);
  const expectHostScroll = async () => {
    await page.locator('[data-host-scroll]').waitFor();
    assert.equal(await scrollRange(viewer), 0, 'Fallback should not scroll the viewer vertically');
    assert.equal(await scrollRange(code), 0, 'Fallback should not scroll the code vertically');
    assert.ok(await scrollRange(slot) > 0);
  };
  // Shrink just the slot, leaving the browser taller than the old viewport cutoff.
  await resizeSlot({ flex: '0 0 180px' });
  await expectHostScroll();
  await assertAnchor(slot);
  const fallbackY = await readY(slot);
  await wheelOverDiff(slot, 0, 90);
  await page.waitForFunction(y => window.fixture.slot.scrollTop > y, fallbackY);
  await slot.evaluate((el, y) => { el.scrollTop = y; }, fallbackY);
  await settleScroll();
  await resizeSlot({ flex: '' });
  await page.locator('[data-host-scroll]').waitFor({ state: 'detached' });
  await assertAnchor(viewer);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await resizeSlot({ width: '600px' });
  await expectHostScroll();
  await page.locator('.notes-switch').waitFor();
  await resizeSlot({ width: '' });
  await page.locator('[data-host-scroll]').waitFor({ state: 'detached' });
  const wrapCode = page.locator('.wrap-control input');
  await wrapCode.uncheck();
  await viewer.evaluate(el => { el.scrollTop = 0; });
  assert.ok(await viewer.evaluate(el => el.scrollWidth > el.clientWidth), 'Long lines should pan on the bounded viewer');
  assert.equal(await slot.evaluate(el => el.scrollWidth - el.clientWidth), 0);
  await wheelOverDiff(viewer, 120, 0);
  await page.waitForFunction(() => window.fixture.panel.shadowRoot.querySelector('.viewer-content').scrollLeft > 0);
  assert.equal(await readY(viewer), 0);
  await viewer.evaluate(el => { el.scrollTop = 600; });
  await settleScroll();
  const position = await viewer.evaluate(el => [el.scrollTop, el.scrollLeft]);
  assert.ok(position.every(offset => offset > 0));
  await page.evaluate(() => window.fixture.hide());
  await page.evaluate(() => window.fixture.show());
  await page.waitForFunction(([top, left]) => {
    const viewer = window.fixture.panel.shadowRoot.querySelector('.viewer-content');
    return viewer?.scrollTop === top && viewer.scrollLeft === left;
  }, position);
  await wrapCode.check();
  assert.equal(await page.getByLabel('Diff context', { exact: true }).inputValue(), 'all');
  assert.match(await page.locator('.file-heading h3').textContent(), /chips.ts/);
  await page.getByRole('button', { name: 'Current line 88', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/expanded-desktop.png` });
  await page.getByLabel('Diff context', { exact: true }).selectOption('3');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Current line 88', exact: true }).click();
  await page.locator('.editor textarea').fill('Keep this guard after the async read so switching conversations cannot attach feedback to the wrong session.');
  await page.getByRole('button', { name: 'Save comment', exact: true }).click();
  await page.waitForFunction(() => window.fixture.panel.shadowRoot.querySelector('article'));
  await page.getByLabel('Diff context', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor();
  assert.equal(await page.locator('.stale').count(), 0, 'Display context must not stale saved comments');
  assert.equal(await page.locator('.comment-marker').count(), 1);
  await page.getByLabel('Diff context', { exact: true }).selectOption('3');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Current line 93', exact: true }).click();
  const draft = 'Can we add a test for switching sessions while setChip is pending?';
  await page.locator('.editor textarea').fill(draft);
  const changeLayout = async layout => {
    await page.getByRole('button', { name: 'Review settings', exact: true }).click();
    await page.locator(`input[name="layout"][value="${layout}"]`).check();
    await page.getByRole('button', { name: 'Apply layout', exact: true }).click();
    await page.waitForFunction(layout => window.fixture.panel.shadowRoot.querySelector(`.review-panel.${layout}`), layout);
    assert.equal(await page.locator('.editor textarea').inputValue(), draft);
  };
  for (const layout of ['workbench', 'focus']) {
    await changeLayout(layout);
    assert.equal(await slot.evaluate(el => el.scrollHeight - el.clientHeight), 0, `${layout} should fit the slot`);
    await page.screenshot({ path: `${dir}/${layout}-desktop.png`, fullPage: true });
    await page.evaluate(() => document.body.classList.add('light'));
    await page.screenshot({ path: `${dir}/${layout}-light.png`, fullPage: true });
    await page.evaluate(() => document.body.classList.remove('light'));
  }
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    for (const layout of ['workbench', 'focus']) {
      await changeLayout(layout);
      const wrap = page.locator('.wrap-control input');
      for (const wrapped of [true, false]) {
        await wrap.setChecked(wrapped);
        assert.equal(await slot.evaluate(el => el.scrollWidth > el.clientWidth), false, `${layout} overflow at ${width}px, wrap=${wrapped}`);
      }
      await wrap.check();
      if (width === 390) {
        await slot.evaluate(el => { el.scrollTop = 0; });
        await page.screenshot({ path: `${dir}/${layout}-phone.png`, fullPage: true });
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.file-switch').click();
  assert.equal(await page.locator('dialog').evaluate(el => el.open), true);
  await page.screenshot({ path: `${dir}/phone-files.png` });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').evaluate(el => el.open), false);
  await page.locator('.notes-switch').click();
  assert.match(await page.locator('dialog').textContent(), /Keep this guard/);
  await page.screenshot({ path: `${dir}/phone-notes.png` });
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.getByRole('button', { name: 'Review settings', exact: true }).click();
  await page.screenshot({ path: `${dir}/phone-settings.png` });
  // Native modal focus must remain within the dialog when tabbing.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => {
      const root = window.fixture.panel.shadowRoot;
      // Chromium can move focus to browser chrome at the end of a native dialog.
      return document.activeElement === document.body || root.querySelector('dialog').contains(root.activeElement);
    }), true, 'Focus reached inert page content');
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.editor textarea').inputValue(), draft);
  await page.locator('.editor .range summary').click();
  await page.locator('.editor input[type="number"]').last().fill('94');
  await page.locator('.editor input[type="number"]').last().dispatchEvent('input');
  assert.equal(await page.getByRole('button', { name: 'Save comment', exact: true }).isEnabled(), true);
  await page.locator('.editor').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/phone-editor.png` });
  await page.getByRole('button', { name: 'Attach review to composer', exact: true }).click();
  await page.waitForFunction(() => window.fixture.attachedChip !== undefined);
  assert.equal(await page.evaluate(() => window.fixture.attachedChip.label), "Review (1)");
  assert.equal(await page.evaluate(draft => window.fixture.attachedChip.text.includes(draft), draft), false, "Unsaved draft leaked into attached review");
  assert.equal(await page.locator('.editor textarea').inputValue(), draft, 'Attaching must not clear draft');
  assert.equal(await page.evaluate(() => window.fixture.styleRoots), 1);
  assert.equal(await page.getByLabel('Diff context', { exact: true }).isDisabled(), true, 'Context changes must not invalidate an unfinished draft');
  // Keep a draft while switching sources; old coordinates must not become saveable.
  await page.locator('[data-source="git-compare"]').click();
  await page.locator('form[aria-label="Compare revisions"]').waitFor();
  assert.equal(await slot.evaluate(el => el.scrollWidth > el.clientWidth), false, 'Compare controls overflow');
  assert.equal(await page.getByRole('button', { name: 'Save comment', exact: true }).isDisabled(), true);
  await page.screenshot({ path: `${dir}/phone-compare.png`, fullPage: true });
  // A frozen comparison must retain its selected file when the fixture replaces the bounded slot.
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  await page.locator('.file-switch').click();
  await page.locator('dialog button[title="src/browser/chips.ts"]').click();
  await slot.evaluate(el => { el.scrollTop = 0; });
  const phoneAnchor = (await firstChangedHunk.boundingBox()).y;
  assert.ok(phoneAnchor < (await slot.boundingBox()).height, 'The surviving hunk must be visible before expansion');
  await page.getByLabel('Diff context', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor();
  assert.ok(Math.abs((await firstChangedHunk.boundingBox()).y - phoneAnchor) < 2, 'Expanding context should retain a visible hunk in host scroll mode');
  await expectHostScroll();
  const beforePhoneWheel = await readY(slot);
  await wheelOverDiff(slot, 0, 90);
  await page.waitForFunction(y => window.fixture.slot.scrollTop > y, beforePhoneWheel);
  await slot.evaluate(el => { el.scrollTop = 1200; });
  await settleScroll();
  const phonePosition = await slot.evaluate(el => el.scrollTop);
  assert.ok(phonePosition > 0);
  await page.evaluate(() => window.fixture.replaceSlot());
  await page.waitForFunction(position => window.fixture.slot.scrollTop === position, phonePosition);
  assert.match(await page.locator('.file-heading h3').textContent(), /chips.ts/);
  assert.equal(await slot.evaluate(el => el.scrollWidth > el.clientWidth), false);
  await page.getByRole('button', { name: 'Current line 88', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/expanded-phone.png` });

  // Compare controls and help can take more space than a short slot has, even in a tall viewport.
  await page.setViewportSize({ width: 900, height: 670 });
  await page.locator('.source-help summary').click();
  await resizeSlot({ flex: '0 0 180px' });
  await expectHostScroll();
  await page.getByLabel('Diff context', { exact: true }).selectOption('3');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor({ state: 'detached' });
  await slot.evaluate(el => { el.scrollTop = 0; });
  const slotBottom = await slot.evaluate(el => el.getBoundingClientRect().bottom);
  assert.ok((await firstChangedHunk.boundingBox()).y > slotBottom, 'The diff should start below the fold');
  await page.getByLabel('Diff context', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor();
  assert.equal(await readY(slot), 0, 'Expanding a diff entirely below the fold should not scroll the controls away');
  await page.locator('.notes-switch').click();
  assert.match(await page.locator('dialog').textContent(), /Keep this guard/);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const { peer } = window.fixture.context;
    const request = peer.request;
    peer.request = async (op, input) => op === 'changes'
      ? [...Array.from({ length: 250 }, (_, i) => `example-${i}.ts`), ...await request(op, input)]
      : request(op, input);
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByRole('button', { name: 'Current line 1', exact: true }).waitFor();
  await slot.evaluate(el => { el.scrollTop = 0; });
  assert.ok((await code.boundingBox()).y < 800, 'A long file list must not push the diff below thousands of pixels of navigation');
  await slot.evaluate(el => { el.scrollTop = 1200; });
  await page.locator('.file-switch').evaluate(el => el.click());
  await page.locator('dialog button[title="example-249.ts"]').waitFor();
  await page.locator('dialog button[title="src/browser/panel.ts"]').click();
  await page.locator('.file-heading h3').filter({ hasText: 'src/browser/panel.ts' }).waitFor();
  const heading = await fileHeading.boundingBox();
  assert.ok(heading.y >= (await slot.boundingBox()).y - 1 && heading.y + heading.height <= slotBottom + 1,
    'Choosing a different file in fallback should show its heading, not retain the old diff offset');
  await page.getByRole('button', { name: 'Current line 88', exact: true }).click();
  await page.getByRole('button', { name: 'Current line 93', exact: true }).click({ modifiers: ['Shift'] });
  const shortTextarea = await page.locator('.editor textarea').boundingBox();
  assert.ok(shortTextarea.y + shortTextarea.height > (await slot.boundingBox()).y && shortTextarea.y < slotBottom,
    'A focused textarea should be visible even when the editor is too tall for the slot');
  await page.evaluate(() => window.fixture.dispose());
  assert.equal(await page.evaluate(() => window.fixture.styleRoots), 0);
  assert.deepEqual(errors, []);
  console.log('Production browser checks passed: worker loading, shadow selection and viewport highlighting, near-fit wheel scrolling, short/narrow slot fallback, resize and remount scroll restoration, horizontal panning, visible context anchors, short-slot editor focus, themes, sheets, drafts, attachment and style lifecycle.');
} finally {
  await browser?.close();
  await server.close();
}
