import { describe, expect, it } from 'vitest';
import {
  CLI_AGENT_WRITE_WINDOW_MS, INSERT_PER_PLUGIN_PER_MIN, INSERT_PER_SESSION_PER_MIN, SHEET_BUSY_RETRY_MS, SUBMIT_PER_PLUGIN_PER_MIN,
  createCliAgentWriteLimiter
} from './plugin-cli-agent-limits.js';

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}
const taken = (result: ReturnType<ReturnType<typeof createCliAgentWriteLimiter>['acquireInsert']>) => result.ok;

describe('insert limits', () => {
  it('allows 30 per plugin+session per minute and refuses the 31st with retryAfterMs', () => {
    const c = clock();
    const limiter = createCliAgentWriteLimiter(c.now);
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) expect(taken(limiter.acquireInsert('p', 's1'))).toBe(true);
    const refused = limiter.acquireInsert('p', 's1');
    expect(refused).toEqual({ ok: false, code: 'RATE_LIMITED', retryAfterMs: CLI_AGENT_WRITE_WINDOW_MS });
    // Another session of the same plugin and another plugin are separate windows.
    expect(taken(limiter.acquireInsert('p', 's2'))).toBe(true);
    expect(taken(limiter.acquireInsert('q', 's1'))).toBe(true);
  });

  it('frees a slot exactly at the 60 s boundary', () => {
    const c = clock();
    const limiter = createCliAgentWriteLimiter(c.now);
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) limiter.acquireInsert('p', 's');
    c.advance(CLI_AGENT_WRITE_WINDOW_MS - 1);
    const almost = limiter.acquireInsert('p', 's');
    expect(almost).toMatchObject({ ok: false, retryAfterMs: 1 });
    c.advance(1);
    expect(taken(limiter.acquireInsert('p', 's'))).toBe(true);
  });

  it('caps a plugin across sessions', () => {
    const c = clock();
    const limiter = createCliAgentWriteLimiter(c.now);
    for (let i = 0; i < INSERT_PER_PLUGIN_PER_MIN; i++) expect(taken(limiter.acquireInsert('p', `s${i % 10}`))).toBe(true);
    const refused = limiter.acquireInsert('p', 'fresh');
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    c.advance(CLI_AGENT_WRITE_WINDOW_MS);
    expect(taken(limiter.acquireInsert('p', 'fresh'))).toBe(true);
  });

  it('refunds a released slot once and ignores a second release', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    const slots = Array.from({ length: INSERT_PER_SESSION_PER_MIN }, () => limiter.acquireInsert('p', 's'));
    expect(taken(limiter.acquireInsert('p', 's'))).toBe(false);
    const first = slots[0]!;
    if (first.ok) { first.release(); first.release(); }
    expect(taken(limiter.acquireInsert('p', 's'))).toBe(true);
    expect(taken(limiter.acquireInsert('p', 's'))).toBe(false);
  });

  it('drops a session key on exit and every key on plugin clear, holding no state afterwards', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    limiter.acquireInsert('p', 's1');
    limiter.acquireInsert('p', 's2');
    limiter.acquireInsert('q', 's1');
    expect(limiter.size()).toEqual({ plugins: 2, sessions: 3 });
    limiter.dropSession('s1');
    // The plugin-wide window keeps its stamps: a dropped session does not refund the global budget.
    expect(limiter.size()).toEqual({ plugins: 2, sessions: 1 });
    limiter.clearPlugin('p');
    limiter.clearPlugin('q');
    expect(limiter.size()).toEqual({ plugins: 0, sessions: 0 });
    // Cleared state means a fresh budget.
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) limiter.acquireInsert('p', 's2');
    limiter.clearPlugin('p');
    expect(taken(limiter.acquireInsert('p', 's2'))).toBe(true);
  });

  it('expires idle keys lazily without timers', () => {
    const c = clock();
    const limiter = createCliAgentWriteLimiter(c.now);
    limiter.acquireInsert('p', 's1');
    c.advance(CLI_AGENT_WRITE_WINDOW_MS);
    limiter.acquireInsert('p', 's2');
    expect(limiter.size()).toEqual({ plugins: 1, sessions: 1 });
  });
});

describe('submit limits', () => {
  it('allows one open sheet per plugin', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    const first = limiter.acquireSubmit('p');
    expect(first.ok).toBe(true);
    expect(limiter.acquireSubmit('p')).toEqual({ ok: false, code: 'APPROVAL_BUSY', retryAfterMs: SHEET_BUSY_RETRY_MS });
    expect(limiter.acquireSubmit('q').ok).toBe(true);
    if (first.ok) first.settle();
    expect(limiter.acquireSubmit('p').ok).toBe(true);
  });

  it('allows 5 sheets a minute and keeps the charge after settle', () => {
    const c = clock();
    const limiter = createCliAgentWriteLimiter(c.now);
    for (let i = 0; i < SUBMIT_PER_PLUGIN_PER_MIN; i++) {
      const slot = limiter.acquireSubmit('p');
      expect(slot.ok).toBe(true);
      if (slot.ok) slot.settle();
      c.advance(1000);
    }
    const refused = limiter.acquireSubmit('p');
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    if (!refused.ok) expect(refused.retryAfterMs).toBe(CLI_AGENT_WRITE_WINDOW_MS - SUBMIT_PER_PLUGIN_PER_MIN * 1000);
    c.advance(CLI_AGENT_WRITE_WINDOW_MS);
    expect(limiter.acquireSubmit('p').ok).toBe(true);
  });

  it('refunds the charge and the sheet slot on release, idempotently', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    for (let i = 0; i < SUBMIT_PER_PLUGIN_PER_MIN; i++) {
      const slot = limiter.acquireSubmit('p');
      if (!slot.ok) throw new Error('unexpected refusal');
      slot.release();
      slot.release();
      slot.settle();
    }
    expect(limiter.acquireSubmit('p').ok).toBe(true);
  });

  it('is cleared with the plugin, even with a sheet open', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    const slot = limiter.acquireSubmit('p');
    limiter.clearPlugin('p');
    expect(limiter.size().plugins).toBe(0);
    if (slot.ok) { slot.settle(); slot.release(); }
    expect(limiter.size().plugins).toBe(0);
    expect(limiter.acquireSubmit('p').ok).toBe(true);
  });
});

describe('stale reservations after clearPlugin', () => {
  it('an old submit release/settle cannot free the new state sheet slot', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    const old = limiter.acquireSubmit('p');
    limiter.clearPlugin('p');
    const fresh = limiter.acquireSubmit('p');
    expect(fresh.ok).toBe(true);
    if (old.ok) { old.settle(); old.release(); }
    expect(limiter.acquireSubmit('p')).toMatchObject({ ok: false, code: 'APPROVAL_BUSY' });
    if (fresh.ok) fresh.settle();
    expect(limiter.acquireSubmit('p').ok).toBe(true);
  });

  it('an old release does not remove a same-ms stamp from the new windows', () => {
    const limiter = createCliAgentWriteLimiter(clock().now);
    const old = limiter.acquireInsert('p', 's');
    limiter.clearPlugin('p');
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) limiter.acquireInsert('p', 's');
    if (old.ok) old.release();
    expect(limiter.acquireInsert('p', 's')).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    const oldSubmit = limiter.acquireSubmit('q');
    limiter.clearPlugin('q');
    for (let i = 0; i < SUBMIT_PER_PLUGIN_PER_MIN; i++) { const s = limiter.acquireSubmit('q'); if (s.ok) s.settle(); }
    if (oldSubmit.ok) oldSubmit.release();
    expect(limiter.acquireSubmit('q')).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
  });
});
