import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlCredentialForSession } from '@zana-ai/zcc-host-daemon/control-credential';
import { startMcpServer } from '@zana-ai/zcc-server/services/mcp/mcp-server';
import { buildCodexHookSpecs } from '../../../host-daemon/src/harness/codex/hook-trust-specs.js';
import { buildClaudeHookSettings } from '../../../host-daemon/src/harness/claude/hooks.js';
import { CliCommandReviews, cliReviewTarget } from '../squad-command-review.js';

const event = { hook_event_name: 'PermissionRequest', cwd: '/repo', tool_name: 'Bash',
  tool_input: { command: 'npm test | tail -60', description: 'Run tests' } };
const body = JSON.stringify(event);
function setup() {
  const worker = { id: 'w', projectId: 'p', status: 'running', cwd: '/repo',
    cohort: { role: 'worker', slotId: 's', executionId: 'e', cohortId: 'c' } };
  const lead = { ...worker, id: 'l', cohort: { ...worker.cohort, role: 'orchestrator', slotId: 'lead' } };
  const execution = { id: 'e', projectId: 'p', state: 'RUNNING', callerPrincipalId: 'a', teamLaunchRequestId: 'r',
    workUnits: [{ id: 'u', title: 'Tests', claimId: 'claim', claimGeneration: 1, state: 'CLAIMED', assignedSlotId: 's', claimedBy: { sessionId: 'w' } }] };
  const launch = { state: 'active', callerPrincipalId: 'a', launchRequestId: 'r', launchResult: { cohortId: 'c', orchestratorSessionId: 'l' },
    workers: [worker, lead].map(session => ({ sessionId: session.id, slotId: session.cohort.slotId, projectId: 'p', cohortId: 'c', process: 'running', capacityReleased: false })) };
  const resolve = async () => cliReviewTarget(execution as never, launch as never, worker as never, lead as never);
  const offered = Promise.withResolvers<string>();
  const send = vi.fn(async (_id: string, message: string) => {
    offered.resolve(JSON.parse(message.split('\n').at(-1)!).reviewId);
    return true;
  });
  const idle = vi.fn(() => true);
  const reviews = new CliCommandReviews({ resolve, send, idle });
  const abort = new AbortController();
  const request = (input = body) => reviews.request('p', 'w', input, abort.signal);
  return { request, reviews, abort, send, idle, offered: offered.promise, execution, launch, worker, lead };
}

describe('CLI worker command review', () => {
  it('routes a review to a replacement only after exit and a bound recovery grant', () => {
    const { execution, launch, worker, lead } = setup();
    const monitor = { ...lead, id: 'monitor', cohort: { ...lead.cohort, teamId: 'team', slotId: 'orchestrator:recovery', cohortId: 'e' } };
    const run = { ...execution, teamId: 'team', effectiveOwnerPrincipalIds: ['monitor'] };
    const resolve = () => cliReviewTarget(run as never, launch as never, worker as never, monitor as never);
    expect(resolve()).toBeUndefined();
    launch.workers[1]!.process = 'exited';
    expect(resolve()?.coordinatorId).toBe('monitor');
    monitor.cohort.teamId = 'other';
    expect(resolve()).toBeUndefined();
    monitor.cohort.teamId = 'team';
    run.effectiveOwnerPrincipalIds = [];
    expect(resolve()).toBeUndefined();
  });

  it('accepts only the current coordinator and consumes the decision once', async () => {
    const h = setup();
    const result = h.request();
    const key = await h.offered;
    expect(h.send).toHaveBeenCalledWith('l', expect.stringContaining(event.tool_input.command));
    expect(await h.reviews.decide('e', 'w', 's', key, 'allow_once')).toBe(false);
    expect(await h.reviews.decide('e', 'l', 's', key, 'deny')).toBe(true);
    expect(await result).toBe('deny');
    expect(await h.reviews.decide('e', 'l', 's', key, 'allow_once')).toBe(false);
  });

  it.each(['claim', 'seat', 'cohort', 'worker exit', 'lead exit', 'disconnect', 'stop', 'handoff'])('drops stale requests on %s', async reason => {
    const h = setup();
    const result = h.request();
    const key = await h.offered;
    if (reason === 'claim') h.execution.workUnits[0].claimGeneration++;
    if (reason === 'seat') h.launch.workers[0].capacityReleased = true;
    if (reason === 'cohort') h.lead.cohort.cohortId = 'other';
    if (reason === 'worker exit') h.reviews.exited('w');
    if (reason === 'lead exit') h.reviews.exited('l');
    if (reason === 'disconnect') h.abort.abort();
    if (reason === 'stop') h.launch.state = 'stopping';
    if (reason === 'handoff') h.execution.workUnits[0].claimedBy.sessionId = 'other';
    expect(await h.reviews.decide('e', 'l', 's', key, 'allow_once')).toBe(false);
    expect(await result).toBeUndefined();
  });

  it('never takes over non-command permissions, other directories, or broader access', async () => {
    const h = setup();
    for (const input of ['{', ...[{ tool_name: 'Edit' }, { cwd: '/' }, { permission_mode: 'plan' }, { tool_input: { command: 'a'.repeat(8193) } },
      { hook_event_name: 'PreToolUse' }, { tool_input: { command: 'ls', dangerouslyDisableSandbox: true } },
      { additional_permissions: { network: true } }].map(change => JSON.stringify({ ...event, ...change }))]) {
      expect(await h.request(input)).toBeUndefined();
    }
    expect(h.send).not.toHaveBeenCalled();
  });

  it('waits for idle and does not type into a busy coordinator after cancellation', async () => {
    const h = setup();
    h.idle.mockReturnValue(false);
    const result = h.request();
    await vi.waitFor(() => expect(h.idle).toHaveBeenCalled());
    h.abort.abort();
    expect(await result).toBeUndefined();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('defers to the CLI on failed delivery', async () => {
    const h = setup();
    h.send.mockRejectedValueOnce(new Error('offline'));
    expect(await h.request()).toBeUndefined();
  });
});

let server: Awaited<ReturnType<typeof startMcpServer>> | undefined;
afterEach(async () => { await server?.close(); server = undefined; });
function invoke(command: string, token = controlCredentialForSession('w')) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, ZCC_SESSION_TOKEN: token } });
    let out = '';
    child.stdout.on('data', data => { out += data; });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve(out) : reject(new Error('hook exit ' + code)));
    child.stdin.end(body);
  });
}
it.skipIf(process.platform === 'win32')('both native hooks round-trip one authenticated decision and preserve the Codex fallback notification', async () => {
  const notify = vi.fn();
  const review = vi.fn().mockResolvedValueOnce('allow_once').mockResolvedValueOnce('deny').mockResolvedValue(undefined);
  server = await startMcpServer({ onSquadCommandReview: review, onNotifyHook: notify } as never);
  const squadReview = server.url + '/hook/squad-review/p/w';
  const claude = JSON.parse(buildClaudeHookSettings({ stop: false, notify: false, squadReview })).hooks.PermissionRequest[0].hooks[0].command;
  const specs = buildCodexHookSpecs({ squadReview, notify: server.url + '/hook/notify/p/w' }).filter(s => s.event === 'PermissionRequest');
  expect(specs).toHaveLength(1);
  const codex = specs[0].groups[0].commands[0];
  expect(await invoke(claude, controlCredentialForSession('other'))).toBe('');
  expect(review).not.toHaveBeenCalled();
  expect(JSON.parse(await invoke(claude)).hookSpecificOutput.decision).toEqual({ behavior: 'allow' });
  expect(JSON.parse(await invoke(codex)).hookSpecificOutput.decision.behavior).toBe('deny');
  expect(review).toHaveBeenCalledWith('p', 'w', body, expect.any(AbortSignal));
  expect(notify).not.toHaveBeenCalled();
  expect(await invoke(codex)).toBe('');
  expect(notify).toHaveBeenCalledWith('p', 'w', 'blocked', body);
  expect(await invoke(claude)).toBe('');
  expect(buildCodexHookSpecs({ squadReview })[0].event).toBe('PermissionRequest');
});
