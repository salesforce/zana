import { mkdtempSync, readFileSync, writeFileSync, statSync, readdirSync, rmSync, utimesSync, existsSync } from 'node:fs';
import * as realFs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codePointLength,
  createPromptAudit,
  promptTextSha256,
  serializeAuditRecord,
  type PromptAuditRecord
} from './cli-agent-prompt-audit.js';

const SECRET = 'TOP-SECRET-PROMPT-TEXT';
const base: PromptAuditRecord = {
  pluginId: 'plug', sessionId: 's1', projectId: 'p1', mode: 'submit', origin: 'plugin',
  textLength: 5, textSha256: promptTextSha256('hello'), outcome: 'OK'
};

let dir: string;
beforeEach(() => { dir = join(mkdtempSync(join(tmpdir(), 'prompt-audit-')), 'audit-dir'); });
afterEach(() => { rmSync(join(dir, '..'), { recursive: true, force: true }); });

const lines = (file = 'audit.jsonl') => readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean);

describe('helpers', () => {
  it('counts code points and hashes utf8', () => {
    expect(codePointLength('a😀b')).toBe(3);
    expect(promptTextSha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('serializes only known, bounded fields and never carries text', () => {
    const line = serializeAuditRecord({ ...base, sessionId: 'x'.repeat(999), outcome: 'y'.repeat(999), textLength: Number.NaN, text: SECRET } as never, 42);
    expect(line.endsWith('\n')).toBe(true);
    expect(line).not.toContain(SECRET);
    const row = JSON.parse(line);
    expect(Object.keys(row).sort()).toEqual(['mode', 'origin', 'outcome', 'pluginId', 'projectId', 'sessionId', 'textLength', 'textSha256', 'ts']);
    expect(row.sessionId).toHaveLength(128);
    expect(row.outcome).toHaveLength(64);
    expect(row.textLength).toBe(0);
    expect(row.ts).toBe(42);
    expect(JSON.parse(serializeAuditRecord({ ...base, pluginId: undefined, ts: 7 }, 1))).not.toHaveProperty('pluginId');
  });
});

describe('createPromptAudit', () => {
  it('appends one JSON line per record at mode 0600 and keeps no text', async () => {
    const audit = createPromptAudit({ dir, now: () => 1000 });
    expect(await audit.append(base)).toBe(true);
    expect(await audit.append({ ...base, mode: 'insert', origin: 'user', outcome: 'INVALID_TEXT' })).toBe(true);
    const rows = lines().map((line) => JSON.parse(line));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ ts: 1000, pluginId: 'plug', mode: 'submit', origin: 'plugin', outcome: 'OK' });
    expect(rows[1]).toMatchObject({ mode: 'insert', origin: 'user', outcome: 'INVALID_TEXT' });
    expect(readFileSync(join(dir, 'audit.jsonl'), 'utf8')).not.toContain(SECRET);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'audit.jsonl')).mode & 0o777).toBe(0o600);
  });

  it('serializes concurrent appends without interleaving lines', async () => {
    const audit = createPromptAudit({ dir });
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => audit.append({ ...base, sessionId: `s${i}` })));
    expect(results.every(Boolean)).toBe(true);
    const rows = lines().map((line) => JSON.parse(line));
    expect(rows.map((row) => row.sessionId)).toEqual(Array.from({ length: 60 }, (_, i) => `s${i}`));
  });

  it('rotates by rename at the size cap and keeps only N files', async () => {
    const one = serializeAuditRecord(base, 0).length;
    const audit = createPromptAudit({ dir, now: () => 0, maxFileBytes: one * 2, keepFiles: 2 });
    for (let i = 0; i < 9; i++) await audit.append({ ...base, sessionId: `s${i}` });
    const names = readdirSync(dir).sort();
    expect(names).toEqual(['audit.1.jsonl', 'audit.2.jsonl', 'audit.jsonl']);
    expect(lines()).toHaveLength(1);
    expect(JSON.parse(lines()[0]!).sessionId).toBe('s8');
    expect(JSON.parse(lines('audit.1.jsonl')[0]!).sessionId).toBe('s6');
  });

  it('repairs a torn trailing line instead of merging it with the next record', async () => {
    const first = createPromptAudit({ dir });
    await first.append(base);
    writeFileSync(join(dir, 'audit.jsonl'), '{"ts":1,"outcome":"torn', { flag: 'a' });
    const second = createPromptAudit({ dir });
    await second.append({ ...base, outcome: 'DENIED' });
    const raw = lines();
    expect(raw).toHaveLength(3);
    expect(() => JSON.parse(raw[1]!)).toThrow();
    expect(JSON.parse(raw[2]!).outcome).toBe('DENIED');
  });

  it('purges whole files past the age cap, including at rotation', async () => {
    const audit = createPromptAudit({ dir, maxAgeMs: 1000, now: () => Date.now() });
    await audit.append(base);
    writeFileSync(join(dir, 'audit.3.jsonl'), 'old\n');
    writeFileSync(join(dir, 'other.txt'), 'keep');
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'audit.3.jsonl'), old, old);
    utimesSync(join(dir, 'other.txt'), old, old);
    await audit.purge();
    expect(existsSync(join(dir, 'audit.3.jsonl'))).toBe(false);
    expect(existsSync(join(dir, 'other.txt'))).toBe(true);
    expect(existsSync(join(dir, 'audit.jsonl'))).toBe(true);
  });

  it('purge on a missing directory is a no-op', async () => {
    await expect(createPromptAudit({ dir }).purge()).resolves.toBeUndefined();
  });

  it('resolves false and logs when the disk write fails, then recovers', async () => {
    const log = vi.fn();
    let fail = true;
    const fs = { ...realFs, open: (async (...args: Parameters<typeof realFs.open>) => {
      if (fail) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return realFs.open(...args);
    }) as typeof realFs.open };
    const audit = createPromptAudit({ dir, fs, log });
    expect(await audit.append(base)).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('prompt audit failed'));
    fail = false;
    expect(await audit.append(base)).toBe(true);
    expect(lines()).toHaveLength(1);
  });

  it('resolves false on a short write, then repairs the torn line on the next record', async () => {
    const log = vi.fn();
    let short = true;
    const fs = { ...realFs, open: (async (...args: Parameters<typeof realFs.open>) => {
      const handle = await realFs.open(...args);
      const realWrite = handle.write.bind(handle) as (...a: unknown[]) => Promise<{ bytesWritten: number }>;
      (handle as unknown as { write: unknown }).write = async (...a: unknown[]) => {
        if (!short) return realWrite(...a);
        const data = a[0] as Buffer;
        return realWrite(data.subarray(0, Math.floor(data.length / 2)), 0, Math.floor(data.length / 2));
      };
      return handle;
    }) as typeof realFs.open };
    const audit = createPromptAudit({ dir, fs, log });
    expect(await audit.append({ ...base, outcome: 'INTENT' })).toBe(false);
    expect(log).toHaveBeenCalledWith('prompt audit short write; record not persisted');
    short = false;
    expect(await audit.append(base)).toBe(true);
    const last = lines().at(-1)!;
    expect(JSON.parse(last).outcome).toBe('OK');
  });

  it('drops (false) rather than growing the queue past its bound', async () => {
    const log = vi.fn();
    const audit = createPromptAudit({ dir, maxQueue: 2, log });
    const results = await Promise.all([audit.append(base), audit.append(base), audit.append(base), audit.append(base)]);
    expect(results).toEqual([true, true, false, false]);
    expect(lines()).toHaveLength(2);
    expect(log).toHaveBeenCalledWith('prompt audit queue full; record dropped');
  });

  it('rethrows non-ENOENT errors from stat as a failed append', async () => {
    const fs = { ...realFs, stat: (async () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }) as unknown as typeof realFs.stat };
    expect(await createPromptAudit({ dir, fs }).append(base)).toBe(false);
  });
});
