import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { applyCheckpoint, checkoutArtifact, runCheckoutHook } from './adapters/checkout.js';
import { enrolled } from './adapters/enrolled.js';
import { hosted } from './adapters/hosted.js';
import type { MachineTransport } from './adapters/machine-transport.js';
import { planner } from './adapters/planner.js';

const target = { id: 'build', project: 'app', provider: 'test', account: 'one', settings: { repository: 'example/app', ref: 'main' } };
const operation = { requestId: randomUUID(), signal: AbortSignal.timeout(90000) };
const task = { ...operation, taskId: 'task', resourceId: 'box' };
const reply = (...rows: unknown[]) => vi.fn(async (_path: string | URL | Request, _options?: RequestInit) => Response.json(rows.shift()));

describe('checkout transport', () => {
  const cwd = "/repo/it's $(not a command)";
  const { signal } = operation;

  it('passes the checkout as one argument and checkpoint bytes only on stdin', async () => {
    const exec = vi.fn<MachineTransport['exec']>().mockResolvedValue('0:');
    const patch = Buffer.from('$(do not execute)\n');
    await applyCheckpoint({ exec }, 'machine', cwd, patch, signal);
    expect(exec).toHaveBeenCalledWith('machine', expect.arrayContaining(['git', '-C', cwd, 'apply', '-']), patch, signal);
    expect(exec.mock.calls[0][1].join(' ')).not.toContain(patch.toString().trim());
    await expect(checkoutArtifact({ exec }, 'machine', cwd, 'patch', signal)).resolves.toHaveLength(0);
    expect(exec).toHaveBeenLastCalledWith('machine', expect.arrayContaining([cwd, 'patch']), undefined, signal);
  });

  it('skips empty checkpoints and refuses invalid paths, cancelled work and oversized inputs before dispatch', async () => {
    const exec = vi.fn();
    const patch = Buffer.of(1);
    await applyCheckpoint({ exec }, 'machine', cwd, Buffer.alloc(0), signal);
    await expect(applyCheckpoint({ exec }, 'machine', cwd, Buffer.alloc(2_000_001), signal)).rejects.toThrow('limit');
    await expect(applyCheckpoint({ exec }, 'machine', '/repo/../other', patch, signal)).rejects.toThrow('path');
    await expect(checkoutArtifact({ exec }, 'machine', '', 'patch', signal)).rejects.toThrow('path');
    const cancelled = AbortSignal.abort(new Error('cancelled'));
    await expect(checkoutArtifact({ exec }, 'machine', cwd, 'preview', cancelled)).rejects.toThrow('cancelled');
    await expect(applyCheckpoint({ exec }, 'machine', cwd, patch, cancelled)).rejects.toThrow('cancelled');
    expect(exec).not.toHaveBeenCalled();
  });

  it('rejects truncated, malformed and oversized transport responses', async () => {
    for (const output of ['', '6:YWJj', '1:YQ!!', '0:' + 'A'.repeat(2_700_000), '2000001:' + 'A'.repeat(2_666_668)]) {
      await expect(checkoutArtifact({ exec: async () => output }, 'machine', cwd, 'patch', signal)).rejects.toThrow('artifact');
    }
  });

  it('accepts only exact lowercase commit and hook digests before dispatch', async () => {
    const exec = vi.fn();
    for (const baseline of ['HEAD', 'a'.repeat(39), 'A'.repeat(40), 'a'.repeat(40) + '\n', '--help']) {
      await expect(checkoutArtifact({ exec }, 'machine', cwd, 'patch', signal, baseline)).rejects.toThrow('baseline');
    }
    for (const pin of ['', 'a'.repeat(63), 'A'.repeat(64), 'a'.repeat(65)]) {
      await expect(runCheckoutHook({ exec }, 'machine', cwd, 'setup', pin, signal)).rejects.toThrow('Invalid checkout hook');
    }
    await expect(runCheckoutHook({ exec }, 'machine', cwd, 'teardown', 'a'.repeat(64), AbortSignal.abort())).rejects.toThrow();
    expect(exec).not.toHaveBeenCalled();
  });

  it('redacts remote hook errors but preserves caller cancellation', async () => {
    const controller = new AbortController();
    const exec = vi.fn().mockRejectedValue(new Error('private remote output'));
    const run = () => runCheckoutHook({ exec }, 'machine', cwd, 'teardown', 'a'.repeat(64), controller.signal);
    await expect(run()).rejects.toThrow(/^Checkout teardown hook failed$/);
    const pending = run();
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/^cancelled$/);
  });
});

describe('provider boundaries', () => {
  const pinned = { ...target, settings: { host: randomUUID(), port: '17880', agent: 'codex', targetThread: randomUUID() } };
  const idle = { id: pinned.settings.targetThread, hostId: pinned.settings.host, projectId: 'app', providerId: 'codex',
    originPluginId: 'sdk', status: 'idle', hasPendingInteraction: false, archivedAt: null, hasPendingPeerReview: false,
    isWorktree: true, activity: { activeBackgroundCommandCount: 0, activeWorkflowCount: 0, activeGoalCount: 0,
      activePlanModeCount: 0, activeBackgroundAgentCount: 0 } };
  const pinnedRun = { ...task, taskId: idle.id };

  it('starts an idle pinned Thread and returns only the report after this request marker', async () => {
    const text = `[remote-work:${operation.requestId}] review`;
    const transport = reply({ projects: [{ id: 'app', hostId: idle.hostId }] }, [{ id: idle.hostId, status: 'connected', isPrimary: false }],
      { thread: idle }, { thread: idle }, { thread: { ...idle, status: 'active' } }, { thread: idle },
      { items: [{ role: 'assistant', preview: 'old' }, { role: 'user', preview: text }, { role: 'assistant', preview: 'new' }] });
    const provider = enrolled(pinned, transport);
    await provider.preflight!(operation);
    expect(await provider.submit({ ...operation, prompt: 'review' })).toBe(idle.id);
    expect(transport.mock.calls[4][0]).toBe(`http://127.0.0.1:17880/api/v1/threads/${idle.id}/send`);
    expect(JSON.parse(String(transport.mock.calls[4][1]?.body))).toEqual({ text, mode: 'start', permissionMode: 'accept-edits' });
    expect(await provider.observe(pinnedRun)).toEqual({ state: 'succeeded', summary: 'new' });
    expect(await provider.recover!(operation)).toBeUndefined();
    expect(provider.stop).toBeUndefined();
    expect(provider.previews).toBeUndefined();
    await expect(provider.observe(task)).rejects.toThrow('Wrong Thread');
  });

  it.each([{ status: 'active' }, { hasPendingInteraction: true }, { archivedAt: 1000 }, { hasPendingPeerReview: true },
    { originPluginId: 'other' }, { hostId: randomUUID() }, { projectId: 'other' }, { isWorktree: false }, { activity: {} },
    { activity: { ...idle.activity, activeBackgroundAgentCount: 1 } }])('refuses occupied or mismatched pinned thread: %j', async props => {
    const transport = reply({ thread: { ...idle, ...props } });
    await expect(enrolled(pinned, transport).submit({ ...operation, prompt: 'review' })).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('refuses ambiguous pinned starts, overlapping configurations and stale reports', async () => {
    expect(() => enrolled({ ...pinned, settings: { ...pinned.settings, parallelism: '2' } })).toThrow();
    expect(() => enrolled(pinned, fetch, '/repo')).toThrow();
    const provider = enrolled(pinned, reply({ thread: idle }, { thread: idle }, { thread: idle },
      { items: [{ role: 'user', preview: 'unrelated' }, { role: 'assistant', preview: 'old' }] }, { thread: idle },
      { items: [{ role: 'assistant', preview: 'old' }, { role: 'user', preview: `[remote-work:${operation.requestId}] review` }] }));
    await expect(provider.submit({ ...operation, prompt: 'review' })).rejects.toThrow('Unconfirmed');
    expect((await provider.observe(pinnedRun)).state).toBe('failed');
    expect((await provider.observe(pinnedRun)).state).toBe('failed');
  });

  it('submits a repository-scoped hosted task without a PR and never follows provider links', async () => {
    const transport = reply({ tasks: [] }, { id: 'task' }, { id: 'task', state: 'completed', html_url: 'javascript:evil', sessions: [{ head_ref: 'review' }] }, { id: 'wrong', state: 'failed' });
    const provider = hosted(target, 'private', transport);
    await provider.preflight!(operation);
    expect(await provider.submit({ ...operation, prompt: 'review' })).toBe('task');
    expect(transport.mock.calls[1][1]).toMatchObject({ redirect: 'error', method: 'POST' });
    expect(JSON.parse(String(transport.mock.calls[1][1]?.body))).toEqual({ prompt: 'review', base_ref: 'main', create_pull_request: false });
    expect(provider.stop).toBeUndefined();
    expect(await provider.observe(task)).toEqual({ state: 'succeeded', branch: 'review', link: 'https://github.com/example/app/copilot/tasks/task' });
    await expect(provider.observe(task)).rejects.toThrow();
    expect(() => hosted({ ...target, settings: { repository: 'a/../b', ref: 'main' } }, 'token')).toThrow();
    await expect(hosted(target, '').preflight!(operation)).rejects.toThrow();
  });

  it('uses only a connected non-primary Project binding, a stable thread id and an isolated worktree', async () => {
    const host = randomUUID();
    const binding = { ...target, settings: { host, port: '17880', agent: 'agent' } };
    const projects = { projects: [{ id: 'app', hostId: host }] };
    const machine = { id: host, status: 'connected', isPrimary: false };
    const thread = { id: operation.requestId, projectId: 'app', hostId: host, providerId: binding.settings.agent, status: 'active', hasPendingInteraction: false, isWorktree: true, originPluginId: 'sdk' };
    const transport = reply(projects, [machine], { thread }, { thread }, { thread }, { thread: { ...thread, hasPendingInteraction: true } },
      { thread: { ...thread, status: 'idle' } }, { items: [{ role: 'assistant', preview: 'passed' }] }, { thread }, {}, projects, [{ ...machine, isPrimary: true }]);
    const provider = enrolled(binding, transport);
    const running = { ...task, taskId: operation.requestId };
    const previews = enrolled(binding, reply({ thread }, { items: [{ role: 'system', preview: 'hidden' }, { role: 'assistant', preview: 'progress' }] }));
    expect(await previews.previews!(running)).toEqual(['progress']);
    await provider.preflight!(operation);
    expect(await provider.submit({ ...operation, prompt: 'check' })).toBe(operation.requestId);
    expect(JSON.parse(String(transport.mock.calls[2][1]?.body))).toMatchObject({ hostId: host, environment: { kind: 'worktree' }, permissionMode: 'accept-edits' });
    expect(await provider.recover!(operation)).toBe(operation.requestId);
    expect(await provider.observe(running)).toEqual({ state: 'running' });
    expect(await provider.observe(running)).toEqual({ state: 'waiting' });
    expect(await provider.observe(running)).toMatchObject({ summary: 'passed' });
    await provider.stop!(running);
    await expect(provider.preflight!(operation)).rejects.toThrow();
    await expect(enrolled(binding, reply({ thread: { ...thread, hostId: randomUUID() } })).observe(running)).rejects.toThrow();
    await expect(enrolled(binding, reply({ thread: { ...thread, isWorktree: false } })).recover!(operation)).rejects.toThrow();
    await expect(enrolled(binding, reply({ thread: { ...thread, originPluginId: null } })).stop!(running)).rejects.toThrow();
    for (const extra of [{ remote: { host: 'ssh' } }, { quickAgent: true }, { hostId: randomUUID() }]) {
      const probe = reply({ projects: [{ ...projects.projects[0], ...extra }] }, [machine]);
      await expect(enrolled(binding, probe).preflight!(operation)).rejects.toThrow('unavailable');
    }
  });

  it('only drafts typed proposals; no endpoint, command or shell args from model output', async () => {
    const valid = [{ target: 'app', prompt: 'draft' }];
    const block = { type: 'tool_use', name: 'propose', input: { jobs: valid } };
    const transport = reply({ content: [block] }, { content: [{ ...block, input: { jobs: [{ ...valid[0], command: 'no' }] } }] });
    const agent = planner('private', 'model', transport);
    expect(await agent.propose('plan', ['app'], operation.signal)).toEqual(valid);
    await expect(agent.propose('plan', ['app'], operation.signal)).rejects.toThrow();
  });
});
