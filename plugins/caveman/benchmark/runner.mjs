import { arms, cases, schedule, score } from './cases.mjs';

// A driver must enforce the supplied per-run ceiling and abort signal inside
// its own isolated environment. It receives no answer keys or reference source.
export async function runTrials({
  smoke = true,
  driver,
  checkpoint,
  history = [],
  maxTrials = 0,
  deadline = 0,
  ceiling = 0,
  reserve = 0,
  profile,
}) {
  const plan = schedule(smoke);
  if (
    typeof profile !== 'string' ||
    !profile.trim() ||
    profile.length > 256 ||
    typeof driver !== 'function' ||
    typeof checkpoint !== 'function' ||
    ![maxTrials, deadline, ceiling, reserve].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    !reserve
  )
    throw Error('A pinned profile and positive trial reservation are required');
  const rows = [];
  let spent = 0;
  for (const entry of history) {
    if (entry.profile !== profile || entry.id !== plan[rows.length]?.id || entry.state !== 'complete')
      throw Error('Resolve incomplete or mismatched trial before resuming');
    if (rows.length >= maxTrials || entry.cost > ceiling - spent)
      throw Error('History exceeds the current limits');
    rows.push(completed(entry, entry.id, profile, reserve));
    spent += entry.cost;
  }
  for (const trial of plan.slice(rows.length)) {
    const time = Math.min(deadline - Date.now(), trial.timeoutSeconds * 1000);
    const reason =
      rows.length >= maxTrials
        ? 'trial limit'
        : time <= 0
          ? 'time limit'
          : reserve > ceiling - spent
            ? 'spend limit'
            : null;
    if (reason) return { rows, spent, reason };
    const { files, prompt } = cases.find((c) => c.id === trial.caseId);
    const start = { id: trial.id, profile, state: 'started', reserve };
    // A crash after starting a billed trial leaves a durable unresolved record.
    await checkpoint(start);
    const remaining = Math.min(time, deadline - Date.now());
    if (remaining <= 0) throw Error('Deadline before dispatch');
    const controller = new AbortController();
    let timer;
    let row;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(Error('Trial timed out'));
          controller.abort();
        }, remaining);
      });
      const result = await Promise.race([
        driver({
          id: trial.id,
          arm: trial.arm,
          files: { ...files },
          prompt,
          signal: controller.signal,
          reserve,
        }),
        timeout,
      ]);
      row = completed(result, trial.id, profile, reserve);
    } finally {
      clearTimeout(timer);
    }
    await checkpoint(row);
    spent += row.cost;
    rows.push(row);
  }
  return { rows, spent, reason: 'complete', report: smoke ? score(rows, true) : pairedReport(rows) };
}
function completed(row, id, profile, reserve) {
  if (
    typeof row?.pass !== 'boolean' ||
    ![row.fresh, row.output, row.elapsedMs, row.cost].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    (row.cached != null && (!Number.isSafeInteger(row.cached) || row.cached < 0)) ||
    (row.attempts !== undefined && (!Number.isSafeInteger(row.attempts) || row.attempts < 1)) ||
    row.cost > reserve
  )
    throw Error('Invalid usage or trial exceeded reservation');
  const { fresh, output, pass, elapsedMs, cost, cached = null, attempts = 1 } = row;
  return { id, profile, state: 'complete', fresh, output, pass, elapsedMs, cost, cached, attempts };
}

// Keep every repetition and arm of a case together when resampling.
// Five smoke cases are diagnostics only. Do not extrapolate an interval.
export function pairedReport(rows) {
  if (new Set(rows.map((r) => r.profile)).size !== 1) throw Error('Mixed provider profiles');
  const summary = score(rows);
  const data = new Map(rows.map((row) => [row.id, row]));
  const blocks = new Map(cases.map((c) => [c.id, []]));
  for (const slot of schedule()) blocks.get(slot.caseId).push({ ...data.get(slot.id), arm: slot.arm });
  const paired = [...blocks.values()];
  let seed = 9227;
  const pick = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return paired[Math.floor((seed / 4294967296) * paired.length)];
  };
  const draws = { vanilla: [], concise: [] };
  for (let i = 0; i < 2000; i++) {
    const sums = Object.fromEntries(arms.map((arm) => [arm, { tokens: 0, passed: 0 }]));
    for (let j = 0; j < paired.length; j++)
      for (const row of pick()) {
        const s = sums[row.arm];
        s.tokens += row.fresh + row.output;
        s.passed += Number(row.pass);
      }
    for (const [name, values] of Object.entries(draws)) {
      const base = sums[name],
        candidate = sums.balanced;
      if (base.passed && candidate.passed && base.tokens)
        values.push(1 - candidate.tokens / candidate.passed / (base.tokens / base.passed));
    }
  }
  const intervals = Object.fromEntries(
    Object.entries(draws).map(([name, values]) => {
      values.sort((a, b) => a - b);
      return [name, values.length === 2000 ? [values[49], values[1949]] : null];
    }),
  );
  const byCase = Object.fromEntries(
    [...blocks].map(([id, block]) => [
      id,
      Object.fromEntries(
        arms.map((arm) => {
          const group = block.filter((r) => r.arm === arm);
          const sum = (key) => group.reduce((n, row) => n + row[key], 0);
          const successes = group.filter((row) => row.pass).length;
          return [
            arm,
            {
              successes,
              fresh: sum('fresh'),
              output: sum('output'),
              elapsedMs: sum('elapsedMs'),
              cached: group.every((r) => r.cached != null) ? sum('cached') : null,
              attempts: group.reduce((n, r) => n + (r.attempts ?? 1), 0),
              perSuccess: successes ? (sum('fresh') + sum('output')) / successes : null,
            },
          ];
        }),
      ),
    ]),
  );
  return { ...summary, intervals, profile: rows[0].profile, byCase };
}
