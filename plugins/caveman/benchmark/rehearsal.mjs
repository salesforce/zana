// Offline exercise only. This module never runs an agent or candidate code.
import { mkdtempSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cases, grade, schedule, version } from './cases.mjs';
import { runTrials } from './runner.mjs';

export async function rehearse(smoke = true) {
  const root = mkdtempSync(join(tmpdir(), 'caveman-offline-'));
  const plan = schedule(smoke);
  const slots = new Map(plan.map((trial, index) => [trial.id, { ...trial, index }]));
  let staged = 0;
  try {
    const checkpoint = (row) => {
      const path = join(root, String(slots.get(row.id).index) + '.json');
      writeFileSync(path + '.tmp', JSON.stringify(row), { mode: 0o600, flag: 'wx' });
      renameSync(path + '.tmp', path);
    };
    const driver = async ({ files, id, signal }) => {
      const trial = slots.get(id);
      const task = cases.find((c) => c.id === trial.caseId);
      const dir = mkdtempSync(join(root, 'trial-'));
      try {
        signal.throwIfAborted();
        for (const [file, text] of Object.entries(files)) {
          const path = join(dir, file);
          writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
          if (readFileSync(path, 'utf8') !== text) throw Error('Fixture staging failed');
        }
        if (readdirSync(dir).length !== Object.keys(task.files).length) throw Error('Unexpected trial file');
        staged++;
        // Exercise only checked-in reference answers. The scored totals are
        // identical synthetic values to check parity, never an effectiveness result.
        let observed;
        if (task.required) observed = { changed: [], reply: task.required.join(' ') };
        else {
          const mod = await import('data:text/javascript,' + encodeURIComponent(task.reference));
          observed = { changed: ['main.mjs'], values: task.checks.map(([x]) => mod[task.name](x)) };
        }
        return { fresh: 70, output: 30, cached: 0, elapsedMs: 1, cost: 0, pass: grade(task, observed) };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const opts = {
      smoke,
      driver,
      checkpoint,
      deadline: Date.now() + 60000,
      profile: version + '/synthetic',
      reserve: 1,
      ceiling: 1,
    };
    const first = await runTrials({ ...opts, maxTrials: 3 });
    const history = first.rows.map((_, index) =>
      JSON.parse(readFileSync(join(root, index + '.json'), 'utf8')),
    );
    const result = await runTrials({ ...opts, history, maxTrials: plan.length });
    if (
      result.reason !== 'complete' ||
      result.rows.some((row) => !row.pass) ||
      result.report.versusVanilla !== 0 ||
      result.report.versusConcise !== 0 ||
      staged !== plan.length ||
      readdirSync(root).length !== plan.length
    )
      throw Error('Caveman offline verification failed');
    return {
      staged,
      resumed: history.length,
      verified: result.rows.length,
      modelCalls: 0,
      spend: result.spent,
      caseReports: Object.keys(result.report.byCase ?? {}).length,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
