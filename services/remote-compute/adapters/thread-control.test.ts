import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { MachineTransport } from '../../../packages/plugin-sdk/src/remote-compute.js';
import type { MachineCheckpoint, MachineStore } from '../machine-store.js';
import { enrolled } from './enrolled.js';
import { managed, managedSettings } from './managed.js';
import { controlThread, threadControl, visiblePending } from './thread-control.js';

const target = { id: 'task', provider: 'managed', project: randomUUID(), account: 'private', settings: {
  agent: 'test', port: '15555', repository: 'example/project', ref: 'main', image: 'base', minutes: '30',
  relayHost: 'connect.example.org', reuse: 'checkout'
} };
const taskId = randomUUID();
const interactionId = `pint_${randomUUID()}`;
const pending = { kind: 'pending' } as const;
const input = { requestId: taskId, taskId, signal: AbortSignal.timeout(30000), command: pending };
const project = { host: randomUUID(), project: randomUUID(), cwd: '/dedicated' };
const state = { turnId: 'bturn_1', interactions: [] };

it('limits each pending view and validates answers before a provider receives them', async () => {
  const id = `pint_${randomUUID()}`;
  const prompts = [
    { id: 'lang', prompt: 'Choose language', multiSelect: false, allowFreeText: false, options: [{ label: 'French', value: 'fr' }] },
    { id: 'style', prompt: 'Style', multiSelect: false, allowFreeText: true }
  ];
  const data = { ...state, interactions: [
    { id, payload: { kind: 'user_question', questions: prompts } },
    { id: interactionId, payload: { kind: 'approval', subject: { kind: 'plan' }, availableDecisions: ['deny'] } }
  ] };
  const send = vi.fn(async (body: unknown) => (body as { kind: string }).kind === 'pending' ? data : { ok: true, interactionId: id });
  const view = await controlThread(input, send);
  expect(visiblePending(view, ['steer'])).toEqual(state);
  expect(visiblePending(view, ['approve']).interactions).toEqual([
    { interactionId, kind: 'approval', subject: 'plan', decisions: ['deny'] }
  ]);
  expect(visiblePending(view, ['answer']).interactions).toMatchObject([{ interactionId: id, kind: 'user_question' }]);
  expect(() => visiblePending({ ...state, interactions: [{ kind: 'unknown' }] }, ['approve'])).toThrow();
  const answer = (answers: Record<string, string[]>) => controlThread({
    ...input, command: { kind: 'answer', interactionId: id, answers }
  }, send);
  const invalid: Record<string, string[]>[] = [{ lang: ['fr'] }, { lang: ['de'], style: ['brief'] }, { lang: ['fr'], style: ['a', 'b'] }];
  for (const answers of invalid) {
    await expect(answer(answers)).rejects.toThrow();
  }
  expect(send.mock.calls.every(([body]) => (body as { kind: string }).kind === 'pending')).toBe(true);
  await answer({ lang: ['fr'], style: ['brief'] });
  expect(send).toHaveBeenLastCalledWith({
    kind: 'resolve', turnId: state.turnId, interactionId: id,
    resolution: { kind: 'user_answer', answers: { lang: { selected: ['fr'] }, style: { selected: [], freeText: 'brief' } } }
  });
});

it('returns checkout-only peer identities and binds live mutations to an unexpired owned allocation', async () => {
  const allocationId = randomUUID();
  const operation = { ...input, resourceId: allocationId, allocationId };
  const row: MachineCheckpoint = { owner: 'a'.repeat(64), id: allocationId, generation: 1, phase: 'ready', resource: 'machine',
    expires: Date.now() + 30000, project };
  const product = vi.fn<typeof fetch>(async () => Response.json(state));
  const get = vi.fn(() => row);
  const services = { transport: {} as MachineTransport, accepts: () => true, accountIdentity: 'cloud', product,
    capacity: { cpu: 1, memoryMiB: 1024 }, store: () => ({ get }) as unknown as MachineStore };
  const config = managedSettings.parse(target.settings);
  const provider = managed(target, config, services);
  expect(managed(target, { ...config, reuse: 'schedule' }, services).peerBinding(operation)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  expect(provider.peerBinding(operation)).toEqual({ port: 15555, hostId: project.host, projectId: project.project, agent: 'test' });
  expect(get).toHaveBeenCalledWith(allocationId, expect.stringMatching(/^[a-f0-9]{64}$/));
  expect(await provider.control(operation)).toEqual(state);
  const [url, init] = product.mock.calls[0];
  expect(url).toBe(`http://127.0.0.1:15555/api/v1/threads/${taskId}/live-control`);
  expect(JSON.parse(String(init?.body))).toEqual({ binding: { projectId: project.project, hostId: project.host,
    providerId: 'test', checkout: project.cwd }, command: pending });
  expect(init).toMatchObject({ signal: input.signal, redirect: 'error', method: 'POST' });
  await expect(provider.control({ ...operation, taskId: randomUUID() })).rejects.toThrow();
  await expect(provider.control({ ...operation, resourceId: randomUUID() })).rejects.toThrow();
  row.phase = 'quiescing';
  expect(provider.peerBinding(operation)).toBeUndefined();
  await expect(provider.control(operation)).rejects.toThrow();
  row.phase = 'ready';
  product.mockImplementationOnce(async () => {
    row.expires = Date.now();
    return Response.json({ ...state, interactions: [{ id: interactionId, payload: {
      kind: 'approval', subject: { kind: 'command', command: 'git status', cwd: project.cwd }, availableDecisions: ['allow_once']
    } }] });
  });
  await expect(provider.control({ ...operation, command: { kind: 'approve', interactionId, decision: 'allow-once' } })).rejects.toThrow('lease');
  expect(provider.peerBinding(operation)).toBeUndefined();
  await expect(provider.control(operation)).rejects.toThrow();
  expect(product).toHaveBeenCalledTimes(2);
});

it('rejects unbounded answers, non-native ids, extra fields and session grants', () => {
  const approve = { kind: 'approve', interactionId, decision: 'allow-once' };
  const steer = { kind: 'steer', turnId: 'bturn_1', text: 'ok', requestId: randomUUID() };
  for (const command of [approve, steer, pending, { kind: 'answer', interactionId, answers: { id: ['yes'] } }]) {
    expect(threadControl.parse(command)).toEqual(command);
  }
  for (const command of [{ ...pending, threadId: taskId }, { ...approve, decision: 'allow_for_session' },
    { ...approve, interactionId: '../bad' }, { ...approve, grantedPermissions: {} }, { ...steer, text: ' '.repeat(12) },
    { ...steer, text: 'x'.repeat(8193) }, { ...steer, requestId: '' }, { ...steer, turnId: '' },
    ...[{}, { constructor: ['a'] }, { test: [] }, { test: ['x'.repeat(1025)] }, { test: Array(5).fill('a') }]
      .map(answers => ({ kind: 'answer', interactionId, answers }))]) {
    expect(threadControl.safeParse(command).success).toBe(false);
  }
});

it('does not retry or send to /send on stale, legacy, aborted or malformed responses', async () => {
  const product = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ok: true, turnId: 'wrong' }));
  const provider = enrolled({ ...target, settings: { host: project.host, agent: 'test', port: '15555' } }, product);
  await expect(provider.control({ ...input, taskId: randomUUID() })).rejects.toThrow();
  await expect(provider.control({ ...input, signal: AbortSignal.abort() })).rejects.toThrow();
  const command = { kind: 'steer', turnId: state.turnId, text: 'ok', requestId: randomUUID() } as const;
  await expect(provider.control({ ...input, command })).rejects.toThrow('404');
  await expect(provider.control({ ...input, command })).rejects.toThrow();
  expect(product).toHaveBeenCalledTimes(2);
  expect(product.mock.calls.every(([url]) => String(url).endsWith('/live-control'))).toBe(true);
});
