import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { discoverCursorModels } from '../cursor-model-catalog.js';

// Real cmd.exe, no mocks: only meaningful on Windows (CI runs Linux, so this
// is skipped there; the PR records the local Windows run).
const root = mkdtempSync(join(tmpdir(), 'zcc-cursor-cmd-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform !== 'win32')('cursor-agent .cmd through cmd.exe', () => {
  it('parses realistic --list-models output from a fake cursor-agent.cmd in a path with a space', async () => {
    const dir = join(root, 'cursor agent');
    mkdirSync(dir, { recursive: true });
    const cmd = join(dir, 'cursor-agent.cmd');
    // Fake launcher nothing in windows-command.ts can unwrap: it just echoes
    // model lines, but only when invoked with exactly --list-models.
    writeFileSync(
      cmd,
      [
        '@echo off',
        'if not "%~1"=="--list-models" exit /b 2',
        'echo Available models',
        'echo.',
        'echo auto - Auto (default)',
        'echo cursor-grok-4.6-low - Cursor Grok 4.6 Low',
        'echo cursor-grok-4.6-medium - Cursor Grok 4.6 Medium',
        'echo cursor-grok-4.6-high - Cursor Grok 4.6 High',
        'echo gpt-5.6-sol-medium - GPT-5.6 Sol Medium',
        ''
      ].join('\r\n')
    );

    const models = await discoverCursorModels(cmd, `win32-cmd-${Date.now()}`);

    expect(models.map((model) => model.id)).toEqual(['auto', 'cursor-grok-4.6-medium', 'gpt-5.6-sol-medium']);
  });
});
