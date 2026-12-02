import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { contextReferencePrompt } from '../packages/domain/src/bb-thread/context-reference.js';
import type { PromptInput } from '../packages/domain/src/thread-runtime.js';
import { test, expect, type AppHandle } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' } });

// No trailing spaces: thread messages drop them before rendering
// (extractInlineThreadImages), so the block never shows them.
const CODE = [
  'function greet(name) {',
  '\tconst msg = `Hi ${name} & <friends>`;',
  '    return msg; // it’s fine',
  '}',
  ''
].join('\n');

/** Start a fake-provider thread, which replies "Response to: <input>", and open it. */
async function openThreadEchoing(app: AppHandle, input: string | PromptInput[]): Promise<void> {
  const page = app.window;
  const path = join(app.home, 'code-copy-project');
  mkdirSync(path, { recursive: true });
  const project = await page.evaluate((path) => window.cc.projects.add(path), path);
  if (!project.ok) throw new Error('Project registration failed');
  const threadId = await page.evaluate(async ({ projectId, input }) => {
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, providerId: 'fake', title: 'Code copy', input })
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).value.id as string;
  }, { projectId: project.value.id, input });
  await page.evaluate((threadId) => {
    history.pushState({}, '', `/threads/${threadId}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, threadId);
}

// The desktop session denies Chromium's clipboard permission, so the copy
// must go through the main-process clipboard IPC. Read and reset the real
// system clipboard from Electron main to prove the exact text arrived.
function systemClipboard(app: AppHandle) {
  return {
    read: () => app.electron.evaluate(({ clipboard }) => clipboard.readText()),
    write: (text: string) => app.electron.evaluate(({ clipboard }, text) => clipboard.writeText(text), text)
  };
}

/** Size, not viewport position: the timeline may still scroll meanwhile. */
async function blockSize(pre: Locator) {
  const box = await pre.boundingBox();
  return box && { width: box.width, height: box.height };
}

test('code block copy button writes the exact fence body to the system clipboard', async ({ app }) => {
  await openThreadEchoing(app, 'Here:\n```js\n' + CODE + '\n```');
  const assistant = app.window.getByTestId('thread-assistant-text').filter({ hasText: 'Response to: Here:' });
  const block = assistant.locator('.inbox-md-codeblock');
  await expect(block).toHaveCount(1);
  const button = block.getByRole('button', { name: 'Copy code' });
  const pre = block.locator('pre');
  const before = await blockSize(pre);
  const clipboard = systemClipboard(app);
  await clipboard.write('');

  // Keyboard: focus reveals the button and Enter activates it.
  await button.focus();
  await expect(button).toHaveCSS('opacity', '1');
  await app.window.keyboard.press('Enter');
  await expect(button).toHaveAttribute('data-state', 'copied');
  await expect(block.getByRole('status')).toHaveText('Copied');
  await expect.poll(clipboard.read).toBe(CODE);
  await expect(button).toHaveAttribute('data-state', 'idle', { timeout: 5_000 });

  // Mouse: a second copy after the clipboard changed elsewhere.
  await clipboard.write('other');
  await block.hover();
  await button.click();
  await expect.poll(clipboard.read).toBe(CODE);
  expect(await blockSize(pre)).toEqual(before);
  await expect(button).not.toHaveAttribute('data-state', 'failed');
});

const MIXED_DIRECTION_MESSAGE = [
  'Reading directions',
  '',
  '## כותרת בעברית',
  '',
  'שלום, GitHub!',
  '',
  'English stays on the left.',
  '',
  'English before a line break.\\',
  'שורה חדשה בעברית!',
  '',
  '1. סעיף ראשון',
  '   - Nested English item',
  '2. English item in the same list',
  '',
  '> ציטוט בעברית.',
  '>',
  '> English inside the quote.',
  '>',
  '> ```js',
  '> // הערה בעברית',
  '> const count = 1;',
  '> ```',
  '',
  '| עברית | English |',
  '| --- | --- |',
  '| שלום | Hello |'
].join('\n');

async function expectTextAlignment(block: Locator, direction: 'ltr' | 'rtl') {
  await expect(block).toHaveCSS('direction', direction);
  const { left, right } = await block.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { left: text.left - box.left, right: box.right - text.right };
  });
  expect(direction === 'rtl' ? right : left).toBeLessThan(direction === 'rtl' ? left : right);
}

async function expectListIndent(item: Locator, direction: 'ltr' | 'rtl') {
  await expect(item).toHaveCSS('direction', direction);
  const { left, right } = await item.evaluate(node => {
    const list = node.parentElement!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { left: box.left - list.left, right: list.right - box.right };
  });
  expect(direction === 'rtl' ? right : left).toBeGreaterThan(direction === 'rtl' ? left : right);
}

test('thread text direction follows each Markdown block and keeps fenced code left-to-right', async ({ app }) => {
  await openThreadEchoing(app, MIXED_DIRECTION_MESSAGE);
  const user = app.window.getByTestId('thread-user-text');
  const assistant = app.window.getByTestId('thread-assistant-text');
  await expect(assistant).toContainText('Response to: Reading directions');

  for (const message of [user, assistant]) {
    await expectTextAlignment(message.getByRole('heading', { name: 'כותרת בעברית' }), 'rtl');
    const hebrew = message.getByText('שלום, GitHub!', { exact: true });
    await expectTextAlignment(hebrew, 'rtl');
    const punctuation = await hebrew.evaluate(node => {
      const text = node.firstChild!;
      const end = text.textContent!.length;
      const range = document.createRange();
      range.setStart(text, end - 2);
      range.setEnd(text, end - 1);
      const previous = range.getBoundingClientRect();
      range.setStart(text, end - 1);
      range.setEnd(text, end);
      return range.getBoundingClientRect().left - previous.left;
    });
    expect(punctuation).toBeLessThan(0);
    await expectTextAlignment(message.getByText('English stays on the left.', { exact: true }), 'ltr');

    const paragraph = message.locator('p').filter({ hasText: 'English before a line break.' });
    await expect(paragraph.locator('br')).toHaveCount(1);
    const lineOffsets = await paragraph.evaluate(node => {
      const box = node.getBoundingClientRect();
      return Array.from(node.childNodes)
        .filter(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())
        .map(child => {
          const range = document.createRange();
          range.selectNodeContents(child);
          const text = range.getBoundingClientRect();
          return (text.left - box.left) - (box.right - text.right);
        });
    });
    expect(lineOffsets).toHaveLength(2);
    expect(lineOffsets[0]).toBeLessThan(0);
    expect(lineOffsets[1]).toBeGreaterThan(0);

    const ordered = message.locator('ol > li');
    const first = ordered.filter({ hasText: 'סעיף ראשון' });
    await expectListIndent(first, 'rtl');
    await expectListIndent(first.getByRole('listitem'), 'ltr');
    await expect(ordered.filter({ hasText: 'English item in the same list' })).toHaveCSS('direction', 'ltr');

    const quote = message.locator('blockquote');
    await expect(quote).toHaveCSS('direction', 'rtl');
    await expect(quote).toHaveCSS('border-left-width', '0px');
    expect(await quote.evaluate(node => parseFloat(getComputedStyle(node).borderRightWidth))).toBeGreaterThan(0);
    await expectTextAlignment(quote.getByText('English inside the quote.', { exact: true }), 'ltr');
    await expect(quote.locator('pre')).toHaveCSS('direction', 'ltr');
    await expect(quote.locator('pre code')).toHaveCSS('direction', 'ltr');
    await expect(quote.getByRole('button', { name: 'Copy code' })).toHaveCount(1);

    await expectTextAlignment(message.getByRole('cell', { name: 'שלום', exact: true }), 'rtl');
    await expectTextAlignment(message.getByRole('cell', { name: 'Hello', exact: true }), 'ltr');
  }
});

test('thread text direction keeps inline context references in reading order', async ({ app }) => {
  const reference = { version: 1 as const, label: 'Guide', text: 'Source passage' };
  const block = contextReferencePrompt(reference);
  const before = 'קראו את ';
  const after = ' בעיון.';
  await openThreadEchoing(app, [{
    type: 'text',
    text: before + block + after,
    mentions: [],
    references: [{ start: before.length, end: before.length + block.length, reference }]
  }]);

  const message = app.window.getByTestId('thread-user-text').locator('.context-reference-message');
  const chip = message.getByRole('button', { name: 'Inspect Guide' });
  await expect(chip).toBeVisible();
  await expect(message).toHaveCSS('direction', 'rtl');
  const leading = (await message.getByText(before.trim(), { exact: true }).boundingBox())!;
  const middle = (await chip.boundingBox())!;
  const trailing = (await message.getByText(after.trim(), { exact: true }).boundingBox())!;
  expect(leading.x).toBeGreaterThan(middle.x);
  expect(middle.x).toBeGreaterThan(trailing.x);
});
