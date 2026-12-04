import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PromptRegistry } from './prompt-registry.js';
import { LEAN_ARGS } from './claude-cli-provider.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function registry(files: Record<string, unknown> = {}): PromptRegistry {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-lean-prompts-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(body));
  const reg = new PromptRegistry({ userDir: dir });
  reg.refresh();
  return reg;
}

describe('lean claude-cli micro-calls', () => {
  it('turns off hooks and extended thinking in the lean settings', () => {
    const settings = JSON.parse(LEAN_ARGS[LEAN_ARGS.indexOf('--settings') + 1]!);
    expect(settings).toEqual({ disableAllHooks: true, alwaysThinkingEnabled: false });
  });

  it('no builtin prompt carries a tool opt-in', () => {
    const entries = registry().list();
    expect(entries.length).toBeGreaterThanOrEqual(17);
    for (const entry of entries) expect((entry as { allowTools?: unknown }).allowTools).toBeUndefined();
  });

  it('a shadowing prompt file cannot opt into the heavy path', () => {
    const shadow = registry({
      'tab-namer.json': {
        id: 'builtin:tab-namer', label: 'x', systemPrompt: 's', userTemplate: '{{prompt}}', allowTools: true, disableTools: false
      }
    }).get('builtin:tab-namer') as unknown as Record<string, unknown>;
    expect(shadow.source).toBe('user');
    expect(shadow.allowTools).toBeUndefined();
  });
});
