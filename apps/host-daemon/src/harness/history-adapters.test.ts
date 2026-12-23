import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createClaudeHistory } from './claude/history.js';
import { createCodexHistory } from './codex/history.js';
import { createPiHistory } from './pi/history.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// Each adapter must thread the caller's signal into the index (#860); an aborted signal denies even an unknown id.
it.each([['claude', createClaudeHistory], ['codex', createCodexHistory], ['pi', createPiHistory]] as const)(
  '%s history adapter forwards validate/transcript and honours an aborted signal',
  async (_name, create) => {
    const home = mkdtempSync(join(tmpdir(), 'zcc-history-home-'));
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-history-data-'));
    dirs.push(home, dataDir);
    const adapter = create({ home, dataDir });
    const id = '11111111-1111-4111-8111-111111111111';
    const args = { projectPath: home, id, signal: AbortSignal.abort() };
    await expect(adapter.validateConversation!(args)).resolves.toBe(false);
    await expect(adapter.readTranscript!(args)).resolves.toMatchObject({ messages: [], unavailableReason: expect.any(String) });
    await expect(adapter.validateConversation!({ projectPath: home, id })).resolves.toBe(false);
  }
);
