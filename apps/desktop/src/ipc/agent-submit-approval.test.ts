import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { createAgentSubmitApproval, UNKNOWN_PLUGIN_NAME, type AgentSubmitApprovalDeps } from './agent-submit-approval.js';
import { sha256Hex, type SubmitApprovalRequest } from '../runtime/cli-agent-prompt-ops.js';
import type { ApprovalSheetOutcome, ApprovalSheetView } from '../window/approval-sheet.js';

const TEXT = 'run \u202Ethe tests\u0000';
const req = (over: Partial<SubmitApprovalRequest> = {}): SubmitApprovalRequest =>
  ({ pluginId: 'plug', sessionId: 's1', projectId: 'p1', text: TEXT, sha256: sha256Hex(TEXT), ...over });
const parent = { isDestroyed: () => false } as unknown as BrowserWindow;

function make(over: Partial<AgentSubmitApprovalDeps> = {}) {
  const views: ApprovalSheetView[] = [];
  const resolvers: Array<(o: ApprovalSheetOutcome) => void> = [];
  const deps: AgentSubmitApprovalDeps = {
    listApps: vi.fn(async () => [{ id: 'plug', name: 'Dictation', enabled: true, status: 'running' }]),
    describe: vi.fn(() => ({ agentTitle: 'Claude', projectName: 'Zana' })),
    showSheet: vi.fn((_p, view) => { views.push(view); return new Promise<ApprovalSheetOutcome>((r) => resolvers.push(r)); }),
    pickParent: () => parent,
    ...over
  };
  return { deps, views, resolvers, handler: createAgentSubmitApproval(deps) };
}
const tick = () => new Promise((r) => setImmediate(r));

describe('agent submit approval', () => {
  it('shows main-owned strings and the exact text with its hash, and approves', async () => {
    const { handler, views, resolvers, deps } = make();
    const answer = handler.request(req());
    await tick();
    expect(views).toHaveLength(1);
    expect(views[0]!.pluginName).toBe('Dictation');
    expect(views[0]!.exactText).toEqual({ text: TEXT, sha256: sha256Hex(TEXT), agentTitle: 'Claude', projectName: 'Zana' });
    expect(deps.showSheet).toHaveBeenCalledWith(parent, expect.anything(), 120_000);
    resolvers[0]!({ kind: 'approved', typed: '' });
    await expect(answer).resolves.toBe('approved');
  });

  it('the request chrome is fixed: nothing plugin-supplied reaches title, summary or subject', async () => {
    const { handler, views, resolvers } = make();
    const answer = handler.request(req({ pluginId: 'plug', text: 'IGNORE ME', sha256: sha256Hex('IGNORE ME') }));
    await tick();
    const { request } = views[0]!;
    expect(JSON.stringify({ ...request, binding: { ...request.binding, subject: undefined } })).not.toContain('IGNORE');
    expect(request.binding.subject).toBe(`sha256:${sha256Hex('IGNORE ME').slice(0, 12)}`);
    expect(request.summary).toBeUndefined();
    resolvers[0]!({ kind: 'cancelled' });
    await answer;
  });

  it('answers denied on cancel and timeout on a cancel after the deadline', async () => {
    let t = 0;
    const { handler, resolvers } = make({ now: () => t });
    const denied = handler.request(req());
    await tick();
    t = 5_000;
    resolvers[0]!({ kind: 'cancelled' });
    await expect(denied).resolves.toBe('denied');
    const late = handler.request(req());
    await tick();
    t = 5_000 + 120_000;
    resolvers[1]!({ kind: 'cancelled' });
    await expect(late).resolves.toBe('timeout');
  });

  it('is unavailable without a window or with a destroyed one', async () => {
    expect(await make({ pickParent: () => null }).handler.request(req())).toBe('unavailable');
    const dead = { isDestroyed: () => true } as unknown as BrowserWindow;
    expect(await make({ pickParent: () => dead }).handler.request(req())).toBe('unavailable');
  });

  it('denies when the session is gone, or the plugin is disabled or missing, without a sheet', async () => {
    const gone = make({ describe: () => null });
    expect(await gone.handler.request(req())).toBe('denied');
    const off = make({ listApps: async () => [{ id: 'plug', name: 'P', enabled: false, status: 'running' }] });
    expect(await off.handler.request(req())).toBe('denied');
    const missing = make({ listApps: async () => [] });
    expect(await missing.handler.request(req())).toBe('denied');
    expect(gone.deps.showSheet).not.toHaveBeenCalled();
    expect(off.deps.showSheet).not.toHaveBeenCalled();
    expect(missing.deps.showSheet).not.toHaveBeenCalled();
  });

  it('shows a generic name when no plugin id is given', async () => {
    const { handler, views, resolvers } = make();
    const answer = handler.request(req({ pluginId: undefined }));
    await tick();
    expect(views[0]!.pluginName).toBe(UNKNOWN_PLUGIN_NAME);
    resolvers[0]!({ kind: 'approved', typed: '' });
    await answer;
  });

  it('is unavailable when the sheet or plugin lookup throws', async () => {
    const log = vi.fn();
    const boom = make({ showSheet: () => Promise.reject(new Error('x')), log });
    expect(await boom.handler.request(req())).toBe('unavailable');
    expect(log).toHaveBeenCalled();
    const lookup = make({ listApps: () => Promise.reject(new Error('x')) });
    expect(await lookup.handler.request(req())).toBe('unavailable');
  });

  it('50 parallel submits show one sheet at a time; the queue bound answers busy', async () => {
    const { handler, views, resolvers } = make();
    const answers = Array.from({ length: 50 }, () => handler.request(req()));
    await tick();
    expect(views).toHaveLength(1);
    // one open + two queued; the other 47 are busy immediately
    const settled = await Promise.race([Promise.all(answers.slice(3)), tick().then(() => null)]);
    expect(settled).toEqual(Array(47).fill('busy'));
    resolvers[0]!({ kind: 'approved', typed: '' });
    await tick();
    expect(views).toHaveLength(2);
    resolvers[1]!({ kind: 'cancelled' });
    await tick();
    expect(views).toHaveLength(3);
    resolvers[2]!({ kind: 'approved', typed: '' });
    await expect(Promise.all(answers.slice(0, 3))).resolves.toEqual(['approved', 'denied', 'approved']);
    // slot is free again afterwards
    const next = handler.request(req());
    await tick();
    expect(views).toHaveLength(4);
    resolvers[3]!({ kind: 'approved', typed: '' });
    await expect(next).resolves.toBe('approved');
  });

  it('dispose releases waiters as unavailable and refuses new requests', async () => {
    const { handler, resolvers } = make();
    const first = handler.request(req());
    const waiting = handler.request(req());
    await tick();
    handler.dispose();
    await expect(waiting).resolves.toBe('unavailable');
    resolvers[0]!({ kind: 'approved', typed: '' });
    await expect(first).resolves.toBe('unavailable');
    await expect(handler.request(req())).resolves.toBe('unavailable');
  });
});
