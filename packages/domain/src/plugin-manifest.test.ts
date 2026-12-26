import { describe, expect, it } from 'vitest';
import {
  normalizeSkillsRootPaths,
  readPluginManifest,
  DEFAULT_PLUGIN_SKILLS_ROOT
} from './plugin-manifest.js';

function baseZcc(over: Record<string, unknown> = {}) {
  return {
    name: 'tasks',
    version: '0.1.0',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: {
      name: 'Tasks',
      description: 'Track work.',
      branding: { icon: 'ListTodo' },
      server: './server.ts',
      app: './app.tsx',
      ...over
    }
  };
}

describe('readPluginManifest', () => {
  it('derives id and entry paths from package.json', () => {
    const manifest = readPluginManifest({
      ...baseZcc({ projectTab: { label: 'Tasks', global: false } })
    });
    expect(manifest.id).toBe('tasks');
    expect(manifest.serverEntry).toBe('./server.ts');
    expect(manifest.appEntry).toBe('./app.tsx');
    expect(manifest.hostEntry).toBeNull();
    expect(manifest.ptyEntry).toBeNull();
    expect(manifest.projectTab?.global).toBe(false);
  });

  it('reads the optional peers capability flag', () => {
    expect(readPluginManifest(baseZcc()).peers).toBe(false);
    expect(readPluginManifest(baseZcc({ peers: false })).peers).toBe(false);
    expect(readPluginManifest(baseZcc({ peers: true })).peers).toBe(true);
    expect(() => readPluginManifest(baseZcc({ peers: 'yes' }))).toThrow();
  });

  it('reads zcc.cliAgents as a deduped subset of insert/submit', () => {
    expect([...readPluginManifest(baseZcc()).cliAgents]).toEqual([]);
    expect([...readPluginManifest(baseZcc({ cliAgents: [] })).cliAgents]).toEqual([]);
    expect([...readPluginManifest(baseZcc({ cliAgents: ['insert'] })).cliAgents]).toEqual(['insert']);
    expect([...readPluginManifest(baseZcc({ cliAgents: ['submit', 'insert'] })).cliAgents].sort()).toEqual(['insert', 'submit']);
    expect(readPluginManifest(baseZcc({ cliAgents: ['insert', 'insert'] })).cliAgents.size).toBe(1);
  });

  it('rejects unknown, over-long and mistyped zcc.cliAgents values', () => {
    expect(() => readPluginManifest(baseZcc({ cliAgents: ['write'] }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ cliAgents: ['insert', 'submit', 'insert'] }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ cliAgents: 'insert' }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ cliAgents: [1] }))).toThrow();
  });

  it('keeps rejecting extra keys beside zcc.cliAgents', () => {
    expect(() => readPluginManifest(baseZcc({ cliAgents: ['insert'], cliAgentWrite: true }))).toThrow();
  });

  it('reads the optional toolResults data grant, only the preview value', () => {
    expect(readPluginManifest(baseZcc()).toolResults).toBeUndefined();
    expect(readPluginManifest(baseZcc({ toolResults: 'preview' })).toolResults).toBe('preview');
    expect(() => readPluginManifest(baseZcc({ toolResults: 'full' }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ toolResults: true }))).toThrow();
  });

  it('reads the optional promptAccess data grant, off unless true', () => {
    expect(readPluginManifest(baseZcc()).promptAccess).toBe(false);
    expect(readPluginManifest(baseZcc({ promptAccess: false })).promptAccess).toBe(false);
    expect(readPluginManifest(baseZcc({ promptAccess: true })).promptAccess).toBe(true);
    expect(() => readPluginManifest(baseZcc({ promptAccess: 'yes' }))).toThrow();
  });

  it('parses optional host and pty entries', () => {
    const manifest = readPluginManifest(baseZcc({ host: './host.ts', pty: './pty.ts' }));
    expect(manifest.hostEntry).toBe('./host.ts');
    expect(manifest.ptyEntry).toBe('./pty.ts');
  });

  it('defaults skills roots to ["skills"] when omitted', () => {
    const manifest = readPluginManifest(baseZcc());
    expect(manifest.skillsRootPaths).toEqual([DEFAULT_PLUGIN_SKILLS_ROOT]);
    expect(manifest.skillNames).toEqual([]);
    expect(manifest.mcpServers).toEqual([]);
    expect(manifest.extra).toEqual({});
    expect(manifest.requires).toEqual([]);
  });

  it('treats an empty skills array as opt-out', () => {
    const manifest = readPluginManifest(baseZcc({ skills: [] }));
    expect(manifest.skillsRootPaths).toEqual([]);
  });

  it('strips a trailing /* from a skills root', () => {
    expect(normalizeSkillsRootPaths(['skills/*'])).toEqual(['skills']);
    const manifest = readPluginManifest(baseZcc({ skills: ['skills/*'] }));
    expect(manifest.skillsRootPaths).toEqual(['skills']);
  });

  it('parses mcpServers map and extra bag', () => {
    const manifest = readPluginManifest(
      baseZcc({
        skills: ['skills'],
        mcpServers: {
          library: {
            type: 'stdio',
            command: 'node',
            args: ['./dist/mcp-server.mjs'],
            alwaysOn: true
          }
        },
        extra: { notes: 'Host MCP library_search lives on the route, not here.' }
      })
    );
    expect(manifest.mcpServers).toEqual([
      {
        name: 'library',
        type: 'stdio',
        command: 'node',
        args: ['./dist/mcp-server.mjs'],
        alwaysOn: true
      }
    ]);
    expect(manifest.extra).toEqual({
      notes: 'Host MCP library_search lives on the route, not here.'
    });
  });

  it('rejects a zcc block with neither server nor app', () => {
    expect(() =>
      readPluginManifest({
        name: 'empty',
        version: '1.0.0',
        zcc: { name: 'Empty', description: 'x', branding: { icon: 'Box' } }
      })
    ).toThrow(/server or zcc.app/);
  });

  it('rejects an unknown key outside extra', () => {
    expect(() => readPluginManifest(baseZcc({ foo: 'bar' }))).toThrow();
  });

  it('rejects a path-looking stdio command', () => {
    expect(() =>
      readPluginManifest(
        baseZcc({
          mcpServers: {
            evil: { type: 'stdio', command: '../../usr/bin/curl' }
          }
        })
      )
    ).toThrow(/basename/);
  });

  it('rejects a non-stdio server without url', () => {
    expect(() =>
      readPluginManifest(
        baseZcc({
          mcpServers: {
            remote: { type: 'streamable-http' }
          }
        })
      )
    ).toThrow(/url/);
  });

  it('rejects extra with too many keys', () => {
    const extra: Record<string, string> = {};
    for (let i = 0; i < 33; i += 1) extra[`k${i}`] = 'x';
    expect(() => readPluginManifest(baseZcc({ extra }))).toThrow(/at most 32/);
  });

  it('parses zcc.themes', () => {
    const manifest = readPluginManifest(
      baseZcc({
        themes: [{ id: 'dim', name: 'Dim', css: './themes/dim.css' }]
      })
    );
    expect(manifest.themes).toEqual([{ id: 'dim', name: 'Dim', css: './themes/dim.css' }]);
  });

  it('parses zcc.requires', () => {
    const manifest = readPluginManifest(baseZcc({ requires: ['alpha', 'beta'] }));
    expect(manifest.requires).toEqual(['alpha', 'beta']);
  });

  it('rejects invalid zcc.requires entries', () => {
    expect(() => readPluginManifest(baseZcc({ requires: ['Not An Id'] }))).toThrow(/plugin ids/);
  });

  it('parses optional zcc.toolPolicy', () => {
    expect(readPluginManifest(baseZcc()).toolPolicy).toBeUndefined();
    expect(readPluginManifest(baseZcc({ toolPolicy: true })).toolPolicy).toBe(true);
    expect(readPluginManifest(baseZcc({ toolPolicy: false })).toolPolicy).toBe(false);
  });

  it('clamps zcc.toolPolicyTimeoutMs to [1000, 9000] with a 5000 default', () => {
    expect(readPluginManifest(baseZcc()).toolPolicyTimeoutMs).toBe(5_000);
    expect(readPluginManifest(baseZcc({ toolPolicyTimeoutMs: 1 })).toolPolicyTimeoutMs).toBe(1_000);
    expect(readPluginManifest(baseZcc({ toolPolicyTimeoutMs: 2_500.7 })).toolPolicyTimeoutMs).toBe(2_500);
    expect(readPluginManifest(baseZcc({ toolPolicyTimeoutMs: 60_000 })).toolPolicyTimeoutMs).toBe(9_000);
  });

  it('rejects a non-numeric zcc.toolPolicyTimeoutMs', () => {
    expect(() => readPluginManifest(baseZcc({ toolPolicyTimeoutMs: '5s' }))).toThrow();
  });

  it('rejects zcc.toolPolicy true without a server', () => {
    expect(() =>
      readPluginManifest({
        name: 'app-only',
        version: '1.0.0',
        zcc: {
          name: 'App only',
          description: 'no server',
          branding: { icon: 'Box' },
          app: './app.tsx',
          toolPolicy: true
        }
      })
    ).toThrow(/toolPolicy requires zcc.server/);
  });
});

describe('zcc.sandbox', () => {
  it('parses grants and exposes them on the manifest', () => {
    const sandbox = { fs: { read: ['~/.config/gh'], write: ['~/.codex'] }, net: true, netHosts: ['api.github.com'], exec: ['gh'], env: ['GH_HOST'] };
    expect(readPluginManifest(baseZcc({ sandbox })).sandbox).toEqual(sandbox);
  });
  it('accepts an exception reason on its own and rejects an empty or oversized one', () => {
    expect(readPluginManifest(baseZcc({ sandbox: { exception: 'runs a downloaded binary' } })).sandbox).toEqual({ exception: 'runs a downloaded binary' });
    expect(() => readPluginManifest(baseZcc({ sandbox: { exception: '' } }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ sandbox: { exception: 'x'.repeat(501) } }))).toThrow();
  });
  it('is undefined when not declared', () => {
    expect(readPluginManifest(baseZcc()).sandbox).toBeUndefined();
  });
  it('rejects unknown keys, bad env names, empty entries and oversized lists', () => {
    expect(() => readPluginManifest(baseZcc({ sandbox: { network: true } }))).toThrow();
  });
  it('accepts hostFiles as a bare file name with declared keys, and refuses paths and empty key lists', () => {
    const entry = { name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] };
    expect(readPluginManifest(baseZcc({ sandbox: { hostFiles: [entry] } })).sandbox?.hostFiles).toEqual([entry]);
    for (const bad of [{ ...entry, file: '../auth.json' }, { ...entry, file: '/etc/passwd' }, { ...entry, file: 'a/b.json' }, { ...entry, keys: [] }, { ...entry, name: 'Bad Name' }, { ...entry, extra: 1 }]) {
      expect(() => readPluginManifest(baseZcc({ sandbox: { hostFiles: [bad] } }))).toThrow();
    }
  });
  it('refuses two hostFiles entries that point at the same file', () => {
    const entry = { name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] };
    expect(() => readPluginManifest(baseZcc({ sandbox: { hostFiles: [entry, { ...entry, name: 'x' }] } }))).toThrow();
    expect(readPluginManifest(baseZcc({ sandbox: { hostFiles: [entry, { ...entry, name: 'x', file: 'other.json' }] } })).sandbox?.hostFiles).toHaveLength(2);
  });
  describe('hostServices', () => {
    const file = { name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] };
    const action = { name: 'events', path: '/api/events', timeoutMs: 5000, params: [{ name: 'days', min: 1, max: 31 }] };
    const service = { name: 'calendar', hostFile: 'bridge', portKey: 'port', tokenKey: 'token', actions: [action] };
    const read = (over: Record<string, unknown> = {}, files: unknown[] = [file]) =>
      readPluginManifest(baseZcc({ sandbox: { hostFiles: files, hostServices: [{ ...service, ...over }] } }));
    it('accepts a service bound to its own host file', () => {
      expect(read().sandbox?.hostServices).toEqual([service]);
    });
    it('refuses a missing or shared host file, undeclared keys, and equal keys', () => {
      expect(() => read({ hostFile: 'other' })).toThrow();
      expect(() => read({ portKey: 'nope' })).toThrow();
      expect(() => read({ tokenKey: 'nope' })).toThrow();
      expect(() => read({ tokenKey: 'port' })).toThrow();
      expect(() => readPluginManifest(baseZcc({ sandbox: { hostFiles: [file], hostServices: [service, { ...service, name: 'second' }] } }))).toThrow();
      expect(() => readPluginManifest(baseZcc({ sandbox: { hostServices: [service] } }))).toThrow();
    });
    it('refuses unsafe paths, bad bounds, unknown keys and duplicates', () => {
      for (const path of ['/a//b', '//evil', 'a/b', '/a/../b', '/a.b', '/A', '/a?x=1', '/']) {
        expect(() => read({ actions: [{ ...action, path }] }), path).toThrow();
      }
      expect(() => read({ actions: [{ ...action, timeoutMs: 30001 }] })).toThrow();
      expect(() => read({ actions: [{ ...action, timeoutMs: 50 }] })).toThrow();
      expect(() => read({ actions: [{ ...action, params: [{ name: 'days', min: 5, max: 1 }] }] })).toThrow();
      expect(() => read({ actions: [{ ...action, params: [{ name: 'days', min: 1.5, max: 2 }] }] })).toThrow();
      expect(() => read({ actions: [{ ...action, body: {} }] })).toThrow();
      expect(() => read({ actions: [{ ...action, method: 'DELETE' }] })).toThrow();
      expect(() => read({ actions: [action, action] })).toThrow();
      expect(() => read({ actions: [{ ...action, params: [{ name: 'a', min: 0, max: 1 }, { name: 'a', min: 0, max: 1 }] }] })).toThrow();
      expect(() => read({ actions: [] })).toThrow();
      expect(() => read({ extra: 1 })).toThrow();
      expect(() => readPluginManifest(baseZcc({ sandbox: { hostFiles: [file], hostServices: [service, service] } }))).toThrow();
    });
  });
  it('accepts envFrom as a bare program and argv, and refuses a shell string or a path', () => {
    const entry = { name: 'GH_TOKEN', command: 'gh', args: ['auth', 'token'] };
    expect(readPluginManifest(baseZcc({ sandbox: { envFrom: [entry] } })).sandbox?.envFrom).toEqual([entry]);
    for (const bad of [{ ...entry, command: 'gh auth token' }, { ...entry, command: '/usr/bin/gh' }, { ...entry, command: '../gh' }, { ...entry, name: '1BAD' }, { ...entry, extra: 1 }, { ...entry, args: Array.from({ length: 9 }, () => 'a') }]) {
      expect(() => readPluginManifest(baseZcc({ sandbox: { envFrom: [bad] } }))).toThrow();
    }
    expect(() => readPluginManifest(baseZcc({ sandbox: { env: ['bad name'] } }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ sandbox: { exec: [''] } }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ sandbox: { fs: { read: Array.from({ length: 33 }, (_, i) => `/p${i}`) } } }))).toThrow();
    expect(() => readPluginManifest(baseZcc({ sandbox: { fs: { exec: ['/x'] } } }))).toThrow();
  });
});
