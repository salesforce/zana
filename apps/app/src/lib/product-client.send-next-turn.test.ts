// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => ({ fetchWithAppSurface: vi.fn() }));
import { product } from './product-client';

const reply = (body: unknown) => Response.json(body);
const queue = (id: string, paused: boolean, status = 'pending') => reply({ paused, items: [{ id, text: 'Review parser.ts', status, updatedAt: 7, from: 'Planner', to: 'Reviewer' }] });

beforeEach(() => { vi.stubGlobal('fetch', http.fetchWithAppSurface); });
afterEach(() => { vi.unstubAllGlobals(); http.fetchWithAppSurface.mockReset(); });

it('asks to resume a stopped thread after confirmation and sends resume with the signed request', async () => {
  const confirm = vi.fn(() => true); vi.stubGlobal('confirm', confirm);
  window.confirm = confirm;
  http.fetchWithAppSurface.mockResolvedValueOnce(queue('peer_1', true)).mockResolvedValueOnce(reply({ ok: true }));
  await product.threads.sendNextTurn('t/1', 'peer_1');
  expect(confirm.mock.calls[0]![0]).toContain('Resumes the stopped thread.');
  const [url, init] = http.fetchWithAppSurface.mock.calls[1]!;
  expect(url).toBe('/api/v1/threads/t%2F1/peer-messages/peer_1/send');
  expect(JSON.parse(init.body)).toEqual({ confirmed: true, expectedUpdatedAt: 7, resume: true });
});

it('does not ask to resume when the queue is not paused or for an ordinary queued message', async () => {
  const confirm = vi.fn(() => true); window.confirm = confirm;
  http.fetchWithAppSurface.mockResolvedValueOnce(queue('peer_1', false)).mockResolvedValueOnce(reply({ ok: true }));
  await product.threads.sendNextTurn('t1', 'peer_1');
  expect(confirm.mock.calls[0]![0]).not.toContain('Resume');
  expect(confirm.mock.calls[0]![0]).toContain('Deliver message from Planner to Reviewer?');
  expect(JSON.parse(http.fetchWithAppSurface.mock.calls[1]![1].body)).toEqual({ confirmed: true, expectedUpdatedAt: 7 });
  http.fetchWithAppSurface.mockResolvedValueOnce(queue('q1', true, 'queued')).mockResolvedValueOnce(reply({ ok: true }));
  await product.threads.sendNextTurn('t1', 'q1');
  expect(confirm.mock.calls[1]![0]).toContain('Send this queued message now?');
  expect(JSON.parse(http.fetchWithAppSurface.mock.calls[3]![1].body)).not.toHaveProperty('resume');
});

it('caps a long peer message in the phone prompt at 4000 characters and shows the remaining count', async () => {
  const confirm = vi.fn(() => true); window.confirm = confirm;
  http.fetchWithAppSurface.mockResolvedValueOnce(reply({ paused: false, items: [{ id: 'peer_1', text: 'y'.repeat(4500), status: 'pending', updatedAt: 7, from: 'Planner', to: 'Reviewer' }] })).mockResolvedValueOnce(reply({ ok: true }));
  await product.threads.sendNextTurn('t1', 'peer_1');
  const prompt = confirm.mock.calls[0]![0] as string;
  expect(prompt).toContain('y'.repeat(4000));
  expect(prompt).not.toContain('y'.repeat(4001));
  expect(prompt).toContain('+500 more characters');
});

it('sends nothing when the user cancels or the item is gone', async () => {
  window.confirm = vi.fn(() => false);
  http.fetchWithAppSurface.mockResolvedValueOnce(queue('peer_1', true));
  await expect(product.threads.sendNextTurn('t1', 'peer_1')).rejects.toThrow('cancelled');
  http.fetchWithAppSurface.mockResolvedValueOnce(queue('peer_2', true));
  await expect(product.threads.sendNextTurn('t1', 'peer_1')).rejects.toThrow('unavailable');
  expect(http.fetchWithAppSurface).toHaveBeenCalledTimes(2);
});

it('generates a fresh replay key for each deliberate send', async () => {
  http.fetchWithAppSurface.mockImplementation(async () => reply({ ok: true }));
  for (let i = 0; i < 2; i++) await product.threads.send('t1', [{ type: 'text', text: 'again' }], 'auto');
  const keys = http.fetchWithAppSurface.mock.calls.map(([, init]) => JSON.parse(init.body).idempotencyKey);
  expect(keys).toEqual([expect.any(String), expect.any(String)]);
  expect(keys[0]).not.toBe(keys[1]);
});
