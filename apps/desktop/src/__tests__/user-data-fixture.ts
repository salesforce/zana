import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

export function createTestGetPath(): (name: string) => string {
  const folder = mkdtempSync(join(tmpdir(), 'zcc-user-data-test-'));
  afterAll(() => {
    try { rmSync(folder, { recursive: true, force: true }); } catch { /* Windows can hold an open fixture database until the worker exits. */ }
  });
  return (name: string) => name === 'userData' ? folder : '/tmp';
}
