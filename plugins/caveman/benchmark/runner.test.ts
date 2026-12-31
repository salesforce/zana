import { expect, it, vi } from 'vitest';
import { runTrials, pairedReport } from './runner.mjs';
import { schedule } from './cases.mjs';
const result = { fresh: 8, output: 2, pass: true, elapsedMs: 3, cost: 5 };
function setup() {
  const driver = vi.fn(async () => ({ ...result, reply: 'private' }));
  const checkpoint = vi.fn(async () => {});
  return {
    driver,
    checkpoint,
    profile: 'test-v1',
    maxTrials: 15,
    deadline: Date.now() + 30000,
    ceiling: 75,
    reserve: 5,
  };
}
it('stops before overspend, checkpoints only counters and resumes unique trials', async () => {
  const params = setup();
  const first = await runTrials({ ...params, ceiling: 5 });
  expect(first.reason).toBe('spend limit');
  expect(params.driver).toHaveBeenCalledTimes(1);
  expect(params.driver.mock.calls[0][0]).not.toHaveProperty('reference');
  expect(params.checkpoint.mock.calls[0][0]).toMatchObject({ state: 'started' });
  expect(JSON.stringify(first)).not.toContain('private');
  const rest = await runTrials({ ...params, history: first.rows });
  expect(rest.reason).toBe('complete');
  expect(rest.spent).toBe(75);
  expect(params.driver).toHaveBeenCalledTimes(15);
  expect(rest.report.versusVanilla).toBe(0);
  await expect(runTrials({ ...params, history: first.rows, profile: 'other' })).rejects.toThrow('mismatched');
});
it('refuses unsafe inputs and halts on incomplete trial or timeout', async () => {
  const params = setup();
  await expect(runTrials({ ...params, reserve: 0 })).rejects.toThrow();
  await expect(runTrials({ ...params, deadline: 0 })).resolves.toMatchObject({ reason: 'time limit' });
  await expect(runTrials({ ...params, maxTrials: 0 })).resolves.toMatchObject({ reason: 'trial limit' });
  await expect(runTrials({ ...params, driver: async () => ({ ...result, cost: 6 }) })).rejects.toThrow(
    'reservation',
  );
  const entry = params.checkpoint.mock.calls[0][0];
  await expect(runTrials({ ...params, history: [entry] })).rejects.toThrow('incomplete');
  await expect(
    runTrials({ ...params, deadline: Date.now() + 25, driver: async () => new Promise(() => {}) }),
  ).rejects.toThrow(/timed out|Deadline/);
});
it('keeps trial groups paired and suppresses estimates with no successes', () => {
  const rows = schedule().map(({ id, arm }) => ({ id, ...result, fresh: arm === 'balanced' ? 3 : 8 }));
  expect(pairedReport(rows).intervals).toEqual({ vanilla: [0.5, 0.5], concise: [0.5, 0.5] });
  expect(pairedReport(rows.map((row) => ({ ...row, pass: false }))).intervals.vanilla).toBeNull();
});
it('runs the offline confirmation schedule, restores checkpoints and removes every fixture', async () => {
  const { rehearse } = await import('./rehearsal.mjs');
  expect(await rehearse(false)).toEqual({
    staged: 270,
    resumed: 3,
    verified: 270,
    modelCalls: 0,
    spend: 0,
    caseReports: 30,
  });
});
it('refuses budget drift and strips extra fields when reading history', async () => {
  const params = setup();
  const { rows } = await runTrials({ ...params, maxTrials: 1 });
  const history = [{ ...rows[0], secret: 'never export' }];
  await expect(runTrials({ ...params, history, ceiling: 3 })).rejects.toThrow('limits');
  const resumed = await runTrials({ ...params, history, maxTrials: 1 });
  expect(resumed.rows[0]).not.toHaveProperty('secret');
  for (const bad of [{ cached: -3 }, { attempts: 0 }])
    await expect(runTrials({ ...params, driver: async () => ({ ...result, ...bad }) })).rejects.toThrow(
      'Invalid usage',
    );
});
it('reports case totals for a single provider profile and includes failed attempts', () => {
  const rows = schedule().map(({ id }) => ({
    id,
    ...result,
    profile: 'codex-pinned',
    cached: 2,
    attempts: 1,
  }));
  rows[0].pass = false;
  rows[0].attempts = 2;
  const report = pairedReport(rows);
  expect(report.byCase['debug-1'].vanilla).toMatchObject({
    fresh: 24,
    output: 6,
    cached: 6,
    attempts: 4,
    successes: 2,
    perSuccess: 15,
  });
  rows[1].profile = 'other';
  expect(() => pairedReport(rows)).toThrow('Mixed provider');
});
