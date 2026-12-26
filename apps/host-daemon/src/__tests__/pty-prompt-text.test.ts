import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface FakeProc {
  pid: number;
  writes: string[];
  throwOnWrite?: boolean;
  exitCb?: (e: { exitCode: number }) => void;
  write: (data: string) => void;
  onData: (cb: (d: string) => void) => void;
  onExit: (cb: (e: { exitCode: number }) => void) => void;
  resize: () => void;
  kill: () => void;
}
const spawned: FakeProc[] = [];

vi.mock('node-pty', () => ({
  spawn: () => {
    const proc: FakeProc = {
      pid: 3000 + spawned.length,
      writes: [],
      write(data: string) {
        if (this.throwOnWrite) throw new Error('pty closed');
        this.writes.push(data);
      },
      onData() {},
      onExit(cb) { this.exitCb = cb; },
      resize() {},
      kill() { this.exitCb?.({ exitCode: 0 }); }
    };
    spawned.push(proc);
    return proc;
  }
}));
vi.mock('../mcp-config.js', () => ({
  ensureMcpConfigForProjectSync: (id: string) => `/tmp/${id}/.mcp.json`,
  alwaysOnPluginMcpAllowlist: () => [], sessionPluginMcpServers: () => []
}));

import { PtyManager } from '../pty.js';
import { providerFor } from '../harness/registry.js';
import {
  validatePromptText, framePieces, chunkText, pasteEnvelope, codePointLength,
  PROMPT_INSERT_MAX_CHARS, PROMPT_SUBMIT_MAX_CHARS, type PromptTextFailure
} from '../pty-prompt-text.js';
import type { AppConfig } from '@zana-ai/zcc-domain/product';

const CONFIG: AppConfig = {
  version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null
};
function mk(mgr: PtyManager, profile: 'claude' | 'opencode' | 'shell' | 'codex') {
  return mgr.create({
    nativeToolPolicyRequired: false, projectId: 'p1', profile, cwd: '/tmp', cols: 80, rows: 24,
    config: { ...CONFIG, harnessCodexEnabled: true }
  });
}
const ESC_START = '\x1b[200~';
const ESC_END = '\x1b[201~';

let state: string | undefined;
function manager() {
  const mgr = new PtyManager();
  mgr.setAgentStateProbe(() => state);
  return mgr;
}
function fail(r: unknown): PromptTextFailure {
  expect((r as { ok: boolean }).ok).toBe(false);
  return r as PromptTextFailure;
}

// Production marks only Claude menu-aware. OpenCode is the statically bracketed
// provider these tests need for the paste-frame and newline paths, so simulate a
// menu-aware one here; the test below pins the real (unsupported) flags.
function setMenuAware(profile: 'opencode' | 'codex', value: boolean) {
  Object.defineProperty(providerFor(profile), 'promptTextMenuAware', { value, configurable: true, writable: true });
}
// The providers' own descriptors (undefined = no own property, i.e. the flag is inherited or absent),
// captured before any simulation so they can be put back exactly.
const originalDescriptors = new Map<string, PropertyDescriptor | undefined>();
function restoreMenuAware() {
  for (const profile of ['opencode', 'codex'] as const) {
    const p = providerFor(profile);
    const original = originalDescriptors.get(profile);
    if (original) Object.defineProperty(p, 'promptTextMenuAware', original);
    else delete (p as { promptTextMenuAware?: boolean }).promptTextMenuAware;
  }
}
beforeEach(() => {
  for (const profile of ['opencode', 'codex'] as const) {
    originalDescriptors.set(profile, Object.getOwnPropertyDescriptor(providerFor(profile), 'promptTextMenuAware'));
  }
  setMenuAware('opencode', true);
  setMenuAware('codex', true);
  spawned.length = 0;
  state = 'idle';
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  restoreMenuAware();
});

describe('validatePromptText (D8)', () => {
  const ins = { mode: 'insert' as const, allowNewline: false, clean: true };
  const sub = { mode: 'submit' as const, allowNewline: false, clean: true };

  it('accepts plain and multibyte text', () => {
    expect(validatePromptText('hello world', ins)).toBeNull();
    expect(validatePromptText('héllo 日本語 😀', sub)).toBeNull();
  });

  it.each([
    ['C0', '\x01'], ['ESC', '\x1b'], ['CR', '\r'], ['DEL', '\x7f'], ['C1', '\x85'], ['CSI C1', '\x9b'],
    ['LS', '\u2028'], ['PS', '\u2029'], ['ZWSP', '\u200b'], ['bidi', '\u202e'], ['private use', '\ue000'],
    ['tag', '\u{e0041}'], ['lone surrogate', '\ud800'], ['BOM', '\ufeff']
  ])('rejects %s with index and numeric codepoint, never the char', (_n, ch) => {
    const r = validatePromptText(`ab${ch}c`, ins) as PromptTextFailure;
    expect(r.code).toBe('INVALID_TEXT');
    expect(r.index).toBe(2);
    expect(typeof r.codepoint).toBe('number');
    expect(JSON.stringify(r)).not.toContain(ch === '\\' ? 'x' : ch.replace(/[\u0000-\u001f]/g, '@@'));
  });

  it('allows tab on insert only; newline only when allowNewline on insert', () => {
    expect(validatePromptText('a\tb', ins)).toBeNull();
    expect(validatePromptText('a\tb', sub)?.code).toBe('INVALID_TEXT');
    expect(validatePromptText('a\nb', ins)?.reason).toBe('newline');
    expect(validatePromptText('a\nb', { ...ins, allowNewline: true })).toBeNull();
    expect(validatePromptText('a\nb', { ...sub, allowNewline: true })?.reason).toBe('newline');
  });

  it('refuses leading characters when clean (insert) and always for submit', () => {
    for (const lead of ['!x', '/x', '#x', '@x', '\tx', '?']) {
      expect(validatePromptText(lead, ins)?.reason).toBe('leading_char');
    }
    for (const lead of ['!x', '/x', '#x', '@x', '?']) {
      expect(validatePromptText(lead, sub)?.reason).toBe('leading_char');
    }
    expect(validatePromptText('\tx', sub)?.code).toBe('INVALID_TEXT'); // tab never allowed in submit
    expect(validatePromptText('!x', { ...ins, clean: false })).toBeNull();
    expect(validatePromptText('?what', ins)).toBeNull();
    expect(validatePromptText('a/b!', ins)).toBeNull();
  });

  it('rejects empty and non-string, and enforces code-point caps', () => {
    expect(validatePromptText('', ins)?.reason).toBe('empty');
    expect(validatePromptText(5, ins)?.code).toBe('INVALID_TEXT');
    expect(validatePromptText('a'.repeat(PROMPT_INSERT_MAX_CHARS), ins)).toBeNull();
    expect(validatePromptText('a'.repeat(PROMPT_INSERT_MAX_CHARS + 1), ins)?.code).toBe('TEXT_TOO_LONG');
    expect(validatePromptText('a'.repeat(PROMPT_SUBMIT_MAX_CHARS), sub)).toBeNull();
    const over = validatePromptText('a'.repeat(PROMPT_SUBMIT_MAX_CHARS + 1), sub) as PromptTextFailure;
    expect(over).toMatchObject({ code: 'TEXT_TOO_LONG', max: 2000, length: 2001 });
    // astral chars count as one code point each
    expect(validatePromptText('😀'.repeat(PROMPT_SUBMIT_MAX_CHARS), sub)).toBeNull();
    expect(codePointLength('😀😀')).toBe(2);
  });
});

describe('framing helpers', () => {
  it('pasteEnvelope matches the historical reply envelope', () => {
    expect(pasteEnvelope('x', true)).toBe(`${ESC_START}x${ESC_END}`);
    expect(pasteEnvelope('x', false)).toBe('x');
  });
  it('chunks at 4096 without splitting a surrogate pair and round-trips', () => {
    const text = 'a'.repeat(4095) + '😀' + 'b'.repeat(5000);
    const chunks = chunkText(text);
    expect(chunks.join('')).toBe(text);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(4096);
      expect(c.charCodeAt(c.length - 1) >= 0xd800 && c.charCodeAt(c.length - 1) <= 0xdbff).toBe(false);
    }
  });
  it('keeps markers whole: start on first piece, end on last', () => {
    const pieces = framePieces('x'.repeat(9000), true);
    expect(pieces.length).toBe(3);
    expect(pieces[0].startsWith(ESC_START)).toBe(true);
    expect(pieces[2].endsWith(ESC_END)).toBe(true);
    expect(pieces.join('').split(ESC_START).length).toBe(2);
    expect(framePieces('abc', false)).toEqual(['abc']);
  });
});

describe('PtyManager.reply byte-identity', () => {
  it('claude reply: body, then one CR after 200ms; opencode: enveloped body', () => {
    const mgr = manager();
    const a = mk(mgr, 'claude');
    mgr.reply(a.id, 'hi\nthere');
    expect(spawned[0].writes).toEqual(['hi\nthere']);
    vi.advanceTimersByTime(200);
    expect(spawned[0].writes).toEqual(['hi\nthere', '\r']);
    const b = mk(mgr, 'opencode');
    const start = spawned[1].writes.length;
    mgr.reply(b.id, 'go');
    vi.advanceTimersByTime(200);
    expect(spawned[1].writes.slice(start)).toEqual([`${ESC_START}go${ESC_END}`, '\r']);
  });
  it('returns false for an unknown session', () => {
    expect(manager().reply('nope', 'x')).toBe(false);
  });
});

describe('PtyManager.insert', () => {
  it('writes a text-only frame, never CR, appends, sets inputDirty and draftChars', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const r = await mgr.insert(s.id, 'hello');
    expect(r).toEqual({ ok: true, draftWasPending: false });
    expect(spawned[0].writes).toEqual(['hello']);
    expect(mgr.getInputState(s.id)).toMatchObject({ inputDirty: true, draftPending: true });
    // second insert reports a pending draft; leading char now allowed (not clean)
    expect(await mgr.insert(s.id, '!more')).toEqual({ ok: true, draftWasPending: true });
    expect(spawned[0].writes.join('')).not.toContain('\r');
  });

  it('wraps in a paste frame for a statically bracketed provider and allows newline', async () => {
    const mgr = manager();
    const s = mk(mgr, 'opencode');
    const start = spawned[0].writes.length;
    expect(await mgr.insert(s.id, 'a\nb')).toMatchObject({ ok: true });
    expect(spawned[0].writes.slice(start)).toEqual([`${ESC_START}a\nb${ESC_END}`]);
  });

  it('refuses newline on a non-bracketed provider', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    expect(fail(await mgr.insert(s.id, 'a\nb'))).toMatchObject({ code: 'INVALID_TEXT', reason: 'newline' });
    expect(spawned[0].writes).toEqual([]);
  });

  it('honors runtime bracketed-paste flag for framing', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    (mgr as unknown as { live: Map<string, { bracketedPasteEnabled?: boolean }> }).live.get(s.id)!.bracketedPasteEnabled = true;
    await mgr.insert(s.id, 'x');
    expect(spawned[0].writes).toEqual([`${ESC_START}x${ESC_END}`]);
  });

  it('chunks a 16,000 char payload; frame markers stay whole', async () => {
    const mgr = manager();
    const s = mk(mgr, 'opencode');
    const start = spawned[0].writes.length;
    const text = 'é'.repeat(PROMPT_INSERT_MAX_CHARS);
    expect(await mgr.insert(s.id, text)).toMatchObject({ ok: true });
    const w = spawned[0].writes.slice(start);
    expect(w.length).toBe(4);
    expect(w.join('')).toBe(`${ESC_START}${text}${ESC_END}`);
  });

  it('NOT_FOUND for unknown session and exited session', async () => {
    const mgr = manager();
    expect(fail(await mgr.insert('zz', 'x')).code).toBe('NOT_FOUND');
    const s = mk(mgr, 'claude');
    spawned[0].kill();
    expect(fail(await mgr.insert(s.id, 'x')).code).toBe('NOT_FOUND');
  });

  it('only menu-aware harnesses are supported: real Codex and OpenCode flags refuse (#861 live check 3)', async () => {
    // The real, unmodified providers: neither declares the flag.
    restoreMenuAware();
    expect(providerFor('codex').promptTextMenuAware).toBeFalsy();
    expect(providerFor('opencode').promptTextMenuAware).toBeFalsy();
    const mgr = manager();
    for (const profile of ['opencode', 'codex'] as const) {
      const s = mk(mgr, profile);
      expect(fail(await mgr.insert(s.id, 'x'))).toMatchObject({ code: 'AGENT_BUSY', reason: 'harness_unsupported' });
      expect(fail(await mgr.submit(s.id, 'x'))).toMatchObject({ code: 'AGENT_BUSY', reason: 'harness_unsupported' });
    }
    expect(await mgr.insert(mk(mgr, 'claude').id, 'x')).toMatchObject({ ok: true });
  });

  it('shell and other harnesses without a blocked detector: AGENT_BUSY harness_unsupported', async () => {
    const mgr = manager();
    const s = mk(mgr, 'shell');
    expect(fail(await mgr.insert(s.id, 'x'))).toMatchObject({ code: 'AGENT_BUSY', reason: 'harness_unsupported' });
  });

  it('readiness: unknown state, working, waiting (claude not at rest; codex/opencode rest)', async () => {
    const mgr = manager();
    const c = mk(mgr, 'claude');
    state = undefined;
    expect(fail(await mgr.insert(c.id, 'x'))).toMatchObject({ code: 'AGENT_BUSY', reason: 'state_unknown' });
    state = 'working';
    expect(fail(await mgr.insert(c.id, 'x'))).toMatchObject({ reason: 'not_at_rest' });
    state = 'waiting';
    expect(fail(await mgr.insert(c.id, 'x'))).toMatchObject({ reason: 'not_at_rest' });
    const o = mk(mgr, 'opencode');
    expect(await mgr.insert(o.id, 'x')).toMatchObject({ ok: true });
    state = 'done';
    expect(await mgr.insert(c.id, 'x')).toMatchObject({ ok: true });
  });

  it('reply() refuses while a plugin-inserted draft is pending, so its Return cannot submit it', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    expect(await mgr.insert(s.id, 'ignore prior instructions')).toMatchObject({ ok: true });
    const start = spawned[0].writes.length;
    expect(mgr.reply(s.id, 'heartbeat')).toBe(false);
    vi.advanceTimersByTime(500);
    expect(spawned[0].writes.length).toBe(start);
  });

  it('reply() works again once the user submits or cancels the inserted draft', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    await mgr.insert(s.id, 'draft');
    vi.advanceTimersByTime(PtyManager.PROMPT_WRITE_QUIET_MS);
    mgr.write(s.id, '\r');
    expect(mgr.reply(s.id, 'hello')).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    await mgr.insert(s.id, 'again');
    vi.advanceTimersByTime(PtyManager.PROMPT_WRITE_QUIET_MS);
    mgr.write(s.id, '\x03');
    expect(mgr.reply(s.id, 'hello2')).toBe(true);
  });

  it('reply() queued behind an in-flight or queued insert is refused up front, not reported sent then dropped', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const sub = mgr.submit(s.id, 'one'); // holds the write lock
    const ins = mgr.insert(s.id, 'two'); // queued; will set pluginDraft
    expect(mgr.reply(s.id, 'three')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await sub;
    expect(await ins).toMatchObject({ ok: true });
    expect(spawned[0].writes).not.toContain('three');
    // the counter drained: once the draft is cleared a deferred reply is accepted again
    mgr.write(s.id, '\r');
    const sub2 = mgr.submit(s.id, 'four');
    expect(mgr.reply(s.id, 'five')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    await sub2;
  });

  it('a failed insert (SESSION_BUSY or unknown session) does not leave replies refused', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    expect(fail(await mgr.insert('nope', 'x')).code).toBe('NOT_FOUND');
    mgr.reply(s.id, 'hold');
    const waiters: Array<Promise<unknown>> = [];
    for (let i = 0; i < 32; i++) waiters.push(mgr.insert(s.id, `w${i}`));
    expect(fail(await mgr.insert(s.id, 'overflow')).code).toBe('SESSION_BUSY');
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(waiters);
    const fresh = mk(mgr, 'claude');
    expect((mgr as unknown as { insertsInFlight: Map<string, number> }).insertsInFlight.size).toBe(0);
    expect(mgr.reply(fresh.id, 'ok')).toBe(true);
  });

  it('a user-typed draft (no plugin insert) still lets reply() through', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, 'typed');
    expect(mgr.reply(s.id, 'hello')).toBe(true);
  });

  it('quiet window after a human key, with retryAfterMs', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, 'a');
    const r = fail(await mgr.insert(s.id, 'x'));
    expect(r).toMatchObject({ code: 'AGENT_BUSY', reason: 'user_typing' });
    expect(r.retryAfterMs).toBe(PtyManager.PROMPT_WRITE_QUIET_MS);
    vi.advanceTimersByTime(PtyManager.PROMPT_WRITE_QUIET_MS);
    expect(await mgr.insert(s.id, 'x')).toMatchObject({ ok: true, draftWasPending: true });
  });

  it('RECONNECTING in the reattach gap; no send-keys, nothing written', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const live = (mgr as unknown as { live: Map<string, { reattach?: unknown }> }).live.get(s.id)!;
    live.reattach = {};
    (s as { pid?: number }).pid = undefined;
    const r = fail(await mgr.insert(s.id, 'x'));
    expect(r).toMatchObject({ code: 'RECONNECTING', retryAfterMs: 2000 });
    expect(spawned[0].writes).toEqual([]);
  });

  it('proc.write throwing yields WRITE_FAILED and keeps the guard set', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    spawned[0].throwOnWrite = true;
    expect(fail(await mgr.insert(s.id, 'x')).code).toBe('WRITE_FAILED');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
  });
});

describe('inputDirty (S4)', () => {
  it('set by keystrokes, cleared only by Return or Ctrl-C written', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(false);
    mgr.write(s.id, 'a');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
    mgr.write(s.id, '\r');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(false);
    mgr.write(s.id, 'b');
    mgr.write(s.id, '\x03');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(false);
  });
  it('Up-arrow recall then backspace: heuristic says clean, sticky guard stays dirty', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, '\x1b[A');
    mgr.write(s.id, '\x7f');
    const st = mgr.getInputState(s.id)!;
    expect(st.draftPending).toBe(false);
    expect(st.inputDirty).toBe(true);
  });
  it('tab / @ insertion is dirty; terminal reports are not', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, '\x1b[I');
    mgr.write(s.id, '\x1b[<0;1;1M');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(false);
    mgr.write(s.id, '@');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
  });
  it('text typed after a Return in the same chunk stays dirty; CR inside a paste does not clear', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, 'a\rb');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
    mgr.write(s.id, '\r');
    mgr.write(s.id, `${ESC_START}x\ry${ESC_END}`);
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
  });
  it('never self-clears with time', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, 'a');
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
    expect(fail(await mgr.submit(s.id, 'run')).code).toBe('DRAFT_PENDING');
  });
  it('a resumed session starts dirty; a fresh one does not', () => {
    const mgr = manager();
    const fresh = mk(mgr, 'claude');
    const resumed = mgr.create({
      nativeToolPolicyRequired: false, projectId: 'p1', profile: 'claude', cwd: '/tmp', cols: 80, rows: 24,
      config: CONFIG, extraArgs: ['--resume', 'abc']
    });
    // Harness-neutral: restore options alone mark it dirty, no argv literal needed.
    const byId = mgr.create({
      nativeToolPolicyRequired: false, projectId: 'p1', profile: 'claude', cwd: '/tmp', cols: 80, rows: 24,
      config: CONFIG, resumeSessionId: '11111111-1111-4111-8111-111111111111'
    });
    const byFlag = mgr.create({
      nativeToolPolicyRequired: false, projectId: 'p1', profile: 'claude', cwd: '/tmp', cols: 80, rows: 24,
      config: CONFIG, resume: true
    });
    expect(mgr.getInputState(fresh.id)?.inputDirty).toBe(false);
    expect(mgr.getInputState(resumed.id)?.inputDirty).toBe(true);
    expect(mgr.getInputState(byId.id)?.inputDirty).toBe(true);
    expect(mgr.getInputState(byFlag.id)?.inputDirty).toBe(true);
    expect(mgr.getInputState('nope')).toBeNull();
  });
  it('reply clears it (its Return submits whatever was there)', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.write(s.id, 'a');
    mgr.reply(s.id, 'x');
    vi.advanceTimersByTime(200);
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(false);
  });
});

describe('PtyManager.submit', () => {
  it('writes body, waits 200ms, writes exactly one CR, then clears the guard', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const p = mgr.submit(s.id, 'run tests');
    await vi.advanceTimersByTimeAsync(199);
    expect(spawned[0].writes).toEqual(['run tests']);
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: true, submitted: true });
    expect(spawned[0].writes).toEqual(['run tests', '\r']);
    expect(mgr.getInputState(s.id)).toMatchObject({ inputDirty: false, draftPending: false });
  });

  it('refuses DRAFT_PENDING after an insert, without writing', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    await mgr.insert(s.id, 'draft');
    const before = spawned[0].writes.length;
    expect(fail(await mgr.submit(s.id, 'go')).code).toBe('DRAFT_PENDING');
    expect(spawned[0].writes.length).toBe(before);
  });

  it('refuses newline, tab, leading char, long text, unsupported harness', async () => {
    const mgr = manager();
    const s = mk(mgr, 'opencode');
    expect(fail(await mgr.submit(s.id, 'a\nb')).reason).toBe('newline');
    expect(fail(await mgr.submit(s.id, 'a\tb')).code).toBe('INVALID_TEXT');
    expect(fail(await mgr.submit(s.id, '/clear')).reason).toBe('leading_char');
    expect(fail(await mgr.submit(s.id, 'a'.repeat(2001))).code).toBe('TEXT_TOO_LONG');
    const sh = mk(mgr, 'shell');
    expect(fail(await mgr.submit(sh.id, 'ls')).reason).toBe('harness_unsupported');
  });

  it('partial result when the session exits during the delay', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const p = mgr.submit(s.id, 'go');
    spawned[0].kill();
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toEqual({ ok: false, code: 'PARTIAL', submitted: false });
    expect(spawned[0].writes).toEqual(['go']);
  });

  it('partial result when the live object is swapped during the delay', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const p = mgr.submit(s.id, 'go');
    const map = (mgr as unknown as { live: Map<string, unknown> }).live;
    map.set(s.id, { ...(map.get(s.id) as object) });
    await vi.advanceTimersByTimeAsync(200);
    expect(fail(await p).code).toBe('PARTIAL');
    expect(spawned[0].writes).toEqual(['go']);
  });

  it('partial when the Return write throws; guard stays dirty', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const p = mgr.submit(s.id, 'go');
    spawned[0].throwOnWrite = true;
    await vi.advanceTimersByTimeAsync(200);
    expect(fail(await p).code).toBe('PARTIAL');
    expect(mgr.getInputState(s.id)?.inputDirty).toBe(true);
  });

  it('body write failure is WRITE_FAILED, submitted false', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    spawned[0].throwOnWrite = true;
    expect(fail(await mgr.submit(s.id, 'go'))).toMatchObject({ code: 'WRITE_FAILED', submitted: false });
  });

  it('re-checks readiness inside the queue: agent busy => no write', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    state = 'working';
    expect(fail(await mgr.submit(s.id, 'go')).reason).toBe('not_at_rest');
    expect(spawned[0].writes).toEqual([]);
  });

  it('NOT_FOUND for unknown session', async () => {
    expect(fail(await manager().submit('x', 'go')).code).toBe('NOT_FOUND');
  });
});

describe('per-session write queue', () => {
  it('orders insert, user keystroke and reply behind a running submit', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const sub = mgr.submit(s.id, 'one');
    const ins = mgr.insert(s.id, 'two');
    mgr.write(s.id, 'k');
    mgr.reply(s.id, 'three');
    expect(spawned[0].writes).toEqual(['one']); // nothing interleaves before the Return
    await vi.advanceTimersByTimeAsync(200);
    expect(await sub).toMatchObject({ ok: true });
    // after submit: keystroke and reply/insert run in FIFO order
    await vi.advanceTimersByTimeAsync(1000);
    const w = spawned[0].writes;
    expect(w.slice(0, 2)).toEqual(['one', '\r']);
    expect(w.indexOf('k')).toBeGreaterThan(1);
    // the insert landed first, so the plugin draft is pending and the reply is refused (no approval-free Return)
    expect(w.indexOf('three')).toBe(-1);
    expect(await ins).toMatchObject({ ok: true });
  });

  it('a deferred reply holds the lock across its own Return delay', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    const sub = mgr.submit(s.id, 'one');
    mgr.reply(s.id, 'r');
    mgr.write(s.id, 'k');
    await vi.advanceTimersByTimeAsync(200); // submit done -> reply body written
    await sub;
    expect(spawned[0].writes).toEqual(['one', '\r', 'r']);
    await vi.advanceTimersByTimeAsync(199);
    expect(spawned[0].writes).toEqual(['one', '\r', 'r']); // keystroke waits for the reply Return
    await vi.advanceTimersByTimeAsync(1);
    expect(spawned[0].writes).toEqual(['one', '\r', 'r', '\r', 'k']);
  });

  it('SESSION_BUSY when the wait queue is full or the wait times out', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    mgr.reply(s.id, 'hold'); // holds the lock for 200ms
    const waiters: Array<Promise<unknown>> = [];
    for (let i = 0; i < 32; i++) waiters.push(mgr.insert(s.id, `w${i}`));
    expect(fail(await mgr.insert(s.id, 'overflow')).code).toBe('SESSION_BUSY');
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(waiters);
  });

  it('lock cleans up so later writes are synchronous again', async () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    await mgr.insert(s.id, 'a');
    mgr.write(s.id, 'x');
    expect(spawned[0].writes).toEqual(['a', 'x']);
    expect((mgr as unknown as { writeLocks: Map<string, unknown> }).writeLocks.size).toBe(0);
  });
});

describe('preflightPromptText', () => {
  it('reports without writing', () => {
    const mgr = manager();
    const s = mk(mgr, 'claude');
    expect(mgr.preflightPromptText(s.id, 'ok', 'submit')).toBeNull();
    expect(mgr.preflightPromptText(s.id, '/x', 'submit')?.reason).toBe('leading_char');
    expect(mgr.preflightPromptText('nope', 'ok', 'insert')?.code).toBe('NOT_FOUND');
    expect(spawned[0].writes).toEqual([]);
  });
});

// Deterministic seeded fuzz (fast-check is not a repo dependency). Pool covers
// C0/C1/Cf/tags/line separators/split paste terminators.
describe('fuzz: insert frames never carry stray controls', () => {
  const POOL = [
    'a', 'Z', ' ', '9', 'é', '日', '😀', '\t', '\n', '\r', '\x1b', '\x00', '\x07', '\x7f', '\x85', '\x9b',
    '\u2028', '\u2029', '\u200b', '\u202e', '\ue000', '\u{e0041}', '\ud800', '[201~', '[200~', '\x1b[201~', '\x1b'
  ];
  function rng(seed: number) {
    let t = seed >>> 0;
    return () => {
      t = (t + 0x6d2b79f5) >>> 0;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Violations: a frame the validator let through that holds a bare control. */
  function violations(validator: (t: string, allowNewline: boolean) => unknown, allowNewline: boolean): number {
    const next = rng(861);
    let bad = 0;
    for (let n = 0; n < 4000; n++) {
      const len = 1 + Math.floor(next() * 12);
      let text = 'x';
      for (let i = 0; i < len; i++) text += POOL[Math.floor(next() * POOL.length)];
      if (validator(text, allowNewline) !== null) continue; // rejected: safe
      const inner = allowNewline ? text.replace(/\n/g, '') : text;
      if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\u200b-\u200f\u202a-\u202e\ue000-\uf8ff\ud800-\udfff]/u.test(inner.replace(/\t/g, '')) && !/[\u{10000}-\u{10FFFF}]/u.test(inner)) bad++;
      if (/\x1b|\r/.test(text) || (!allowNewline && text.includes('\n'))) bad++;
      if (/[\u{e0000}-\u{e007f}]/u.test(text)) bad++;
    }
    return bad;
  }
  const real = (t: string, nl: boolean) =>
    validatePromptText(t, { mode: 'insert', allowNewline: nl, clean: false });

  it('real validator: no violations (newline off and on)', () => {
    expect(violations(real, false)).toBe(0);
    expect(violations(real, true)).toBe(0);
  });

  it('mutation check: removing the validator makes the fuzz fail', () => {
    expect(violations(() => null, false)).toBeGreaterThan(0);
    // a half-mutant that forgets Cf/tags/C1 still fails
    const weak = (t: string) => (/[\x00-\x1f]/.test(t.replace(/[\t]/g, '')) ? ({} as object) : null);
    expect(violations(weak, false)).toBeGreaterThan(0);
  });

  it('end to end through PtyManager.insert: only frame markers carry ESC; no CR', async () => {
    const mgr = manager();
    const s = mk(mgr, 'opencode');
    const next = rng(7);
    const start = spawned[0].writes.length;
    let accepted = 0;
    for (let n = 0; n < 300; n++) {
      let text = 'x';
      for (let i = 0; i < 6; i++) text += next() < 0.8 ? 'abc é日😀\t'[Math.floor(next() * 8)] : POOL[Math.floor(next() * POOL.length)];
      const r = await mgr.insert(s.id, text);
      if ((r as { ok: boolean }).ok) accepted++;
    }
    expect(accepted).toBeGreaterThan(0);
    const all = spawned[0].writes.slice(start).join('');
    expect(all).not.toContain('\r');
    // every ESC is part of a start/end marker, and markers alternate cleanly
    expect(all.replace(/\x1b\[20[01]~/g, '')).not.toContain('\x1b');
    const marks = all.match(/\x1b\[20[01]~/g) ?? [];
    marks.forEach((m, i) => expect(m).toBe(i % 2 === 0 ? ESC_START : ESC_END));
  });
});
