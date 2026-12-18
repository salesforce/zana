// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callPluginRpc, requestApproval } from '@zana-ai/zcc-plugin-sdk/app';
import { Panel } from './app.tsx';
import type { Snapshot } from './server.js';
import type { Command } from '../../services/remote-compute/device.js';

vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn(), requestApproval: vi.fn(), definePluginApp: vi.fn() }));
const rpc = vi.mocked(callPluginRpc);
const approve = vi.mocked(requestApproval);
const button = (name: string) => screen.getByRole('button', { name });
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const choose = async (label: string) => {
  fireEvent.click(button('When to run'));
  fireEvent.click(await screen.findByRole('option', { name: label }));
};
const example = (): Snapshot => ({
  device: 'device', access: 'operate', projectName: 'Storefront', frozen: false, expires: Date.now() + 3600000,
  target: { project: 'app', id: 'build', description: 'Sandbox', revision: 'a'.repeat(64), stop: true }, runs: [], schedules: []
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function mount(data = example(), submit: (request: Command) => unknown = () => ({ id: 'receipt' })) {
  rpc.mockImplementation(async (_, method, args) => {
    if (method === 'desktop.status') return { ...data };
    if (method === 'desktop.review') return { title: 'Review' };
    return submit((args as { request: Command }).request);
  });
  approve.mockResolvedValue({ approved: true, token: 'approved', expiresAt: Date.now() + 10000 });
  render(<Panel pluginId="remote-work" />);
  await screen.findByText('Sandbox');
}

it('prepares a recurring task, respects denial and submits only after approval', async () => {
  const send = vi.fn(() => ({ id: 'receipt' }));
  await mount(example(), send);
  fill('Instructions', 'Test storefront');
  await choose('Repeat');
  fill('Five-field cron', '0 1 * * *');
  fill('Timezone', 'Europe/Zurich');
  approve.mockResolvedValueOnce({ approved: false, reason: 'denied' });
  fireEvent.click(button('Review schedule'));
  await screen.findByText(/Not approved/);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('Review schedule'));
  await screen.findByText(/Request acknowledged/);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ target: 'build', prompt: 'Test storefront', timing: { cron: '0 1 * * *', timezone: 'Europe/Zurich' } }) }));
  await choose('Once (UTC)');
  fill('Start (UTC)', '2030-10-12T10:00');
  fill('Instructions', 'One shot');
  fireEvent.click(button('Review schedule'));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ input: expect.objectContaining({ timing: { at: '2030-10-12T10:00:00.000Z' } }) }));
});

it('keeps the original receipt after a lost response and locks the UI when disconnected', async () => {
  const sent: Command[] = [];
  await mount(example(), request => {
    sent.push(request);
    if (sent.length === 1) throw new Error('lost');
    return { id: 'receipt' };
  });
  fill('Instructions', 'One attempt');
  fireEvent.click(button('Review run'));
  fireEvent.click(await screen.findByRole('button', { name: 'Review same request' }));
  await screen.findByText(/Request acknowledged/);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  rpc.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(button('Refresh'));
  await screen.findByText(/Unable to connect/);
  expect(screen.queryByLabelText('Instructions')).toBeNull();
});

it('clears the original submission when status confirms a lost acknowledgement', async () => {
  const data = example();
  await mount(data, request => {
    if (request.action !== 'submit') throw new Error('Expected submission');
    data.runs.push({ id: request.input.requestId, phase: 'queued', due: Date.now() });
    throw new Error('lost');
  });
  fill('Instructions', 'Run only once');
  fireEvent.click(button('Review run'));
  await screen.findByText(/Receipt confirmed/);
  expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByText('Review same request')).toBeNull();
  expect(approve).toHaveBeenCalledTimes(1);
});

it('shows schedule controls and supported stop requests only for an operator', async () => {
  const data = example();
  const next = Date.now() + 5000;
  data.schedules.push({ requestId: 'job', paused: false, next, timing: { at: new Date(next).toISOString() } });
  data.runs.push({ id: 'task', phase: 'running', machine: 'ready', due: Date.now(), note: 'Active', schedule: 'job' });
  const send = vi.fn((request: Command) => {
    data.schedules[0].paused = request.action === 'pause';
    return { id: 'receipt' };
  });
  await mount(data, send);
  fireEvent.click(button('Pause'));
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
  await screen.findByRole('button', { name: 'Pause' });
  fireEvent.click(button('Stop'));
  await waitFor(() => expect(send).toHaveBeenCalledWith({ action: 'stop', phase: 'running', id: 'task' }));
  data.access = 'monitor';
  fireEvent.click(button('Refresh'));
  await screen.findByText(/Monitor only/);
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
});
