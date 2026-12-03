import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import register from './server.mjs';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

it('activates the plugin when the local trial configuration is readable', async () => {
  readFile.mockResolvedValueOnce(JSON.stringify({ terminalProjectId: 'a7d86c9b-c627-4f8c-8ac0-a20d74dcf194' }));
  const method = vi.fn();
  await register({ storage: { kv: { get: async () => [] } }, rpc: { method }, background: { service: vi.fn() } });
  expect(method).toHaveBeenCalledWith('terminalTarget', expect.any(Function));
});

it('rejects malformed trial configuration before registering a terminal', async () => {
  readFile.mockResolvedValueOnce('{');
  const method = vi.fn();
  await expect(register({ rpc: { method } })).rejects.toThrow(SyntaxError);
  expect(method).not.toHaveBeenCalled();
});
