import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join, resolve } from 'node:path';

const argv = process.argv;
const repo = resolve('reviewed checkout');
const images = resolve('images');
const output = resolve('private output');
const pin = 'ac5d62512f369d487caca0da3648238f9300bcac';
const archive = Buffer.from('fixture archive');
const execFileSync = vi.fn(() => archive);
const build = vi.fn();
const fs = {
  existsSync: vi.fn(() => true),
  realpathSync: (path) => path,
  mkdtempSync: vi.fn(() => output),
  mkdirSync: vi.fn(),
  symlinkSync: vi.fn(),
  cpSync: vi.fn(),
};
beforeEach(() => {
  vi.resetModules();
  vi.doMock('node:fs', () => fs);
  vi.doMock('node:child_process', () => ({ execFileSync }));
  vi.doMock('esbuild', () => ({ build }));
  process.argv = ['node', 'build-bb.mjs', repo, images];
});
afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.doUnmock('node:fs');
  vi.doUnmock('node:child_process');
  vi.doUnmock('esbuild');
});

it('requires explicit local inputs and never attempts to acquire a missing one', async () => {
  process.argv.pop();
  await expect(import('./build-bb.mjs')).rejects.toThrow('reviewed local BB checkout');
  expect(execFileSync).not.toHaveBeenCalled();
});

it('checks both image dependencies before extracting the pinned tree', async () => {
  fs.existsSync.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await expect(import('./build-bb.mjs')).rejects.toThrow('Missing pngjs');
  expect(fs.mkdtempSync).not.toHaveBeenCalled();
  expect(execFileSync).not.toHaveBeenCalled();
});

it('archives the pinned sources and applies the patch only to a private copy', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await import('./build-bb.mjs');
  const patch = 'patches/@earendil-works__pi-codemode@1.12.0.patch';
  const target = join(output, 'node_modules', '@earendil-works', 'pi-codemode');
  expect(execFileSync).toHaveBeenCalledTimes(3);
  expect(execFileSync.mock.calls[0][1].slice(0, 6)).toEqual([
    '-C',
    repo,
    'archive',
    pin,
    'plugins/bb-harness/src',
    patch,
  ]);
  expect(execFileSync).toHaveBeenNthCalledWith(
    2,
    'tar',
    ['-xf', '-', '-C', output],
    expect.objectContaining({ input: archive }),
  );
  expect(fs.cpSync).toHaveBeenCalledWith(expect.any(String), target, { recursive: true });
  expect(execFileSync).toHaveBeenNthCalledWith(
    3,
    'git',
    ['apply', join(output, patch)],
    expect.objectContaining({ cwd: target }),
  );
  expect(build).toHaveBeenCalledWith(
    expect.objectContaining({
      absWorkingDir: output,
      outfile: join(output, 'bundle.mjs'),
      nodePaths: [images],
      platform: 'node',
      format: 'esm',
      alias: expect.objectContaining({
        '@bb/domain': join(output, 'packages/domain/src/item-presentation.ts'),
      }),
    }),
  );
  expect(log).toHaveBeenCalledWith(join(output, 'bundle.mjs'));
});
