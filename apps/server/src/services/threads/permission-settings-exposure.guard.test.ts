import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { peerToolNames, peerToolSchemas } from '../agents/peer-tool-contract.js';

/**
 * zana#772 D6/R-agent guard: an agent can never change or read a thread's permission
 * policy through a peer message or an MCP tool. The only agent path is the settings route,
 * which demands a verified session credential and only allows narrowing.
 */
const SERVER_SRC = fileURLToPath(new URL('../../', import.meta.url));
const FORBIDDEN = /permissionMode|permission_mode|permissionPolicy|permissionEscalation|approvalReviewer|thread\.settings|thread\/settings|\/settings\b|acceptEdits|bypassPermissions/u;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') walk(full, out);
    } else if (/\.ts$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(full);
  }
  return out;
}

describe('permission settings are not exposed through peer or MCP tools', () => {
  it('peer tool inputs are strict and carry no permission or settings field', () => {
    expect(peerToolNames.length).toBeGreaterThan(0);
    for (const name of peerToolNames) {
      const schema = peerToolSchemas[name];
      expect(Object.keys(schema.shape).filter((key) => /permission|setting|mode|approval|escalation/iu.test(key)), name).toEqual([]);
      expect(schema.safeParse({ permissionMode: 'full', to: 'a', message: 'm', handle: 'h' }).success, name).toBe(false);
    }
  });

  it('no server-side MCP tool or peer tool source mentions permission settings', () => {
    const sources = walk(SERVER_SRC).filter((file) => /(mcp-tools?|peer-tool[^/]*|peer-tools-api)\.ts$/u.test(file));
    expect(sources.length).toBeGreaterThanOrEqual(5);
    for (const file of sources) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gmu, '$1');
      expect(FORBIDDEN.test(text), file).toBe(false);
    }
  });

  it('the daemon remote-exec MCP tool does not expose permission settings either', () => {
    const file = new URL('../../../../host-daemon/src/remote-exec-mcp-tool.ts', import.meta.url);
    expect(FORBIDDEN.test(readFileSync(file, 'utf8'))).toBe(false);
  });

  it('the settings route is the only server route naming the settings contract', () => {
    const offenders = walk(join(SERVER_SRC, 'http')).filter((file) =>
      /threadSettingsRequestSchema/u.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => relative(SERVER_SRC, file).replaceAll('\\', '/'))).toEqual(['http/thread-settings-api.ts']);
  });
});
