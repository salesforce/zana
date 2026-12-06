import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertNodeMajor, nodeMismatchMessage, pinnedNodeMajor } from './assert-node-major.mjs';

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const pkg = (body: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), 'node-major-'));
  dirs.push(dir);
  const path = join(dir, 'package.json');
  writeFileSync(path, JSON.stringify(body));
  return path;
};

describe('assert-node-major', () => {
  it('reads the pinned major from volta.node', () => {
    expect(pinnedNodeMajor(pkg({ volta: { node: '22.23.3' } }))).toBe(22);
  });
  it('returns undefined when no pin exists', () => {
    expect(pinnedNodeMajor(pkg({}))).toBeUndefined();
    expect(pinnedNodeMajor(pkg({ volta: { node: 'lts' } }))).toBeUndefined();
  });
  it('accepts the same major with any minor', () => {
    expect(nodeMismatchMessage({ running: '22.1.0', pinned: 22, env: {} })).toBeUndefined();
  });
  it('rejects a different major and names the fix', () => {
    const message = nodeMismatchMessage({ running: '26.14.0', pinned: 22, env: {} });
    expect(message).toContain('Node 26.14.0');
    expect(message).toContain('pins Node 22.x');
    expect(message).toContain('ZANA_ALLOW_NODE_MISMATCH=1');
  });
  it('honours the explicit override and a missing pin', () => {
    expect(nodeMismatchMessage({ running: '26.0.0', pinned: 22, env: { ZANA_ALLOW_NODE_MISMATCH: '1' } })).toBeUndefined();
    expect(nodeMismatchMessage({ running: '26.0.0', pinned: null, env: {} })).toBeUndefined();
  });
  it('assertNodeMajor throws on mismatch and passes otherwise', () => {
    expect(() => assertNodeMajor({ running: '26.0.0', pinned: 22, env: {} })).toThrow(/pins Node 22/);
    expect(() => assertNodeMajor({ running: '22.5.0', pinned: 22, env: {} })).not.toThrow();
  });
});
