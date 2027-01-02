import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, session } from './fixture.mjs';

test('seed changes winners, counts and ordering while the most frequent disabled candidate is excluded', () => {
  const a = fixture(0),
    b = fixture(1);
  assert.deepEqual(a.expected, { simple: '13', join: 'Job6=18', intersect: '7' });
  assert.deepEqual(b.expected, { simple: '14', join: 'Job4=24', intersect: '5' });
  assert.equal(a.schedules[1].enabled, false);
  assert.ok(a.rows.filter((r) => r.scheduleId === '1').length > 18);
  assert.ok(a.rows.every((r) => r.open && r.outcome === 'incomplete'));
  assert.notEqual(a.rows[0].runId, b.rows[0].runId);
});
test('incomplete results, unknown tools and forged scope cannot supply complete evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zh-check-')),
    events = [];
  const s = await session(dir, 'direct', 0, (e) => events.push(e));
  try {
    const call = (tool, args = {}) => s.call({ tool, arguments: args, callId: String(events.length) });
    await call('schedule_runs', { limit: 2 });
    assert.deepEqual(events[0].reads, ['partial']);
    assert.equal((await call('schedule_list', { projectId: 'p' })).success, false);
    assert.equal((await call('unexpected')).success, false);
    assert.equal(events[2].tool, 'unknown');
    await call('schedule_runs', { limit: 100 });
    assert.deepEqual(events[3].reads, ['schedule_runs']);
  } finally {
    await s.resource.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
