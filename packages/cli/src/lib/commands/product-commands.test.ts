import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../run-cli.js';
import { resolveAllLaunch } from '@zana-ai/zcc-domain/launch-options';

const teamPreview = { ok: true, value: { launchOptions: {}, resolvedLaunch: resolveAllLaunch({}), location: { kind: 'project-root', projectId: 'p1' }, path: '/repo', branch: 'main', fingerprint: 'trusted', previewToken: 'opaque-token' } };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function router(routes: Record<string, unknown | ((url: URL, init?: RequestInit) => unknown)>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const key = `${method} ${url.pathname}`;
    const handler = routes[key];
    if (handler === undefined) {
      return jsonResponse(404, { error: `unmocked ${key}` });
    }
    const body = typeof handler === 'function' ? handler(url, init) : handler;
    if (body instanceof Response) return body;
    return jsonResponse(200, body);
  }) as typeof fetch;
}

const sampleThread = {
  id: 'thr-1',
  status: 'idle',
  projectId: 'proj-1',
  title: 'Review',
  hostId: 'local',
  environmentId: null
};

describe('product API command groups', () => {
  it('lists and shows threads', async () => {
    const fetchImpl = router({
      'GET /api/v1/threads': { threads: [sampleThread] },
      'GET /api/v1/threads/thr-1': { thread: sampleThread }
    });
    const listed = await runCli(['node', 'zcc', 'thread', 'list', '--json'], { fetchImpl });
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout)[0].id).toBe('thr-1');
    const shown = await runCli(['node', 'zcc', 'thread', 'show', 'thr-1'], { fetchImpl });
    expect(shown.stdout).toContain('thr-1');
  });

  it('names the calling thread on spawn and tell so the receiver can show the sender', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = router({
      'POST /api/v1/threads': (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse(201, { thread: { ...sampleThread, status: 'starting' } });
      },
      'POST /api/v1/threads/thr-1/send': (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { thread: sampleThread };
      }
    });
    const previous = process.env.ZCC_THREAD_ID;
    process.env.ZCC_THREAD_ID = 'thr-sender';
    try {
      await runCli(['node', 'zcc', 'thread', 'spawn', '--project', 'proj-1', '--prompt', 'go'], { fetchImpl });
      await runCli(['node', 'zcc', 'thread', 'tell', 'thr-1', 'hi'], { fetchImpl });
      delete process.env.ZCC_THREAD_ID;
      await runCli(['node', 'zcc', 'thread', 'tell', 'thr-1', 'from', 'operator'], { fetchImpl });
    } finally {
      if (previous === undefined) delete process.env.ZCC_THREAD_ID;
      else process.env.ZCC_THREAD_ID = previous;
    }
    expect(bodies.map(body => body.fromThreadId)).toEqual(['thr-sender', 'thr-sender', undefined]);
  });

  it('spawns, tells, waits, and stops a thread', async () => {
    let status = 'active';
    let told = '';
    const fetchImpl = router({
      'POST /api/v1/threads': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.projectId).toBe('proj-1');
        expect(body.prompt).toContain('review');
        expect(body.origin).toBe('sdk');
        expect(body.visibility).toBe('visible');
        expect(String(body.title ?? '')).not.toContain('[zcc-live:');
        return jsonResponse(201, { thread: { ...sampleThread, status: 'starting' } });
      },
      'POST /api/v1/threads/thr-1/send': (_url, init) => {
        told = JSON.parse(String(init?.body)).text;
        return { thread: sampleThread };
      },
      'GET /api/v1/threads/thr-1': () => ({ thread: { ...sampleThread, status } }),
      'POST /api/v1/threads/thr-1/stop': { ok: true }
    });
    const spawned = await runCli(
      ['node', 'zcc', 'thread', 'spawn', '--project', 'proj-1', '--', 'review', 'the', '--wait', 'handler'],
      { fetchImpl }
    );
    expect(spawned.exitCode).toBe(0);
    expect(spawned.stdout).toContain('thr-1');

    const sent = await runCli(['node', 'zcc', 'thread', 'tell', 'thr-1', 'also', 'check'], { fetchImpl });
    expect(sent.exitCode).toBe(0);
    expect(told).toBe('also check');

    status = 'idle';
    let now = 0;
    const waited = await runCli(['node', 'zcc', 'thread', 'wait', 'thr-1', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        now += 500;
      }
    });
    expect(waited.exitCode).toBe(0);
    expect(waited.stdout).toContain('idle');

    const stopped = await runCli(['node', 'zcc', 'thread', 'stop', 'thr-1'], { fetchImpl });
    expect(stopped.stdout).toContain('stopped');
  });

  it('spawn --wait polls until idle', async () => {
    let status = 'starting';
    const fetchImpl = router({
      'POST /api/v1/threads': jsonResponse(201, { thread: { ...sampleThread, status: 'starting' } }),
      'GET /api/v1/threads/thr-1': () => ({ thread: { ...sampleThread, status } }),
      'GET /api/v1/threads/thr-1/interactions': { interactions: [] }
    });
    let now = 0;
    const waited = await runCli(
      ['node', 'zcc', 'thread', 'spawn', '--project', 'proj-1', '--prompt', 'review', '--wait', '--timeout', '2s'],
      {
        fetchImpl,
        nowMs: () => now,
        sleep: async () => {
          status = 'idle';
          now += 500;
        }
      }
    );
    expect(waited.exitCode).toBe(0);
    expect(waited.stdout).toContain('idle');
  });

  it('wait --until quiet stays until background commands drain', async () => {
    let commands = 1;
    const fetchImpl = router({
      'GET /api/v1/threads/thr-1': () => ({
        thread: {
          ...sampleThread,
          status: 'idle',
          activity: { activeBackgroundCommandCount: commands }
        }
      })
    });
    let now = 0;
    const pending = runCli(['node', 'zcc', 'thread', 'wait', 'thr-1', '--until', 'quiet', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        commands = 0;
        now += 500;
      }
    });
    const waited = await pending;
    expect(waited.exitCode).toBe(0);
  });

  it('wait --until turn returns while a background command is still running', async () => {
    const fetchImpl = router({
      'GET /api/v1/threads/thr-1': {
        thread: {
          ...sampleThread,
          status: 'idle',
          activity: { activeBackgroundCommandCount: 1 }
        }
      }
    });
    const waited = await runCli(['node', 'zcc', 'thread', 'wait', 'thr-1', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => 0,
      sleep: async () => undefined
    });
    expect(waited.exitCode).toBe(0);
  });

  it('lists and soft-stops background commands', async () => {
    let commands = [{ itemId: 'task:1', taskType: 'local_bash', description: 'npm run dev' }];
    const stopBodies: unknown[] = [];
    const fetchImpl = router({
      'GET /api/v1/threads/thr-1/timeline': () => ({ activeBackgroundCommands: commands }),
      'POST /api/v1/threads/thr-1/background/stop': (_url, init) => {
        stopBodies.push(JSON.parse(String(init?.body)));
        return { ok: true, stopped: ['task:1'], requested: [] };
      },
      'GET /api/v1/threads/thr-1': () => ({
        thread: {
          ...sampleThread,
          status: 'idle',
          activity: { activeBackgroundCommandCount: commands.length }
        }
      }),
      'POST /api/v1/threads/thr-1/stop': { ok: true }
    });
    const listed = await runCli(['node', 'zcc', 'thread', 'background', 'list', 'thr-1'], { fetchImpl });
    expect(listed.stdout).toContain('npm run dev');
    let now = 0;
    const stopped = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        commands = [];
        now += 500;
      }
    });
    expect(stopped.exitCode).toBe(0);
    commands = [{ itemId: 'task:1', taskType: 'local_bash', description: 'npm run dev' }];
    const one = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', 'task:1', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        commands = [];
        now += 500;
      }
    });
    expect(one.exitCode).toBe(0);
    expect(stopBodies).toEqual([{}, { itemIds: ['task:1'] }]);
    const forced = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', '--force'], { fetchImpl });
    expect(forced.stdout).toContain('stopped');
  });

  it('waits only for targeted background items, and rejects --force with item ids', async () => {
    let commands = [
      { itemId: 'vite', taskType: 'local_bash', description: 'vite' },
      { itemId: 'tsc', taskType: 'local_bash', description: 'tsc -w' }
    ];
    const fetchImpl = router({
      'GET /api/v1/threads/thr-1/timeline': () => ({ activeBackgroundCommands: commands, activeWorkflows: [] }),
      'POST /api/v1/threads/thr-1/background/stop': { ok: true, stopped: ['vite'], requested: [] }
    });
    let now = 0;
    const deps = {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        commands = commands.filter((row) => row.itemId !== 'vite');
        now += 1000;
      }
    };
    const one = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', 'vite', '--timeout', '5s'], deps);
    expect(one.exitCode).toBe(0);
    expect(one.stdout).toContain('vite stopped');

    const stuck = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', 'tsc', '--timeout', '2s'], deps);
    expect(stuck.exitCode).toBe(124);
    expect(stuck.stderr).toContain('tsc');

    const forced = await runCli(['node', 'zcc', 'thread', 'background', 'stop', 'thr-1', 'tsc', '--force'], deps);
    expect(forced.exitCode).toBe(2);
    expect(forced.stderr).toContain('--force');
  });

  it('prints a deprecation on zcc run / agent send / term', async () => {
    const fetchImpl = router({
      'POST /api/v1/threads': jsonResponse(201, { thread: sampleThread }),
      'POST /api/v1/threads/thr-1/send': { thread: sampleThread },
      'GET /api/v1/terminals': { sessions: [] },
      'POST /api/v1/terminals/s1/close': { ok: true }
    });
    const run = await runCli(['node', 'zcc', 'run', 'proj-1', 'hello'], { fetchImpl });
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toMatch(/deprecated.*thread spawn/);
    const send = await runCli(['node', 'zcc', 'agent', 'send', 'thr-1', 'hi'], { fetchImpl });
    expect(send.stderr).toMatch(/deprecated.*thread tell/);
    const term = await runCli(['node', 'zcc', 'term', 'ls'], { fetchImpl });
    expect(term.stderr).toMatch(/deprecated.*terminal/);
    const closed = await runCli(['node', 'zcc', 'term', 'close', 's1'], { fetchImpl });
    expect(closed.stderr).toMatch(/deprecated/);
    expect(closed.stdout).toContain('closed');
  });

  it('launches a CLI Agent over product HTTP', async () => {
    const fetchImpl = router({
      'POST /api/v1/cli-agents': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.projectId).toBe('proj-1');
        expect(body.profile).toBe('claude');
        expect(body.prompt).toContain('hi');
        expect(String(body.title ?? '')).not.toContain('[zcc-live:');
        return jsonResponse(201, { session: { id: 's1', status: 'working', projectId: 'proj-1', profile: 'claude' } });
      }
    });
    const launched = await runCli(
      ['node', 'zcc', 'agent', 'launch', '--project', 'proj-1', '--prompt', 'hi there', '--title', 'Work'],
      { fetchImpl }
    );
    expect(launched.exitCode).toBe(0);
    expect(launched.stdout).toContain('s1');
  });

  it('sends CLI Agent routing flags and does not live-tag the title', async () => {
    const fetchImpl = router({
      'POST /api/v1/cli-agents': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.title).toBe('Review');
        expect(String(body.title)).not.toContain('[zcc-live:');
        expect(body.harnessRouting).toEqual({
          schemaVersion: 1,
          byAdapter: {
            opencode: { executionState: 'autonomous', modelLevel: 'high' }
          }
        });
        return jsonResponse(201, {
          session: { id: 's1', status: 'working', projectId: 'proj-1', profile: 'opencode', title: 'Review' }
        });
      }
    });
    const launched = await runCli([
      'node', 'zcc', 'agent', 'launch',
      '--project', 'proj-1',
      '--prompt', 'hi',
      '--profile', 'opencode',
      '--title', 'Review',
      '--execution-state', 'autonomous',
      '--model-level', 'high'
    ], { fetchImpl });
    expect(launched.exitCode).toBe(0);
    expect(launched.stdout).toContain('s1');
  });

  it('rejects CLI Agent --role together with --model-level', async () => {
    const launched = await runCli([
      'node', 'zcc', 'agent', 'launch',
      '--project', 'proj-1',
      '--prompt', 'hi',
      '--profile', 'opencode',
      '--role', 'build',
      '--model-level', 'high'
    ], { fetchImpl: router({}) });
    expect(launched.exitCode).toBe(2);
    expect(launched.stderr).toMatch(/mutually exclusive/i);
  });

  it('waits, replies, and stops a CLI Agent', async () => {
    let status = 'working';
    let replied = '';
    let stopped = false;
    const fetchImpl = router({
      'POST /api/v1/cli-agents': jsonResponse(201, {
        session: { id: 's1', status: 'working', projectId: 'proj-1', profile: 'claude' }
      }),
      'GET /api/v1/cli-agents/s1': () => ({
        session: { id: 's1', status, projectId: 'proj-1', profile: 'claude' }
      }),
      'POST /api/v1/cli-agents/s1/reply': (_url, init) => {
        replied = JSON.parse(String(init?.body)).text;
        return { ok: true };
      },
      'POST /api/v1/cli-agents/s1/stop': () => {
        stopped = true;
        return { ok: true };
      }
    });
    let now = 0;
    const waitedLaunch = await runCli(
      ['node', 'zcc', 'agent', 'launch', '--project', 'proj-1', '--prompt', 'hi', '--wait', '--timeout', '2s'],
      {
        fetchImpl,
        nowMs: () => now,
        sleep: async () => {
          status = 'idle';
          now += 500;
        }
      }
    );
    expect(waitedLaunch.exitCode).toBe(0);
    expect(waitedLaunch.stdout).toContain('idle');

    status = 'working';
    now = 0;
    const waited = await runCli(['node', 'zcc', 'agent', 'wait', 's1', '--until', 'idle', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        status = 'idle';
        now += 500;
      }
    });
    expect(waited.exitCode).toBe(0);
    expect(waited.stdout).toContain('idle');

    const reply = await runCli(['node', 'zcc', 'agent', 'reply', 's1', 'also', 'check'], { fetchImpl });
    expect(reply.exitCode).toBe(0);
    expect(replied).toBe('also check');

    const stoppedResult = await runCli(['node', 'zcc', 'agent', 'stop', 's1'], { fetchImpl });
    expect(stoppedResult.exitCode).toBe(0);
    expect(stopped).toBe(true);
    expect(stoppedResult.stdout).toContain('stopped');
  });

  it('janitors tagged live sessions', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-live-cleanup-'));
    try {
      const fetchImpl = router({
        'GET /api/v1/threads': { threads: [] },
        'GET /api/v1/cli-agents': { sessions: [] }
      });
      const cleaned = await runCli(['node', 'zcc', 'live', 'cleanup', '--stale'], { fetchImpl, dataDir });
      expect(cleaned.exitCode).toBe(0);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('lists machines, projects, skills, settings, terminals, environments', async () => {
    const fetchImpl = router({
      'GET /api/v1/hosts': [{ id: 'h1', name: 'Laptop', status: 'connected' }],
      'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'App', tag: 'app', path: '/tmp/app' }] },
      'GET /api/v1/plugins/contributions': { pluginSkills: [{ pluginId: 'tasks', name: 'Tasks', skillNames: ['tasks'] }] },
      'GET /api/v1/config': { config: { theme: 'dark' } },
      'GET /api/v1/terminals': { sessions: [{ id: 's1', status: 'running', projectId: 'p1', title: 'dev' }] },
      'GET /api/v1/environments/e1/status': { dirty: false }
    });
    expect((await runCli(['node', 'zcc', 'machine', 'list'], { fetchImpl })).stdout).toContain('Laptop');
    expect((await runCli(['node', 'zcc', 'project', 'list', '--json'], { fetchImpl })).stdout).toContain('App');
    expect((await runCli(['node', 'zcc', 'skill', 'list'], { fetchImpl })).stdout).toContain('tasks');
    expect((await runCli(['node', 'zcc', 'settings', 'show', '--json'], { fetchImpl })).stdout).toContain('dark');
    expect((await runCli(['node', 'zcc', 'terminal', 'list'], { fetchImpl })).stdout).toContain('s1');
    expect((await runCli(['node', 'zcc', 'environment', 'status', 'e1', '--json'], { fetchImpl })).stdout).toContain('dirty');
  });

  it('lists and kills confined project and environment processes', async () => {
    let killedBody: unknown;
    const fetchImpl = router({
      'GET /api/v1/projects/p1/processes': {
        processes: [{ pid: 4242, cwd: '/tmp/app', command: 'vite' }],
        truncated: false,
        supported: true
      },
      'POST /api/v1/projects/p1/processes/kill': (_url: URL, init?: RequestInit) => {
        killedBody = init?.body ? JSON.parse(String(init.body)) : null;
        return { killed: [{ pid: 4242, cwd: '/tmp/app', command: 'vite' }] };
      },
      'GET /api/v1/environments/e1/processes': {
        processes: [{ pid: 99, cwd: '/tmp/wt', command: 'sleep' }],
        truncated: false,
        supported: true
      }
    });
    const listed = await runCli(['node', 'zcc', 'project', 'processes', 'list', 'p1'], { fetchImpl });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('4242');
    expect(listed.stdout).toContain('vite');
    const killed = await runCli(['node', 'zcc', 'project', 'processes', 'kill', 'p1', '--pid', '4242'], { fetchImpl });
    expect(killed.exitCode).toBe(0);
    expect(killedBody).toEqual({ pids: [4242] });
    expect((await runCli(['node', 'zcc', 'environment', 'processes', 'e1'], { fetchImpl })).stdout).toContain('sleep');
    expect((await runCli(['node', 'zcc', 'project', 'processes', 'kill', 'p1'])).exitCode).toBe(2);
  });

  it('status dashboard uses projects + threads', async () => {
    const fetchImpl = router({
      'GET /api/v1/projects': { projects: [{ id: 'p1' }] },
      'GET /api/v1/threads': { threads: [sampleThread] }
    });
    const result = await runCli(['node', 'zcc', 'status', '--json'], { fetchImpl });
    expect(JSON.parse(result.stdout)).toMatchObject({ projectCount: 1, threadCount: 1 });
  });

  it('creates a project and a terminal', async () => {
    const fetchImpl = router({
      'POST /api/v1/projects': { project: { id: 'p2', name: 'New', path: '/tmp/new' } },
      'POST /api/v1/terminals': { value: { id: 's2', status: 'running', projectId: 'p2', title: 'sh' } }
    });
    const created = await runCli(
      ['node', 'zcc', 'project', 'create', '--path', '/tmp/new', '--host', 'h1'],
      { fetchImpl }
    );
    expect(created.stdout).toContain('p2');
    const term = await runCli(
      ['node', 'zcc', 'terminal', 'create', '--project', 'p2', '--title', 'sh'],
      { fetchImpl }
    );
    expect(term.stdout).toContain('s2');
  });

  it('shows, tails, and waits on a product terminal', async () => {
    let status = 'running';
    let text = '';
    const fetchImpl = router({
      'GET /api/v1/terminals/s2': () => ({ session: { id: 's2', status, title: 'vite', launchCommand: 'npm run dev' } }),
      'GET /api/v1/terminals/s2/output': () => ({ text, truncated: false })
    });
    const shown = await runCli(['node', 'zcc', 'terminal', 'show', 's2', '--json'], { fetchImpl });
    expect(JSON.parse(shown.stdout).launchCommand).toBe('npm run dev');
    const output = await runCli(['node', 'zcc', 'terminal', 'output', 's2'], { fetchImpl });
    expect(output.exitCode).toBe(0);
    let now = 0;
    const waited = await runCli(
      ['node', 'zcc', 'terminal', 'wait', 's2', '--contains', 'Local:', '--timeout', '2s'],
      {
        fetchImpl,
        nowMs: () => now,
        sleep: async () => {
          text = 'Local: http://localhost:5173';
          now += 500;
        }
      }
    );
    expect(waited.exitCode).toBe(0);
    now = 0;
    status = 'running';
    const exitWait = await runCli(['node', 'zcc', 'terminal', 'wait', 's2', '--exit', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        status = 'exited';
        now += 500;
      }
    });
    expect(exitWait.exitCode).toBe(0);
  });

  it('fails closed when the app is down', async () => {
    const result = await runCli(['node', 'zcc', 'thread', 'list'], {
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      }
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/not running/);
  });

  it('covers remaining thread / machine / project / skill / settings verbs', async () => {
    const fetchImpl = router({
      'GET /api/v1/threads/thr-1/timeline': { events: [] },
      'GET /api/v1/threads/thr-1/interactions': { interactions: [] },
      'POST /api/v1/threads/thr-1/fork': { thread: { ...sampleThread, id: 'thr-2' } },
      'POST /api/v1/threads/thr-1/archive': { ok: true },
      'POST /api/v1/threads/thr-1/unarchive': { ok: true },
      'POST /api/v1/threads/thr-1/open': { ok: true },
      'GET /api/v1/hosts/h1': { id: 'h1', name: 'Laptop', status: 'connected' },
      'POST /api/v1/hosts/join-codes': { code: 'join-1' },
      'PATCH /api/v1/hosts/h1': { id: 'h1', name: 'Studio', status: 'connected' },
      'DELETE /api/v1/hosts/h1': { ok: true },
      'GET /api/v1/hosts/h1/provider-clis/status': { clis: [] },
      'POST /api/v1/hosts/h1/provider-clis/install': { type: 'completed', provider: 'codex', exitCode: 0, success: true },
      'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'App', tag: 'app', path: '/tmp/app' }] },
      'GET /api/v1/projects/p1/paths': { paths: ['src/a.ts'] },
      'GET /api/v1/hosts': [{ id: 'desktop', isPrimary: true }],
      'POST /api/v1/fs/read': { ok: true, content: 'hello' },
      'GET /api/v1/projects/p1/commands': { commands: [] },
      'GET /api/v1/plugins/contributions': { pluginSkills: [{ pluginId: 'tasks', skillNames: ['tasks'] }] },
      'GET /api/v1/system/cli-skills': { machines: [] },
      'POST /api/v1/system/cli-skills/install': { ok: true },
      'PATCH /api/v1/config': { config: { theme: 'light' } },
      'POST /api/v1/terminals/s1/input': { ok: true },
      'GET /api/v1/environments/e1/diff': { files: [] },
      'GET /api/v1/environments/e1/diff/files': { files: [] },
      'GET /api/v1/environments/e1/pull-request': { url: null }
    });
    expect((await runCli(['node', 'zcc', 'thread', 'log', 'thr-1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'thread', 'fork', 'thr-1'], { fetchImpl })).stdout).toContain('thr-2');
    expect((await runCli(['node', 'zcc', 'thread', 'archive', 'thr-1'], { fetchImpl })).stdout).toContain('archived');
    expect((await runCli(['node', 'zcc', 'thread', 'unarchive', 'thr-1'], { fetchImpl })).stdout).toContain('unarchived');
    expect((await runCli(['node', 'zcc', 'thread', 'open', 'thr-1'], { fetchImpl })).stdout).toContain('opened');
    expect((await runCli(['node', 'zcc', 'thread', 'open', 'thr-1', '--file', 'src/a.ts'], { fetchImpl })).stdout).toContain('opened');
    expect((await runCli(['node', 'zcc', 'thread', 'interactions', 'thr-1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'machine', 'show', 'h1'], { fetchImpl })).stdout).toContain('Laptop');
    expect((await runCli(['node', 'zcc', 'machine', 'join-code', '--json'], { fetchImpl })).stdout).toContain('join-1');
    expect((await runCli(['node', 'zcc', 'machine', 'rename', 'h1', 'Studio'], { fetchImpl })).stdout).toContain('Studio');
    expect((await runCli(['node', 'zcc', 'machine', 'remove', 'h1'], { fetchImpl })).stdout).toContain('removed');
    expect((await runCli(['node', 'zcc', 'machine', 'provider-cli', 'status', 'h1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'machine', 'provider-cli', 'install', 'h1', 'codex'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'project', 'show', 'p1'], { fetchImpl })).stdout).toContain('App');
    expect((await runCli(['node', 'zcc', 'project', 'files', 'p1', '--json'], { fetchImpl })).stdout).toContain('src/a.ts');
    expect((await runCli(['node', 'zcc', 'project', 'content', 'p1', 'README.md'], { fetchImpl })).stdout).toContain('hello');
    expect((await runCli(['node', 'zcc', 'project', 'skills', 'p1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'skill', 'show', 'tasks'], { fetchImpl })).stdout).toContain('tasks');
    expect((await runCli(['node', 'zcc', 'skill', 'cli-skills-status', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'skill', 'install-cli-skills', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'settings', 'appearance', 'theme', 'light', '--json'], { fetchImpl })).stdout).toContain('light');
    expect((await runCli(['node', 'zcc', 'terminal', 'send', 's1', '--text', 'ls'], { fetchImpl })).stdout).toContain('ok');
    expect((await runCli(['node', 'zcc', 'environment', 'diff', 'e1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'environment', 'diff-files', 'e1', '--json'], { fetchImpl })).exitCode).toBe(0);
    expect((await runCli(['node', 'zcc', 'environment', 'pull-request', 'e1', '--json'], { fetchImpl })).exitCode).toBe(0);
  });

  it('parses JSON arrays for settings general writes', async () => {
    let body: unknown;
    const fetchImpl = router({
      'PATCH /api/v1/config': (_url, init) => {
        body = JSON.parse(String(init?.body));
        return { config: body };
      }
    });
    const result = await runCli(
      ['node', 'zcc', 'settings', 'general', 'disabledBundledSkills', '["zcc-cli"]', '--json'],
      { fetchImpl }
    );
    expect(result.exitCode).toBe(0);
    expect(body).toEqual({ disabledBundledSkills: ['zcc-cli'] });
  });

  it('returns usage errors for missing ids', async () => {
    const fetchImpl = router({});
    expect((await runCli(['node', 'zcc', 'thread', 'show'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'thread', 'nope', 'x'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'machine', 'show'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'project', 'create'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'guide', 'nope'])).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'help'])).stdout).toContain('USAGE:');
  });

  describe('thread notifications', () => {
    const state = {
      threadId: 'thr-1',
      own: 'inherit',
      effective: 'input-only',
      source: 'child-default',
      defaultLevel: 'all',
      childLevel: 'input-only'
    };

    it('shows the effective level and where it comes from', async () => {
      const fetchImpl = router({ 'GET /api/v1/threads/thr-1/notification-level': state });
      const shown = await runCli(['node', 'zcc', 'thread', 'notifications', 'thr-1'], { fetchImpl });
      expect(shown.exitCode).toBe(0);
      expect(shown.stdout).toContain('thr-1\tinput-only\tNeeds input only (child-thread default)');
      expect(shown.stdout).toContain('own inherit\tdefault all\tchild default input-only');
      const json = await runCli(['node', 'zcc', 'thread', 'notifications', 'thr-1', '--json'], { fetchImpl });
      expect(JSON.parse(json.stdout)).toMatchObject({ effective: 'input-only', source: 'child-default' });
    });

    it('sets a level with a PUT and encodes the thread id', async () => {
      let seen: { method?: string; path?: string; body?: unknown } = {};
      const fetchImpl = router({
        'PUT /api/v1/threads/thr%2F1/notification-level': (url, init) => {
          seen = { method: init?.method, path: url.pathname, body: JSON.parse(String(init?.body)) };
          return { ...state, threadId: 'thr/1', own: 'muted', effective: 'muted', source: 'self' };
        }
      });
      const set = await runCli(['node', 'zcc', 'thread', 'notifications', 'thr/1', 'muted'], { fetchImpl });
      expect(set.exitCode).toBe(0);
      expect(set.stdout).toContain('Muted (set on this thread)');
      expect(seen).toEqual({
        method: 'PUT',
        path: '/api/v1/threads/thr%2F1/notification-level',
        body: { level: 'muted' }
      });
    });

    it('rejects a missing id, a bad level and stray arguments before calling the server', async () => {
      const calls: string[] = [];
      const fetchImpl = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return jsonResponse(200, state);
      }) as typeof fetch;
      for (const argv of [
        ['thread', 'notifications'],
        ['thread', 'notifications', 'thr-1', 'loud'],
        ['thread', 'notifications', 'thr-1', 'muted', 'extra']
      ]) {
        const result = await runCli(['node', 'zcc', ...argv], { fetchImpl });
        expect(result.exitCode).toBe(2);
      }
      expect(calls).toEqual([]);
    });

    it('relays server failures as errors', async () => {
      const fetchImpl = router({
        'GET /api/v1/threads/thr-1/notification-level': jsonResponse(404, { error: 'unknown-thread', message: 'thread is not registered' }),
        'PUT /api/v1/threads/thr-1/notification-level': jsonResponse(409, { error: 'notification-limit', message: 'too many overrides' })
      });
      expect((await runCli(['node', 'zcc', 'thread', 'notifications', 'thr-1'], { fetchImpl })).exitCode).not.toBe(0);
      const full = await runCli(['node', 'zcc', 'thread', 'notifications', 'thr-1', 'muted'], { fetchImpl });
      expect(full.exitCode).not.toBe(0);
      expect(full.stderr).toContain('too many overrides');
    });
  });

  it('posts a confined file preview body on thread open --file', async () => {
    let body: unknown;
    const fetchImpl = router({
      'POST /api/v1/threads/thr-1/open': (_url, init) => {
        body = JSON.parse(String(init?.body));
        return { delivered: 1, path: 'src/a.ts', source: 'workspace' };
      }
    });
    const opened = await runCli(
      ['node', 'zcc', 'thread', 'open', 'thr-1', '--file', 'src/a.ts', '--line', '12', '--source', 'workspace'],
      { fetchImpl }
    );
    expect(opened.exitCode).toBe(0);
    expect(body).toEqual({
      file: { source: 'workspace', path: 'src/a.ts', lineNumber: 12 }
    });
    expect((await runCli(['node', 'zcc', 'thread', 'open', 'thr-1', '--source', 'workspace'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'thread', 'open', 'thr-1', '--line', '3'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'thread', 'open', 'thr-1', '--file', 'a.ts', '--source', 'other'], { fetchImpl })).exitCode).toBe(2);
  });

  it('launches, waits, answers, and stops a team job', async () => {
    let body: unknown;
    let answerBody: unknown;
    let state = 'RUNNING';
    const fetchImpl = router({
      'POST /api/v1/teams/preview': teamPreview,
      'POST /api/v1/teams/launch': (_url, init) => {
        body = JSON.parse(String(init?.body));
        return jsonResponse(201, { ok: true, value: { kind: 'job', id: 'ex-1', state: 'RUNNING' } });
      },
      'GET /api/v1/executions/ex-1': () => ({ ok: true, value: { kind: 'job', id: 'ex-1', state, ...(state === 'COMPLETED' ? { result: 'Persisted team output' } : {}) } }),
      'POST /api/v1/executions/ex-1/answer': (_url, init) => {
        answerBody = JSON.parse(String(init?.body));
        return { ok: true, value: { id: 'ex-1', state: 'RUNNING' } };
      },
      'POST /api/v1/executions/ex-1/stop': { ok: true, value: { id: 'ex-1', state: 'STOPPED' } }
    });
    const launched = await runCli(
      ['node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', 'ship it', '--json'],
      { fetchImpl }
    );
    expect(launched.exitCode).toBe(0);
    expect(JSON.parse(launched.stdout).id).toBe('ex-1');
    expect(body).toMatchObject({
      teamId: 't1',
      projectId: 'p1',
      goal: 'ship it',
      mode: 'freeform'
    });

    const shown = await runCli(['node', 'zcc', 'team', 'status', 'ex-1'], { fetchImpl });
    expect(shown.stdout).toContain('ex-1');

    let now = 0;
    const waited = runCli(['node', 'zcc', 'team', 'wait', 'ex-1', '--timeout', '2s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        state = 'COMPLETED';
        now += 500;
      }
    });
    expect((await waited).exitCode).toBe(0);

    now = 0;
    state = 'RUNNING';
    const timedOut = await runCli(['node', 'zcc', 'team', 'wait', 'ex-1', '--timeout', '1s'], {
      fetchImpl,
      nowMs: () => now,
      sleep: async () => {
        now += 500;
      }
    });
    expect(timedOut.exitCode).toBe(124);

    expect((await runCli(['node', 'zcc', 'team', 'answer', 'ex-1', '--text', 'yes', '--blocker', 'block-1'], { fetchImpl })).exitCode).toBe(0);
    expect(answerBody).toEqual({ message: 'yes', blockerId: 'block-1' });
    expect((await runCli(['node', 'zcc', 'team', 'stop', 'ex-1'], { fetchImpl })).stdout).toContain('stopped');
    expect((await runCli(['node', 'zcc', 'team', 'launch'], { fetchImpl })).exitCode).toBe(2);
    expect((await runCli(['node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', 'x', '--mode', 'nope'], { fetchImpl })).exitCode).toBe(2);
  });

  it('reads a goal from @file', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'zcc-team-goal-'));
    const file = join(dir, 'goal.txt');
    writeFileSync(file, 'do the thing\n');
    let body: { goal?: string } = {};
    const fetchImpl = router({
      'POST /api/v1/teams/preview': teamPreview,
      'POST /api/v1/teams/launch': (_url, init) => {
        body = JSON.parse(String(init?.body));
        return jsonResponse(201, { ok: true, value: { kind: 'job', id: 'execution-1', state: 'RUNNING' } });
      }
    });
    const launched = await runCli(
      ['node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', `@${file}`, '--mode', 'freeform'],
      { fetchImpl }
    );
    expect(launched.exitCode).toBe(0);
    expect(body.goal).toBe('do the thing');

    writeFileSync(file, 'x'.repeat(4_001));
    const oversized = await runCli(
      ['node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', `@${file}`],
      { fetchImpl }
    );
    expect(oversized.exitCode).toBe(2);
    expect(oversized.stderr).toContain('exceeds 4000 bytes');
  });

  it('defaults a prose goal to freeform and reports INVALID_PLAN for explicit structured', async () => {
    const modes: unknown[] = [];
    const fetchImpl = router({
      'POST /api/v1/teams/preview': teamPreview,
      'POST /api/v1/teams/launch': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        modes.push(body.mode);
        return body.mode === 'structured'
          ? jsonResponse(422, { ok: false, code: 'INVALID_PLAN', message: 'provided structured plan is invalid' })
          : jsonResponse(201, { ok: true, value: { kind: 'job', id: 'execution-1', state: 'RUNNING' } });
      }
    });
    const base = ['node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', 'ship it'];
    const dflt = await runCli(base, { fetchImpl });
    expect(dflt.exitCode).toBe(0);
    expect(dflt.stdout).toContain('execution-1');
    const strict = await runCli([...base, '--mode', 'structured'], { fetchImpl });
    expect(strict.exitCode).not.toBe(0);
    expect(strict.stderr).toContain('INVALID_PLAN');
    expect(modes).toEqual(['freeform', 'structured']);
  });

  it('waits for a terminal team launch and sends optional launch fields', async () => {
    let body: unknown;
    let state = 'RUNNING';
    let now = 0;
    const fetchImpl = router({
      'POST /api/v1/teams/preview': teamPreview,
      'POST /api/v1/teams/launch': (_url, init) => {
        body = JSON.parse(String(init?.body));
        return jsonResponse(201, { ok: true, value: { kind: 'job', id: 'execution-1', state } });
      },
      'GET /api/v1/executions/execution-1': () => ({ ok: true, value: { kind: 'job', id: 'execution-1', state, ...(state === 'COMPLETED' ? { result: 'Persisted team output' } : {}) } })
    });
    const launched = await runCli(
      [
        'node', 'zcc', 'team', 'launch', '--team', 't1', '--project', 'p1', '--goal', 'ship it',
        '--title', 'Release', '--summary', 'Verify release', '--wait', '--timeout', '2s'
      ],
      {
        fetchImpl,
        nowMs: () => now,
        sleep: async () => {
          state = 'COMPLETED';
          now += 500;
        }
      }
    );
    expect(launched.exitCode).toBe(0);
    expect(launched.stdout).toBe('Persisted team output\n');
    expect(body).toEqual({
      teamId: 't1',
      projectId: 'p1',
      goal: 'ship it',
      mode: 'freeform',
      previewToken: 'opaque-token',
      title: 'Release',
      summary: 'Verify release'
    });
  });

  it('rejects excessive waits and surfaces status failures immediately', async () => {
    expect((await runCli(['node', 'zcc', 'team', 'wait', 'ex-1', '--timeout', '25h'])).exitCode).toBe(2);

    let requests = 0;
    let sleeps = 0;
    const failed = await runCli(['node', 'zcc', 'team', 'wait', 'ex-1', '--timeout', '2s'], {
      fetchImpl: router({
        'GET /api/v1/executions/ex-1': () => {
          requests += 1;
          return jsonResponse(500, { code: 'INTERNAL', message: 'status failed' });
        }
      }),
      nowMs: () => 0,
      sleep: async () => {
        sleeps += 1;
      }
    });
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain('status failed');
    expect(requests).toBe(1);
    expect(sleeps).toBe(0);
  });

  it('forwards caller attestation from an app-spawned CLI environment', async () => {
    const previousId = process.env.ZCC_SESSION_ID;
    const previousToken = process.env.ZCC_SESSION_TOKEN;
    let headers: Headers | undefined;
    process.env.ZCC_SESSION_ID = 'session-1';
    process.env.ZCC_SESSION_TOKEN = 'credential-1';
    try {
      const result = await runCli(['node', 'zcc', 'team', 'status', 'ex-1'], {
        fetchImpl: async (_input, init) => {
          headers = new Headers(init?.headers);
          return jsonResponse(200, { ok: true, value: { kind: 'job', id: 'ex-1', state: 'RUNNING' } });
        }
      });
      expect(result.exitCode).toBe(0);
    } finally {
      if (previousId === undefined) delete process.env.ZCC_SESSION_ID;
      else process.env.ZCC_SESSION_ID = previousId;
      if (previousToken === undefined) delete process.env.ZCC_SESSION_TOKEN;
      else process.env.ZCC_SESSION_TOKEN = previousToken;
    }
    expect(headers?.get('x-zcc-caller-session-id')).toBe('session-1');
    expect(headers?.get('x-zcc-caller-credential')).toBe('credential-1');
  });

  it('lists desktop browser instances and reads a host file', async () => {
    const fetchImpl = router({
      'POST /api/v1/desktop-browsers/instances': (_url, init) => {
        expect(JSON.parse(String(init?.body)).hostId).toBe('host-1');
        return { instances: [{ instanceId: 'desktop', generation: 'g1', label: 'Desktop' }] };
      },
      'POST /api/v1/desktop-browsers/create': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.threadId).toBe('thr-1');
        expect(body.url).toBe('https://example.test');
        return { tab: { tabId: 'browser:1' } };
      },
      'POST /api/v1/files/read': (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.hostId).toBe('host-1');
        expect(body.path).toBe('/tmp/shot.jpg');
        return { content: 'hello', contentEncoding: 'utf8' };
      }
    });
    const listed = await runCli(['node', 'zcc', 'browser', 'instances', '--host', 'host-1', '--json'], {
      fetchImpl
    });
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout).instances[0].instanceId).toBe('desktop');

    const created = await runCli(
      [
        'node',
        'zcc',
        'browser',
        'create',
        '--host',
        'host-1',
        '--instance',
        'desktop',
        '--generation',
        'g1',
        '--thread',
        'thr-1',
        '--url',
        'https://example.test'
      ],
      { fetchImpl }
    );
    expect(created.exitCode).toBe(0);
    expect(created.stdout).toContain('browser:1');

    const missingHost = await runCli(['node', 'zcc', 'browser', 'instances'], { fetchImpl });
    expect(missingHost.exitCode).toBe(2);

    const read = await runCli(['node', 'zcc', 'file', 'read', '/tmp/shot.jpg', '--host', 'host-1', '--json'], {
      fetchImpl
    });
    expect(read.exitCode).toBe(0);
    expect(JSON.parse(read.stdout).content).toBe('hello');

    const missingFileHost = await runCli(['node', 'zcc', 'file', 'read', '/tmp/shot.jpg'], { fetchImpl });
    expect(missingFileHost.exitCode).toBe(2);
  });
});

describe('registered Project file access', () => {
  const project = { id: 'rem', hostId: 'linux', path: '/desktop/placeholder', remote: { remotePath: '/home/dev/' } };
  it('uses the registered SSH host and checkout for search and scoped text reads', async () => {
    const requests: unknown[] = [];
    const fetchImpl = router({
      'GET /api/v1/projects': [project],
      'GET /api/v1/projects/rem/paths': (url: URL) => {
        requests.push(Object.fromEntries(url.searchParams));
        return { paths: ['README.md'] };
      },
      'POST /api/v1/fs/read': (_url: URL, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)));
        return { ok: true, content: 'hello' };
      }
    });
    const run = (...args: string[]) => runCli(['node', 'zcc', 'project', ...args, '--json'], { fetchImpl });
    expect((await run('files', 'rem', '--query', 'read')).exitCode).toBe(0);
    expect(JSON.parse((await run('content', 'rem', 'doc/README.md')).stdout)).toBe('hello');
    expect(requests).toEqual([{ hostId: 'linux', query: 'read' },
      { path: '/home/dev/doc/README.md', scope: { projectId: 'rem', hostId: 'linux' } }]);
  });

  it('does not fall back to the desktop for missing or incomplete remote registrations', async () => {
    for (const row of [{ ...project, hostId: undefined }, { ...project, remote: {} }, { id: 'other' }]) {
      const fetchImpl = router({ 'GET /api/v1/projects': [row] });
      const result = await runCli(['node', 'zcc', 'project', 'files', 'rem'], { fetchImpl });
      expect(result.stderr).toMatch(/unavailable|project not found/);
    }
  });

  it('refuses paths outside the Project and reports binary or unavailable files', async () => {
    const run = (file: string, response: unknown) => runCli(['node', 'zcc', 'project', 'content', 'rem', file], {
      fetchImpl: router({ 'GET /api/v1/projects': [project], 'POST /api/v1/fs/read': response })
    });
    for (const path of ['../outside', '/absolute', 'D:/file', 'a\\..\\outside', '']) {
      expect((await run(path, {})).exitCode).toBe(2);
    }
    expect((await run('image', { binary: true })).stderr).toContain('text file');
    expect((await run('gone', jsonResponse(404, { message: 'file not found' }))).exitCode).toBe(3);
  });
});

describe('machine provider installer', () => {
  const invoke = (events: unknown[]) => {
    const fetchImpl = router({ 'POST /api/v1/hosts/h/provider-clis/install': (_url: URL, init?: RequestInit) => {
      if (JSON.stringify(JSON.parse(String(init?.body))) !== JSON.stringify({ provider: 'codex', actionKind: 'install' })) {
        return jsonResponse(400, { message: 'missing action' });
      }
      return new Response(events.map(event => typeof event === 'string' ? event : JSON.stringify(event)).join('\n'));
    } });
    return runCli(['node', 'zcc', 'machine', 'provider-cli', 'install', 'h', 'codex', '--json'], { fetchImpl });
  };
  const start = { type: 'started', provider: 'codex', command: 'install' };
  const end = { type: 'completed', provider: 'codex', success: true, exitCode: 0, signal: null };
  it('requires a successful terminal event and reports redacted diagnostics', async () => {
    expect((await invoke([start, end])).exitCode).toBe(0);
    for (const stream of [[start], [end, end], [start, 'invalid'], [{ ...end, provider: 'pi' }], []]) {
      expect((await invoke(stream)).stderr).toContain('Incomplete');
    }
    const failed = await invoke([start, { type: 'output', provider: 'codex', text: 'private npm error code EACCES' },
      { ...end, success: false, exitCode: 1 }]);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain('EACCES');
    expect(failed.stdout).not.toContain('private');
    const rejected = await invoke([{ type: 'error', provider: 'codex', message: 'offline token=private' }]);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain('offline token=[redacted]');
    expect(rejected.stdout).not.toContain('private');
  });
});
