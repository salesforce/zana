import { describe, expect, it, vi } from 'vitest';
import {
  createAgentStateProbe,
  createTerminalPromptOps,
  parsePromptOpInput,
  promptFailureToResult,
  promptOpOrigin,
  requestRegisteredSubmitApproval,
  setSubmitApprovalHandler,
  withInputState,
  sha256Hex,
  unavailableSubmitApproval,
  type PromptOpsDeps,
  type PromptOpsPty,
  type SubmitApprovalOutcome
} from './cli-agent-prompt-ops.js';

const SESSION = { id: 's1', projectId: 'p1' };
const input = { sessionId: 's1', projectId: 'p1', pluginId: 'plug', text: 'hello' };

function make(over: Partial<PromptOpsDeps> = {}, ptyOver: Partial<PromptOpsPty> = {}) {
  const pty: PromptOpsPty = {
    getSession: vi.fn((id: string) => (id === 's1' ? SESSION : null)),
    preflightPromptText: vi.fn(() => null),
    insert: vi.fn(async () => ({ ok: true as const, draftWasPending: true })),
    submit: vi.fn(async () => ({ ok: true as const, submitted: true as const })),
    ...ptyOver
  };
  const deps: PromptOpsDeps = {
    pty,
    getProject: vi.fn((id: string) => (id === 'p1' ? { path: '/real/p1' } : null)),
    realpath: vi.fn((p: string) => p),
    admit: vi.fn(async () => null),
    log: vi.fn(),
    ...over
  };
  return { deps, pty, ops: createTerminalPromptOps(deps) };
}

describe('parsePromptOpInput', () => {
  it('accepts a bounded payload and drops unknown keys', () => {
    expect(parsePromptOpInput({ ...input, extra: 1 })).toEqual(input);
    expect(parsePromptOpInput({ sessionId: 's', projectId: 'p', text: '' })).toEqual({ sessionId: 's', projectId: 'p', text: '' });
  });
  it.each([
    {}, { ...input, sessionId: '' }, { ...input, projectId: 3 }, { ...input, text: undefined },
    { ...input, pluginId: '' }, { ...input, pluginId: 'x'.repeat(129) }, { ...input, projectId: 'p'.repeat(257) }
  ])('rejects %j', (args) => expect(parsePromptOpInput(args as Record<string, unknown>)).toBeNull());
});

describe('helpers', () => {
  it('hashes utf8 text', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('labels only the product server as a plugin', () => {
    expect(promptOpOrigin('product-server')).toBe('plugin');
    expect(promptOpOrigin('operator')).toBe('user');
    expect(promptOpOrigin(undefined)).toBe('user');
  });
  it('maps a host failure to a control failure carrying only machine details', () => {
    expect(promptFailureToResult({ ok: false, code: 'INVALID_TEXT', index: 3, codepoint: 7, reason: undefined })).toEqual({
      ok: false, code: 'INVALID_TEXT', message: expect.any(String), details: { index: 3, codepoint: 7 }
    });
    expect(promptFailureToResult({ ok: false, code: 'DRAFT_PENDING' })).toEqual({ ok: false, code: 'DRAFT_PENDING', message: expect.any(String) });
    expect(promptFailureToResult({ ok: false, code: 'WEIRD' }).message).toBe('WEIRD');
  });
  it('defaults the approval hook to unavailable', async () => {
    expect(await unavailableSubmitApproval({ sessionId: 's', projectId: 'p', text: 't', sha256: 'h' })).toBe('unavailable');
  });
});

describe('createAgentStateProbe', () => {
  it('answers only for owned sessions and hides unknown state', () => {
    const states: Record<string, string | undefined> = { a: 'idle', b: 'unknown', c: undefined, d: 'waiting' };
    const probe = createAgentStateProbe({ getSession: (id) => (id === 'zz' ? null : {}), getState: (id) => states[id] });
    expect(probe('a')).toBe('idle');
    expect(probe('d')).toBe('waiting');
    expect(probe('b')).toBeUndefined();
    expect(probe('c')).toBeUndefined();
    expect(probe('zz')).toBeUndefined();
  });
});

describe('term.insert', () => {
  it('admits as a plugin insert and writes through the host op', async () => {
    const { ops, deps, pty } = make();
    expect(await ops.insert(input, 'product-server')).toEqual({ ok: true, value: { inserted: true, draftWasPending: true } });
    expect(deps.admit).toHaveBeenCalledWith({
      sessionId: 's1', projectId: 'p1', entry: 'insert', origin: 'plugin', pluginId: 'plug', promptText: 'hello'
    });
    expect(pty.insert).toHaveBeenCalledWith('s1', 'hello');
  });
  it('labels operator input as user and omits an absent pluginId', async () => {
    const { ops, deps } = make();
    await ops.insert({ sessionId: 's1', projectId: 'p1', text: 'x' }, 'operator');
    expect(deps.admit).toHaveBeenCalledWith({ sessionId: 's1', projectId: 'p1', entry: 'insert', origin: 'user', promptText: 'x' });
  });
  it('answers NOT_FOUND for an unknown session, a wrong project and an unregistered project alike', async () => {
    const unknown = await make().ops.insert({ ...input, sessionId: 'nope' });
    const wrong = await make().ops.insert({ ...input, projectId: 'p2' });
    const unregistered = await make({ getProject: () => null }).ops.insert(input);
    for (const r of [unknown, wrong, unregistered]) expect(r).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(unknown).toEqual(wrong);
  });
  it('treats a project root that no longer resolves as NOT_FOUND, but trusts a remote root', async () => {
    const gone = make({ realpath: () => { throw new Error('ENOENT'); } });
    expect(await gone.ops.insert(input)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(gone.pty.insert).not.toHaveBeenCalled();
    const remote = make({ getProject: () => ({ path: '/r', remote: true }), realpath: () => { throw new Error('no'); } });
    expect(await remote.ops.insert(input)).toMatchObject({ ok: true });
  });
  it('answers HOST_UNSUPPORTED for a session another daemon owns', async () => {
    const { ops, pty } = make({ isForeignSession: (id) => id === 'far' });
    expect(await ops.insert({ ...input, sessionId: 'far' })).toMatchObject({ ok: false, code: 'HOST_UNSUPPORTED' });
    expect(await ops.insert({ ...input, sessionId: 'nope' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(pty.insert).not.toHaveBeenCalled();
  });
  it('refuses on a preflight failure before admission, without echoing text', async () => {
    const { ops, deps } = make({}, { preflightPromptText: () => ({ ok: false, code: 'AGENT_BUSY', reason: 'user_typing', retryAfterMs: 900 }) });
    const r = await ops.insert({ ...input, text: 'secret-text' });
    expect(r).toMatchObject({ ok: false, code: 'AGENT_BUSY', details: { reason: 'user_typing', retryAfterMs: 900 } });
    expect(JSON.stringify(r)).not.toContain('secret-text');
    expect(deps.admit).not.toHaveBeenCalled();
  });
  it('maps an admission refusal to ADMISSION_REFUSED and never writes', async () => {
    const { ops, pty } = make({ admit: async () => ({ code: 'DISPATCH_WAITING', message: 'hold on' }) });
    expect(await ops.insert(input)).toMatchObject({ ok: false, code: 'ADMISSION_REFUSED', message: 'hold on', details: { admission: 'DISPATCH_WAITING' } });
    expect(pty.insert).not.toHaveBeenCalled();
  });
  it('fails closed when admission throws', async () => {
    const { ops, pty, deps } = make({ admit: async () => { throw new Error('boom'); } });
    expect(await ops.insert(input)).toMatchObject({ ok: false, code: 'ADMISSION_REFUSED', details: { admission: 'DISPATCH_REJECTED' } });
    expect(pty.insert).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalled();
  });
  it('maps a write failure from the host op', async () => {
    const { ops } = make({}, { insert: async () => ({ ok: false, code: 'SESSION_BUSY' }) });
    expect(await ops.insert(input)).toMatchObject({ ok: false, code: 'SESSION_BUSY' });
  });
});

describe('term.submit', () => {
  const approve = (outcome: SubmitApprovalOutcome) => vi.fn(async () => outcome);

  it('asks approval with the exact text and its hash, then writes that same text', async () => {
    const requestSubmitApproval = approve('approved');
    const { ops, pty, deps } = make({ requestSubmitApproval });
    expect(await ops.submit(input, 'product-server')).toEqual({ ok: true, value: { submitted: true } });
    expect(requestSubmitApproval).toHaveBeenCalledWith({
      pluginId: 'plug', sessionId: 's1', projectId: 'p1', text: 'hello', sha256: sha256Hex('hello')
    });
    expect(deps.admit).toHaveBeenCalledWith(expect.objectContaining({ entry: 'submit', origin: 'plugin', pluginId: 'plug' }));
    expect(pty.submit).toHaveBeenCalledWith('s1', 'hello');
    const order = [(deps.admit as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0], requestSubmitApproval.mock.invocationCallOrder[0], (pty.submit as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]];
    expect(order).toEqual([...order].sort((a, b) => a! - b!));
  });
  it('omits pluginId from the approval request when none was given', async () => {
    const requestSubmitApproval = approve('approved');
    await make({ requestSubmitApproval }).ops.submit({ sessionId: 's1', projectId: 'p1', text: 'x' }, 'operator');
    expect(requestSubmitApproval).toHaveBeenCalledWith({ sessionId: 's1', projectId: 'p1', text: 'x', sha256: sha256Hex('x') });
  });
  it.each([
    ['denied', 'APPROVAL_DENIED'], ['timeout', 'APPROVAL_TIMEOUT'], ['busy', 'APPROVAL_BUSY'], ['unavailable', 'APPROVAL_UNAVAILABLE']
  ] as const)('maps approval %s to %s and never writes', async (outcome, code) => {
    const { ops, pty } = make({ requestSubmitApproval: approve(outcome) });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code });
    expect(pty.submit).not.toHaveBeenCalled();
  });
  it('is APPROVAL_UNAVAILABLE by default (no sheet wired) and when the hook throws', async () => {
    const dflt = make();
    expect(await dflt.ops.submit(input)).toMatchObject({ ok: false, code: 'APPROVAL_UNAVAILABLE' });
    const throwing = make({ requestSubmitApproval: async () => { throw new Error('x'); } });
    expect(await throwing.ops.submit(input)).toMatchObject({ ok: false, code: 'APPROVAL_UNAVAILABLE' });
    expect(dflt.pty.submit).not.toHaveBeenCalled();
    expect(throwing.pty.submit).not.toHaveBeenCalled();
  });
  it('preflights before drawing a sheet', async () => {
    const requestSubmitApproval = approve('approved');
    const { ops } = make({ requestSubmitApproval }, { preflightPromptText: () => ({ ok: false, code: 'DRAFT_PENDING' }) });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code: 'DRAFT_PENDING' });
    expect(requestSubmitApproval).not.toHaveBeenCalled();
  });
  it('refuses on admission before drawing a sheet', async () => {
    const requestSubmitApproval = approve('approved');
    const { ops } = make({ requestSubmitApproval, admit: async () => ({ code: 'DISPATCH_REJECTED', message: 'no' }) });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code: 'ADMISSION_REFUSED' });
    expect(requestSubmitApproval).not.toHaveBeenCalled();
  });
  it('fails closed when admission throws', async () => {
    const { ops } = make({ requestSubmitApproval: approve('approved'), admit: async () => { throw new Error('x'); } });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code: 'ADMISSION_REFUSED' });
  });
  it('does not write when the live session was replaced while the sheet was open', async () => {
    let current: typeof SESSION | null = SESSION;
    const { ops, pty } = make({
      requestSubmitApproval: async () => { current = { ...SESSION }; return 'approved'; }
    }, { getSession: () => current });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(pty.submit).not.toHaveBeenCalled();
  });
  it('does not write when the session exited while the sheet was open', async () => {
    let current: typeof SESSION | null = SESSION;
    const { ops, pty } = make({ requestSubmitApproval: async () => { current = null; return 'approved'; } }, { getSession: () => current });
    expect(await ops.submit(input)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(pty.submit).not.toHaveBeenCalled();
  });
  it('surfaces the host recheck failures after approval (approval is spent)', async () => {
    for (const failure of [
      { ok: false as const, code: 'DRAFT_PENDING' }, { ok: false as const, code: 'AGENT_BUSY', reason: 'not_at_rest' },
      { ok: false as const, code: 'PARTIAL', submitted: false as const }, { ok: false as const, code: 'WRITE_FAILED', submitted: false as const }
    ]) {
      const { ops } = make({ requestSubmitApproval: approve('approved') }, { submit: async () => failure });
      expect(await ops.submit(input)).toMatchObject({ ok: false, code: failure.code });
    }
  });
  it('answers NOT_FOUND without a sheet for an unknown session or wrong project', async () => {
    const requestSubmitApproval = approve('approved');
    const { ops } = make({ requestSubmitApproval });
    expect(await ops.submit({ ...input, sessionId: 'nope' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await ops.submit({ ...input, projectId: 'p2' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(requestSubmitApproval).not.toHaveBeenCalled();
  });
});

describe('withInputState', () => {
  it('copies in inputDirty for a live session and leaves others untouched', () => {
    const live = { id: 'a', draftPending: false };
    const stamped = withInputState(live, (id) => (id === 'a' ? { inputDirty: true } : null));
    expect(stamped).toEqual({ id: 'a', draftPending: false, inputDirty: true });
    expect(stamped).not.toBe(live);
    expect(live).not.toHaveProperty('inputDirty');
    const gone = { id: 'b' };
    expect(withInputState(gone, () => null)).toBe(gone);
  });
});

describe('submit approval registration', () => {
  it('is fail-closed until registered, late-bound, and resettable', async () => {
    const request = { sessionId: 's', projectId: 'p', text: 't', sha256: 'h' };
    expect(await requestRegisteredSubmitApproval(request)).toBe('unavailable');
    const handler = vi.fn(async () => 'approved' as const);
    setSubmitApprovalHandler(handler);
    expect(await requestRegisteredSubmitApproval(request)).toBe('approved');
    expect(handler).toHaveBeenCalledWith(request);
    setSubmitApprovalHandler();
    expect(await requestRegisteredSubmitApproval(request)).toBe('unavailable');
  });
});

describe('prompt audit wiring', () => {
  const SECRET_TEXT = 'SECRET-TEXT-hello';
  const secretInput = { ...input, text: SECRET_TEXT };
  function audited(over: Partial<PromptOpsDeps> = {}, ptyOver: Partial<PromptOpsPty> = {}, appendOk = true) {
    const records: Array<Record<string, unknown>> = [];
    const append = vi.fn(async (record: Record<string, unknown>) => { records.push(record); return appendOk; });
    const made = make({ audit: { append: append as never, purge: vi.fn(async () => undefined) }, ...over }, ptyOver);
    return { ...made, records, append };
  }
  const outcomes = (records: Array<Record<string, unknown>>) => records.map((r) => r.outcome);
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it('records an insert with hash and length, never the text, labelled by origin', async () => {
    const { ops, records } = audited();
    await ops.insert(secretInput, 'product-server');
    await ops.insert(secretInput, 'operator');
    await tick();
    expect(records).toEqual([
      expect.objectContaining({ mode: 'insert', origin: 'plugin', pluginId: 'plug', sessionId: 's1', projectId: 'p1', textLength: 17, textSha256: sha256Hex(SECRET_TEXT), outcome: 'OK' }),
      expect.objectContaining({ origin: 'user', outcome: 'OK' })
    ]);
    expect(JSON.stringify(records)).not.toContain(SECRET_TEXT);
  });

  it('records insert refusals: preflight, not found, admission refusal, admission throw, write failure', async () => {
    const bad = audited({}, { preflightPromptText: vi.fn(() => ({ ok: false as const, code: 'INVALID_TEXT' })) });
    await bad.ops.insert(secretInput);
    const missing = audited();
    await missing.ops.insert({ ...secretInput, sessionId: 'nope' });
    const refused = audited({ admit: vi.fn(async () => ({ code: 'X', message: 'no' }) as never) });
    await refused.ops.insert(secretInput);
    const thrown = audited({ admit: vi.fn(async () => { throw new Error('boom'); }) });
    await thrown.ops.insert(secretInput);
    const failed = audited({}, { insert: vi.fn(async () => ({ ok: false as const, code: 'AGENT_BUSY' })) });
    await failed.ops.insert(secretInput);
    await tick();
    expect(outcomes(bad.records)).toEqual(['INVALID_TEXT']);
    expect(outcomes(missing.records)).toEqual(['NOT_FOUND']);
    expect(outcomes(refused.records)).toEqual(['ADMISSION_REFUSED']);
    expect(outcomes(thrown.records)).toEqual(['ADMISSION_REFUSED']);
    expect(outcomes(failed.records)).toEqual(['AGENT_BUSY']);
  });

  it('insert fails open: a failing or throwing audit never blocks the write and is logged', async () => {
    const failing = audited({}, {}, false);
    expect(await failing.ops.insert(secretInput)).toEqual({ ok: true, value: { inserted: true, draftWasPending: true } });
    await tick();
    expect(failing.deps.log).toHaveBeenCalledWith('prompt insert audit record was not persisted');
    const throwing = make({ audit: { append: vi.fn(async () => { throw new Error('disk'); }), purge: vi.fn() } });
    expect((await throwing.ops.insert(secretInput)).ok).toBe(true);
    await tick();
    expect(throwing.deps.log).toHaveBeenCalledWith('prompt audit threw: Error');
  });

  it('submit writes INTENT before the host write and closes with OK', async () => {
    const order: string[] = [];
    const append = vi.fn(async (record: Record<string, unknown>) => { order.push(String(record.outcome)); return true; });
    const withOrder = make({ audit: { append: append as never, purge: vi.fn() }, requestSubmitApproval: async () => 'approved' }, {
      submit: vi.fn(async () => { order.push('write'); return { ok: true as const, submitted: true as const }; })
    });
    expect((await withOrder.ops.submit(secretInput, 'product-server')).ok).toBe(true);
    expect(order).toEqual(['INTENT', 'write', 'OK']);
    expect(JSON.stringify(append.mock.calls)).not.toContain(SECRET_TEXT);
  });

  it('submit fails closed: no INTENT record, no write', async () => {
    const { ops, pty, deps } = audited({ requestSubmitApproval: async () => 'approved' }, {}, false);
    const result = await ops.submit(secretInput, 'product-server');
    expect(result).toEqual({ ok: false, code: 'WRITE_FAILED', message: expect.any(String), details: { reason: 'audit_unavailable' } });
    expect(pty.submit).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith('prompt submit refused: audit record could not be written');
  });

  it('submit is not authorized when the real audit short-writes the INTENT record', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const realFs = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createPromptAudit } = await import('./cli-agent-prompt-audit.js');
    const root = mkdtempSync(join(tmpdir(), 'ops-audit-'));
    try {
      const fs = { ...realFs, open: (async (...args: Parameters<typeof realFs.open>) => {
        const handle = await realFs.open(...args);
        const realWrite = handle.write.bind(handle) as (...a: unknown[]) => Promise<{ bytesWritten: number }>;
        (handle as unknown as { write: unknown }).write = async (...a: unknown[]) => realWrite((a[0] as Buffer).subarray(0, 3), 0, 3);
        return handle;
      }) as typeof realFs.open };
      const audit = createPromptAudit({ dir: join(root, 'a'), fs });
      const { ops, pty } = make({ audit, requestSubmitApproval: async () => 'approved' });
      const result = await ops.submit(secretInput, 'product-server');
      expect(result).toMatchObject({ ok: false, code: 'WRITE_FAILED', details: { reason: 'audit_unavailable' } });
      expect(pty.submit).not.toHaveBeenCalled();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('submit never writes once the request deadline has fired, before or after the INTENT record', async () => {
    const before = new AbortController();
    const pre = audited({ requestSubmitApproval: async () => { before.abort(); return 'approved'; } });
    expect(await pre.ops.submit(secretInput, 'product-server', { signal: before.signal })).toMatchObject({ ok: false, code: 'APPROVAL_TIMEOUT' });
    expect(pre.pty.submit).not.toHaveBeenCalled();
    expect(pre.records).toEqual([expect.objectContaining({ outcome: 'APPROVAL_TIMEOUT' })]);
    const mid = new AbortController();
    const after = audited({ requestSubmitApproval: async () => 'approved', audit: { append: vi.fn(async () => { mid.abort(); return true; }), purge: vi.fn() } });
    expect(await after.ops.submit(secretInput, 'product-server', { signal: mid.signal })).toMatchObject({ ok: false, code: 'APPROVAL_TIMEOUT' });
    expect(after.pty.submit).not.toHaveBeenCalled();
  });

  it('forwards the deadline and signal to the approval request', async () => {
    const approval = vi.fn(async () => 'approved' as const);
    const ctl = new AbortController();
    const { ops } = make({ requestSubmitApproval: approval });
    await ops.submit(input, 'product-server', { deadlineAt: 99, signal: ctl.signal });
    expect(approval).toHaveBeenCalledWith(expect.objectContaining({ deadlineAt: 99, signal: ctl.signal }));
  });

  it('submit fails closed when the audit throws', async () => {
    const { ops, pty } = audited({ requestSubmitApproval: async () => 'approved', audit: { append: vi.fn(async () => { throw new Error('x'); }), purge: vi.fn() } });
    expect((await ops.submit(secretInput)).ok).toBe(false);
    expect(pty.submit).not.toHaveBeenCalled();
  });

  it.each([
    ['denied', 'APPROVAL_DENIED', 'DENIED'],
    ['timeout', 'APPROVAL_TIMEOUT', 'TIMEOUT'],
    ['busy', 'APPROVAL_BUSY', 'BUSY'],
    ['unavailable', 'APPROVAL_UNAVAILABLE', 'UNAVAILABLE']
  ] as const)('records a %s approval as %s and never writes', async (answer, code, outcome) => {
    const { ops, records, pty } = audited({ requestSubmitApproval: async () => answer as SubmitApprovalOutcome });
    expect(await ops.submit(secretInput, 'product-server')).toMatchObject({ ok: false, code });
    expect(outcomes(records)).toEqual([outcome]);
    expect(pty.submit).not.toHaveBeenCalled();
  });

  it('records submit refusals (preflight, admission) and PARTIAL / post-approval failures', async () => {
    const pre = audited({}, { preflightPromptText: vi.fn(() => ({ ok: false as const, code: 'DRAFT_PENDING' })) });
    await pre.ops.submit(secretInput);
    const refused = audited({ admit: vi.fn(async () => ({ code: 'X', message: 'no' }) as never) });
    await refused.ops.submit(secretInput);
    const thrown = audited({ admit: vi.fn(async () => { throw new Error('b'); }) });
    await thrown.ops.submit(secretInput);
    const partial = audited({ requestSubmitApproval: async () => 'approved' }, { submit: vi.fn(async () => ({ ok: false as const, code: 'PARTIAL', submitted: false as const })) });
    const result = await partial.ops.submit(secretInput);
    expect(result).toMatchObject({ ok: false, code: 'PARTIAL' });
    const swapped = audited({ requestSubmitApproval: async () => 'approved' });
    (swapped.pty.getSession as ReturnType<typeof vi.fn>).mockReturnValueOnce(SESSION).mockReturnValue({ ...SESSION });
    await swapped.ops.submit(secretInput);
    expect(outcomes(pre.records)).toEqual(['DRAFT_PENDING']);
    expect(outcomes(refused.records)).toEqual(['ADMISSION_REFUSED']);
    expect(outcomes(thrown.records)).toEqual(['ADMISSION_REFUSED']);
    expect(outcomes(partial.records)).toEqual(['INTENT', 'PARTIAL']);
    expect(outcomes(swapped.records)).toEqual(['NOT_FOUND']);
  });
});
