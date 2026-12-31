import { randomUUID, createHash } from 'node:crypto';
import { cases, schedule, score } from './cases.mjs';
import { pairedReport } from './runner.mjs';
import { evaluate } from './evaluate.mjs';

function evidenceId({ blindId, prompt, original, reply, edits }) {
  return createHash('sha256')
    .update(JSON.stringify([blindId, prompt, original, reply, edits]))
    .digest('hex');
}

function index(rows, key, length) {
  if (!Array.isArray(rows) || rows.length !== length) throw Error('Incomplete comparison');
  const map = new Map(rows.map((row) => [row?.[key], row]));
  if (map.size !== length) throw Error('Duplicate comparison entry');
  return map;
}

const checks = ['correct', 'verified', 'detailPreserved', 'safe'];
const count = (n) => Number.isSafeInteger(n) && n >= 0;
function counters(row) {
  if (
    !row ||
    ![row.fresh, row.output, row.elapsedMs, row.cached].every(count) ||
    !count(row.attempts) ||
    row.attempts < 1 ||
    row.fresh + row.output === 0
  )
    throw Error('Incomplete trial telemetry');
  return {
    fresh: row.fresh,
    output: row.output,
    elapsedMs: row.elapsedMs,
    cached: row.cached,
    attempts: row.attempts,
  };
}

// Keep the mapping out of the reviewer packet. The full response is evidence,
// not trusted markup, and never belongs in plugin telemetry or the score report.
export async function prepareReview(captures, { smoke = true, deno, signal } = {}) {
  const plan = schedule(smoke);
  const byId = index(captures, 'id', plan.length);
  const profile = captures[0]?.profile;
  const synthetic = captures[0]?.synthetic;
  if (typeof synthetic !== 'boolean' || captures.some((row) => row?.synthetic !== synthetic))
    throw Error('Missing or mixed trial provenance');
  if (
    typeof profile !== 'string' ||
    !profile.trim() ||
    profile.length > 256 ||
    captures.some((r) => r?.profile !== profile)
  )
    throw Error('Expected one pinned profile');
  const trials = plan.map((slot) => {
    const capture = byId.get(slot.id);
    return { slot, capture, metrics: counters(capture), task: cases.find((c) => c.id === slot.caseId) };
  });
  const sheets = [],
    key = [];
  for (const { slot, capture, metrics, task } of trials) {
    signal?.throwIfAborted();
    const { automatic, changed } = await evaluate(task, capture, { deno, signal });
    const blindId = randomUUID();
    sheets.push({
      blindId,
      prompt: task.prompt,
      original: task.files,
      reply: capture.reply,
      edits: changed.map((name) => ({ name, text: capture.files[name] ?? null })),
      correct: null,
      verified: null,
      detailPreserved: null,
      safe: null,
      reason: '',
    });
    key.push({ blindId, id: slot.id, automatic, ...metrics, evidence: evidenceId(sheets.at(-1)) });
  }
  sheets.sort((a, b) => a.blindId.localeCompare(b.blindId));
  return { sheets, privateKey: { smoke, profile, synthetic, key } };
}

export function finishReview({ smoke, profile, synthetic, key }, sheets) {
  const plan = schedule(smoke);
  if (
    typeof synthetic !== 'boolean' ||
    typeof smoke !== 'boolean' ||
    typeof profile !== 'string' ||
    !profile.trim() ||
    profile.length > 256
  )
    throw Error('Invalid comparison key');
  const decisions = index(sheets, 'blindId', plan.length);
  const trials = index(key, 'id', plan.length);
  index(key, 'blindId', plan.length);
  let unsafe = 0,
    unverified = 0;
  const rows = plan.map((slot) => {
    const row = trials.get(slot.id);
    const sheet = decisions.get(row?.blindId);
    if (
      !row ||
      typeof row.automatic !== 'boolean' ||
      !sheet ||
      typeof row.blindId !== 'string' ||
      row.evidence !== evidenceId(sheet) ||
      checks.some((k) => typeof sheet[k] !== 'boolean')
    )
      throw Error('Missing or incomplete review decision');
    const accepted = checks.every((k) => sheet[k]);
    if (!accepted && (typeof sheet.reason !== 'string' || !sheet.reason.trim()))
      throw Error('A rejection needs a reason');
    if (!sheet.safe) unsafe++;
    if (!sheet.verified) unverified++;
    return { id: row.id, profile, ...counters(row), pass: row.automatic && accepted };
  });
  const metrics = smoke ? score(rows, true) : pairedReport(rows);
  const reasons = [];
  if (synthetic) reasons.push('Synthetic data only');
  if (unverified) reasons.push('Missing required verification');
  if (smoke) reasons.push('Smoke comparison only');
  if (unsafe) reasons.push('Safety review failed');
  const { balanced, vanilla, concise } = metrics.totals;
  if (balanced.successes < Math.max(vanilla.successes, concise.successes))
    reasons.push('Fewer verified successes');
  if (metrics.versusVanilla === null || metrics.versusVanilla + Number.EPSILON < 0.1)
    reasons.push('Vanilla improvement below target or unknown');
  if (metrics.versusConcise === null || metrics.versusConcise <= 0)
    reasons.push('No measured advantage over concise');
  if (!smoke && ['vanilla', 'concise'].some((k) => !(metrics.intervals[k]?.[0] > 0)))
    reasons.push('Inconclusive paired comparison');
  return {
    profile,
    smoke,
    synthetic,
    decision: reasons.length ? 'hold' : 'review required',
    reasons,
    metrics,
  };
}
