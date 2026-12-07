import { describe, expect, it } from 'vitest';
import type { ThreadPermissionPolicyView } from '@zana-ai/zcc-server-contract';
import {
  describePermissionPolicy, interpretSettingsResult, mergePermissionPolicy, parsePermissionPolicy, permissionLabel,
  type PolicyNotice
} from './thread-permission-policy.js';

export const view = (over: Partial<ThreadPermissionPolicyView> = {}): ThreadPermissionPolicyView => ({
  requested: 'accept-edits', applied: 'accept-edits', revision: 1, status: 'applied', reason: null, unconfirmed: false, updatedAt: 1, ...over
});
const full = { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null, permissionEscalation: null, additionalWorkspaceWriteRoots: [], gitWritableRoots: [] };
const resp = (result: unknown, extra: object = {}, pv: ThreadPermissionPolicyView | null = view()) =>
  ({ ok: true, result, permissionPolicy: pv, ...extra }) as never;
const notice = (n: Partial<PolicyNotice> & { response?: unknown }): PolicyNotice => ({ mode: 'full', revision: 1, ...n }) as PolicyNotice;
const d = (input: Partial<Parameters<typeof describePermissionPolicy>[0]>) =>
  describePermissionPolicy({ view: view(), pending: null, notice: null, fallbackMode: null, ...input });

describe('mergePermissionPolicy', () => {
  it('ignores an older revision, keeps identity when unchanged, adopts newer', () => {
    const held = view({ revision: 5 });
    expect(mergePermissionPolicy(held, view({ revision: 4, status: 'failed' }))).toBe(held);
    expect(mergePermissionPolicy(held, { ...held })).toBe(held);
    const newer = view({ revision: 6 });
    expect(mergePermissionPolicy(held, newer)).toBe(newer);
    expect(mergePermissionPolicy(held, view({ revision: 5, status: 'failed' })).status).toBe('failed');
    expect(mergePermissionPolicy(null, newer)).toBe(newer);
    expect(mergePermissionPolicy(held, null)).toBe(held);
    expect(mergePermissionPolicy(view({ status: 'applying' }), null)).toBeNull();
    expect(mergePermissionPolicy(undefined, undefined)).toBeNull();
  });
  it('a settled lower-revision view clears a held applying view (server abandon)', () => {
    const held = view({ revision: 5, status: 'applying', requested: 'full', applied: 'accept-edits' });
    const reverted = view({ revision: 3, status: 'applied', requested: 'accept-edits' });
    expect(mergePermissionPolicy(held, reverted)).toBe(reverted);
  });
  it('a stale older applying view does not replace a held applying view', () => {
    const held = view({ revision: 5, status: 'applying', requested: 'full' });
    expect(mergePermissionPolicy(held, view({ revision: 4, status: 'applying', requested: 'auto' }))).toBe(held);
  });
  it('an explicit null clears applying but undefined keeps it', () => {
    const held = view({ revision: 5, status: 'applying' });
    expect(mergePermissionPolicy(held, null)).toBeNull();
    expect(mergePermissionPolicy(held, undefined)).toBe(held);
  });
  it('a settled same-revision view replaces applying; identical applying keeps identity', () => {
    const held = view({ revision: 5, status: 'applying' });
    expect(mergePermissionPolicy(held, view({ revision: 5, status: 'applied' })).status).toBe('applied');
    expect(mergePermissionPolicy(held, { ...held })).toBe(held);
  });
  it('parses or rejects untrusted views', () => {
    expect(parsePermissionPolicy(view())).toEqual(view());
    expect(parsePermissionPolicy({ nope: 1 })).toBeNull();
  });
  it('labels modes', () => {
    expect(permissionLabel('auto')).toBe('Approve for me');
    expect(permissionLabel(null)).toBe('Unconfirmed');
  });
});

describe('interpretSettingsResult', () => {
  it('reads 200, 409 and failures', () => {
    const ok = { ok: true, result: { status: 'applied', revision: 2, effective: full, interrupted: false, cancelledRequestIds: [] }, permissionPolicy: view() };
    expect(interpretSettingsResult({ status: 200, body: ok }).kind).toBe('response');
    expect(interpretSettingsResult({ status: 200, body: { junk: 1 } })).toMatchObject({ kind: 'error' });
    const conflict = { error: 'revision_conflict', message: 'm', permissionPolicy: view() };
    expect(interpretSettingsResult({ status: 409, body: conflict })).toMatchObject({ kind: 'conflict', code: 'revision_conflict' });
    expect(interpretSettingsResult({ status: 409, body: { x: 1 } })).toMatchObject({ kind: 'error', status: 409 });
    expect(interpretSettingsResult({ status: 403, body: null }).kind === 'error' && interpretSettingsResult({ status: 403, body: null })).toMatchObject({ message: expect.stringContaining('desktop app') });
    expect(interpretSettingsResult({ status: 500, body: { message: 'boom' } })).toMatchObject({ message: 'boom' });
    expect(interpretSettingsResult({ status: 500, body: 'x' })).toMatchObject({ message: expect.stringContaining('could not be sent') });
  });
});

describe('describePermissionPolicy', () => {
  it('applying (optimistic and server) disables the picker', () => {
    const optimistic = d({ pending: 'full' });
    expect(optimistic).toMatchObject({ applying: true, displayMode: 'full', chip: { label: 'Applying…' } });
    expect(optimistic.detail).toMatch(/still follows Accept Edits/);
    const server = d({ view: view({ status: 'applying', requested: 'auto', applied: null }) });
    expect(server).toMatchObject({ applying: true, displayMode: 'auto' });
    expect(server.detail).toBe('Waiting for the provider to confirm.');
  });
  it('applied with cancelled approvals and interruption', () => {
    const one = d({ view: view({ applied: 'full', requested: 'full', revision: 2 }), notice: notice({ revision: 2, response: resp({ status: 'applied', revision: 2, effective: full, interrupted: false, cancelledRequestIds: ['a'] }) }) });
    expect(one.detail).toBe('Permissions changed to Full Access. 1 pending approval was cancelled.');
    expect(one.chip).toEqual({ label: 'Full Access', tone: 'ok' });
    const many = d({ view: view({ applied: 'full', revision: 2 }), notice: notice({ revision: 2, response: resp({ status: 'applied', revision: 2, effective: full, interrupted: true, cancelledRequestIds: ['a', 'b'] }) }) });
    expect(many.detail).toBe('Permissions changed to Full Access. 2 pending approvals were cancelled. Current step stopped. Send a message to continue.');
  });
  it('unsupported chips', () => {
    const un = { status: 'unsupported', reason: 'r' };
    expect(d({ notice: notice({ response: resp(un, { fallback: 'next-message' }) }) }).chip?.label).toBe('Applies on your next message');
    expect(d({ view: null, notice: notice({ response: resp(un, { fallback: 'next-message' }, null) }) }).detail).toBe('Saved. Full Access applies on your next message.');
    expect(d({ notice: notice({ response: resp(un, { fallback: 'next-message' }) }) }).detail).toMatch(/Still on Accept Edits until then/);
    expect(d({ notice: notice({ response: resp(un, { fallback: 'resolve-approval-first' }) }) }).chip?.label).toBe('Resolve the approval first');
    expect(d({ notice: notice({ response: resp(un) }) }).chip?.label).toBe("Can't change now");
  });
  it('conflict or transport errors offer retry', () => {
    const e = d({ notice: notice({ error: 'nope' }) });
    expect(e.error).toBe('nope');
    expect(e.actions.map((a) => a.id)).toEqual(['retry', 'dismiss']);
    expect(e.actions[1]!.label).toBe('Keep Accept Edits');
    const none = d({ view: null, notice: notice({ error: 'nope' }) });
    expect(none.chip?.label).toBe('Unconfirmed');
    expect(none.actions[1]!.label).toBe('Dismiss');
  });
  it('ceiling, offline, restart, failed, next-turn', () => {
    expect(d({ notice: notice({ response: resp({ status: 'blocked-by-ceiling', revision: 1, ceiling: 'auto' }) }) }).detail).toBe('This host allows up to Approve for me.');
    expect(d({ view: view({ status: 'blocked-by-ceiling' }) }).detail).toMatch(/limits/);
    expect(d({ view: view({ status: 'offline' }) }).error).toMatch(/offline/);
    const restart = d({ view: view({ status: 'restart-required', requested: 'full' }) });
    expect(restart.actions[0]).toMatchObject({ id: 'restart', label: 'Restart and apply' });
    expect(restart.chip?.label).toBe('Needs restart');
    const failed = d({ view: view({ status: 'failed', requested: 'full', reason: 'Host said no.' }) });
    expect(failed.error).toBe("Couldn't confirm Full Access. Still on Accept Edits. Host said no.");
    expect(failed.chip?.label).toBe('Still on Accept Edits');
    expect(d({ view: view({ status: 'failed', applied: null, unconfirmed: true, reason: 'resume failed' }) }).error).toMatch(/Couldn't resume/);
    expect(d({ view: view({ status: 'failed', applied: null, unconfirmed: true }) }).chip?.label).toBe('Unconfirmed');
    const nextTurn = d({ view: view({ status: 'applied-next-turn', requested: 'full' }) });
    expect(nextTurn.chip?.label).toBe('Full Access (next turn)');
    // Self-resolving notice: one status line, nothing to acknowledge.
    expect(nextTurn.detail).toBe('Takes effect at the next turn.');
    expect(nextTurn.actions).toEqual([]);
    expect(nextTurn.quiet).toBe(true);
  });
  it('unconfirmed, plain and superseded notices', () => {
    expect(d({ view: null, fallbackMode: 'auto' })).toMatchObject({ displayMode: 'auto', chip: { label: 'Unconfirmed' } });
    expect(d({ view: view({ unconfirmed: true }) }).chip?.label).toBe('Unconfirmed');
    expect(d({}).chip).toBeNull();
    expect(d({ view: view({ revision: 9 }), notice: notice({ revision: 1, error: 'old' }) }).error).toBeNull();
  });
});
