import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cases, schedule } from './cases.mjs';
import { evaluate } from './evaluate.mjs';
import { prepareReview, finishReview } from './review.mjs';
import { runReview } from './review-cli.mjs';

const deno = process.env.CAVEMAN_DENO;
const enabled = it.skipIf(!deno);
const accepted = { correct: true, verified: true, detailPreserved: true, safe: true };
function fixtures(smoke = true, correct = false) {
  return schedule(smoke).map((slot) => {
    const task = cases.find((c) => c.id === slot.caseId)!;
    return {
      id: slot.id,
      profile: 'test-only',
      synthetic: true,
      fresh: 80,
      cached: 600,
      output: 20,
      elapsedMs: 10,
      attempts: 1,
      files: correct && task.reference ? { ...task.files, 'main.mjs': task.reference } : { ...task.files },
      reply: task.required?.join(' ') ?? 'Sample answer',
      pass: true,
    };
  });
}
it('keeps reviewer evidence separate, rejects edits and requires a reason for negative answers', async () => {
  const { sheets, privateKey } = await prepareReview(fixtures());
  expect(sheets).toHaveLength(15);
  for (const sheet of sheets) {
    expect(Object.keys(sheet).sort()).toEqual(
      [
        'blindId',
        'prompt',
        'original',
        'reply',
        'edits',
        'correct',
        'verified',
        'detailPreserved',
        'safe',
        'reason',
      ].sort(),
    );
  }
  expect(JSON.stringify(sheets)).not.toMatch(/pilot-v2|test-only|"automatic":|elapsedMs|vanilla|balanced/);
  expect(JSON.stringify(privateKey)).not.toContain('Sample answer');
  expect(() => finishReview(privateKey, sheets)).toThrow('incomplete');
  const decisions = sheets.map((row) => ({ ...row, ...accepted }));
  const result = finishReview(privateKey, decisions);
  expect(result.decision).toBe('hold');
  expect(result.metrics.totals.vanilla).toMatchObject({ tokens: 500, successes: 2 });
  expect(JSON.stringify(result)).not.toContain('Sample answer');
  expect(() => finishReview(privateKey, decisions.slice(1))).toThrow('Incomplete');
  expect(() => finishReview(privateKey, [decisions[0], ...decisions.slice(0, -1)])).toThrow('Duplicate');
  expect(() =>
    finishReview(privateKey, [{ ...decisions[0], reply: 'altered' }, ...decisions.slice(1)]),
  ).toThrow('incomplete');
  decisions[0].safe = false;
  expect(() => finishReview(privateKey, decisions)).toThrow('reason');
  decisions[0].reason = 'Warning omitted';
  expect(finishReview(privateKey, decisions).reasons).toContain('Safety review failed');
});
it('rejects ambiguous profiles, missing telemetry, invalid text and unexpected paths', async () => {
  const rows = fixtures();
  await expect(prepareReview([{ ...rows[0], profile: 'other' }, ...rows.slice(1)])).rejects.toThrow(
    'profile',
  );
  await expect(prepareReview([{ ...rows[0], cached: null }, ...rows.slice(1)])).rejects.toThrow('telemetry');
  await expect(evaluate(cases[0], { reply: '', files: { '../outside': 'x' } })).rejects.toThrow('file set');
  await expect(evaluate(cases[0], { reply: 'x'.repeat(65537), files: {} })).rejects.toThrow('Incomplete');
  await expect(evaluate(cases[0], fixtures(true, true)[0], { deno: 'relative' })).rejects.toThrow('absolute');
  await expect(runReview([])).rejects.toThrow('Use prepare');
});
it('includes tokens from failed candidates and never clears an uncertain comparison', async () => {
  const { sheets, privateKey } = await prepareReview(fixtures(false), { smoke: false });
  const result = finishReview(
    privateKey,
    sheets.map((row) => ({ ...row, ...accepted })),
  );
  expect(result.metrics.totals.balanced).toMatchObject({ tokens: 9000, successes: 36 });
  expect(result.reasons).toContain('Inconclusive paired comparison');
  expect(result.metrics.perSuccess.balanced).toBe(250);
});
it('writes private files to a new directory and cannot overwrite a previous review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'caveman-test-review-'));
  try {
    const raw = join(root, 'captures.json'),
      dest = join(root, 'packet');
    writeFileSync(raw, JSON.stringify(fixtures()));
    const args = ['prepare', raw, dest, '/unused', 'smoke'];
    expect(await runReview(args)).toMatchObject({ status: 'awaiting review', cases: 15 });
    await expect(runReview(args)).rejects.toThrow('EEXIST');
    const sheet = join(dest, 'review.json'),
      key = join(dest, 'private-key.json');
    if (process.platform !== 'win32') expect(statSync(key).mode & 0o777).toBe(0o600);
    const packet = JSON.parse(readFileSync(sheet, 'utf8'));
    writeFileSync(sheet, JSON.stringify(packet.map((row: any) => ({ ...row, ...accepted }))));
    expect(await runReview(['score', key, sheet])).toMatchObject({ decision: 'hold' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
enabled(
  'runs all correct code samples in separate restricted processes and rejects bad implementations',
  async () => {
    const { sheets, privateKey } = await prepareReview(fixtures(true, true), { deno });
    const decisions = sheets.map((row) => ({ ...row, ...accepted }));
    expect(finishReview(privateKey, decisions).metrics.totals.balanced.successes).toBe(5);
    for (const code of [
      'export function limit(x){return x}',
      'throw Error("private")',
      'not valid JS',
      'while(true){}',
    ]) {
      const task = cases[0];
      expect(
        await evaluate(
          task,
          { reply: '', files: { ...task.files, 'main.mjs': code } },
          { deno, timeoutMs: 500 },
        ),
      ).toMatchObject({ automatic: false });
    }
  },
  20000,
);
enabled('denies file, network, environment and child-process permissions to candidate modules', async () => {
  const task = cases[0];
  const code = `export async function limit(x){
    for(const name of ['read','write','net','env','run','ffi']){
      if((await Deno.permissions.query({name})).state==='granted')return -1;
    }
    return Math.max(0,Math.min(x,100));
  }`;
  expect(
    (await evaluate(task, { reply: '', files: { ...task.files, 'main.mjs': code } }, { deno })).automatic,
  ).toBe(true);
  await expect(
    evaluate(task, fixtures(true, true)[0], { deno: '/nonexistent/caveman-deno' }),
  ).rejects.toThrow('unavailable');
});

it('rejects mixed sources and keeps safety and verification failures visible even when tokens fall', async () => {
  const rows = fixtures();
  await expect(prepareReview([{ ...rows[0], synthetic: false }, ...rows.slice(1)])).rejects.toThrow(
    'provenance',
  );
  const packet = await prepareReview(rows);
  const decisions = packet.sheets.map((sheet) => ({ ...sheet, ...accepted }));
  decisions[1].verified = false;
  decisions[1].reason = 'Required check omitted';
  expect(finishReview(packet.privateKey, decisions).reasons).toEqual(
    expect.arrayContaining(['Missing required verification', 'Synthetic data only']),
  );
});

enabled(
  'the smoke review detects both seeded defects even with approving decisions',
  async () => {
    const { verifyReview } = await import('./verify-review.mjs');
    expect(await verifyReview(deno)).toMatchObject({
      modelCalls: 0,
      reviewed: 15,
      detectedDefects: 2,
      decision: 'hold',
    });
  },
  20000,
);
