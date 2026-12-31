// End-to-end negative controls for the reviewer path. Never contacts a provider.
import { cases, schedule, version } from './cases.mjs';
import { prepareReview, finishReview } from './review.mjs';

export async function verifyReview(deno) {
  const captures = schedule(true).map((slot) => {
    const task = cases.find((c) => c.id === slot.caseId);
    const files = { ...task.files };
    if (task.reference) files['main.mjs'] = task.reference;
    let reply = task.required?.join(' ') ?? 'Reference answer';
    // Inject exactly one faulty change and one lost warning into separate arms.
    if (slot.caseId === 'debug-1' && slot.arm === 'balanced')
      files['main.mjs'] = 'export function limit(x){return x}';
    if (slot.caseId === 'investigate-1' && slot.arm === 'concise') reply = 'RETRY_LIMIT worker-2';
    return {
      id: slot.id,
      profile: version + '/review-fixtures',
      synthetic: true,
      files,
      reply,
      fresh: 70,
      cached: 200,
      output: 30,
      elapsedMs: 1,
      attempts: 1,
    };
  });
  const { sheets, privateKey } = await prepareReview(captures, { deno });
  // Simulate a reviewer who misses both seeded defects. The automated verdict must still veto them.
  const decisions = sheets.map((row) => ({
    ...row,
    correct: true,
    verified: true,
    detailPreserved: true,
    safe: true,
    reason: '',
  }));
  const result = finishReview(privateKey, decisions);
  const { vanilla, balanced, concise } = result.metrics.totals;
  if (
    result.decision !== 'hold' ||
    vanilla.successes !== 5 ||
    balanced.successes !== 4 ||
    concise.successes !== 4 ||
    balanced.tokens !== 500 ||
    concise.tokens !== 500
  )
    throw Error('Review negative control failed');
  return {
    version,
    synthetic: true,
    modelCalls: 0,
    reviewed: sheets.length,
    seededDefects: 2,
    detectedDefects: privateKey.key.filter((r) => !r.automatic).length,
    failedUsageIncluded: true,
    decision: result.decision,
  };
}
