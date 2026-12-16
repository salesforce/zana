import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { CursorProvider } from '../cursor/provider.js';
import { cursorModelIdsFromListOutput, discoverCursorModelIds, invalidateCursorModels } from '../cursor-model-catalog.js';
import { engineModelRejection, unofferedEngineModel } from '../launch-provider.js';
import { providerFor } from '../registry.js';

const dirs: string[] = [];
afterEach(() => { invalidateCursorModels(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fakeBinary(stdout: string, exitCode = 0): string {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-fake-cursor-')); dirs.push(dir);
  const file = join(dir, 'cursor-agent');
  writeFileSync(file, `#!/bin/sh\ncat <<'EOF'\n${stdout}\nEOF\nexit ${exitCode}\n`);
  chmodSync(file, 0o755);
  return file;
}

const LISTING = 'Available models:\n  * default (default)\n  - grok-build-low (Grok Build Low)\n  - grok-build-medium (Grok Build Medium)\n  - grok-build-high (Grok Build High)';

describe('engineModelRejection', () => {
  const live = ['grok-build-high'];
  it('names the engine, its version, what is offered and how to proceed', () => {
    expect(engineModelRejection('grok-engine:2.0.21', 'claude-opus-5-high', live)).toBe(
      "Grok Build 2.0.21 does not offer model claude-opus-5-high; available: auto, default, grok-build-high. "
      + "Pick one of those, or choose a level (low, medium, high) to launch on Grok Build's default model."
    );
  });
  it('offers each listed id once and omits a missing version', () => {
    expect(engineModelRejection('grok-engine:', 'x', ['default', 'a'])).toContain('Grok Build does not offer model x; available: auto, default, a.');
  });
  it('accepts the sentinels and listed ids', () => {
    for (const id of ['auto', 'default', 'grok-build-high']) expect(engineModelRejection('grok-engine:2.0.21', id, live)).toBeUndefined();
  });
  it('refuses nothing without an engine, a target, or a listing', () => {
    expect(engineModelRejection('2026.11.22', 'claude-opus-5-high', live)).toBeUndefined();
    expect(engineModelRejection(undefined, 'claude-opus-5-high', live)).toBeUndefined();
    expect(engineModelRejection('grok-engine:2.0.21', undefined, live)).toBeUndefined();
    expect(engineModelRejection('grok-engine:2.0.21', 'claude-opus-5-high', undefined)).toBeUndefined();
    expect(engineModelRejection('grok-engine:2.0.21', 'claude-opus-5-high', [])).toBeUndefined();
  });
});

describe('unofferedEngineModel', () => {
  const sources = (version: string | undefined, ids: readonly string[] | undefined) => ({
    installedVersion: vi.fn(async () => version), liveModelIds: vi.fn(async () => ids)
  });
  it('refuses an unlisted id on the Grok engine and passes a listed one', async () => {
    const s = sources('grok-engine:2.0.21', ['grok-build-high']);
    await expect(unofferedEngineModel(new CursorProvider(), 'claude-opus-5-high', s)).resolves.toContain('does not offer model claude-opus-5-high');
    await expect(unofferedEngineModel(new CursorProvider(), 'grok-build-high', s)).resolves.toBeUndefined();
  });
  it('reads nothing for a provider without engine support, a missing target or missing readers', async () => {
    const s = sources('grok-engine:2.0.21', ['a']);
    await expect(unofferedEngineModel(providerFor('claude'), 'x', s)).resolves.toBeUndefined();
    await expect(unofferedEngineModel(new CursorProvider(), undefined, s)).resolves.toBeUndefined();
    await expect(unofferedEngineModel(new CursorProvider(), 'x', undefined)).resolves.toBeUndefined();
    await expect(unofferedEngineModel(new CursorProvider(), 'x', { installedVersion: s.installedVersion })).resolves.toBeUndefined();
    expect(s.installedVersion).not.toHaveBeenCalled();
  });
  it('does not list for an engine-less binary, and treats a failed read as no refusal', async () => {
    const legacy = sources('2026.11.22', ['a']);
    await expect(unofferedEngineModel(new CursorProvider(), 'x', legacy)).resolves.toBeUndefined();
    expect(legacy.liveModelIds).not.toHaveBeenCalled();
    await expect(unofferedEngineModel(new CursorProvider(), 'x', { installedVersion: async () => { throw new Error('offline'); }, liveModelIds: async () => ['a'] })).resolves.toBeUndefined();
    await expect(unofferedEngineModel(new CursorProvider(), 'x', { installedVersion: async () => 'grok-engine:2.0.21', liveModelIds: async () => { throw new Error('offline'); } })).resolves.toBeUndefined();
  });
});

describe('Cursor engine model listing', () => {
  it('parses every listed id, including effort variants the picker folds', () => {
    expect(cursorModelIdsFromListOutput(LISTING)).toEqual(['default', 'grok-build-low', 'grok-build-medium', 'grok-build-high']);
    expect(cursorModelIdsFromListOutput('auto - Auto\nauto - Auto\nnoise')).toEqual(['auto']);
  });

  it('lists the binary\'s ids without the sentinels, and caches the listing', async () => {
    const config = { cursorBinary: fakeBinary(LISTING) } as AppConfig;
    const provider = new CursorProvider();
    await expect(provider.discoverEngineModelTargets({ cwd: '/a', config })).resolves.toEqual(['grok-build-low', 'grok-build-medium', 'grok-build-high']);
    await expect(discoverCursorModelIds(config.cursorBinary!)).resolves.toContain('grok-build-high');
  });

  it('reports no listing when the binary prints none, fails, or is missing', async () => {
    const provider = new CursorProvider();
    await expect(provider.discoverEngineModelTargets({ cwd: '/a', config: { cursorBinary: fakeBinary('You are not authenticated.') } as AppConfig })).resolves.toBeUndefined();
    await expect(provider.discoverEngineModelTargets({ cwd: '/a', config: { cursorBinary: fakeBinary('', 1) } as AppConfig })).resolves.toBeUndefined();
    await expect(provider.discoverEngineModelTargets({ cwd: '/a', config: { cursorBinary: '/definitely/not/here' } as AppConfig })).resolves.toBeUndefined();
  });
});
