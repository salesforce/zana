import { cases, schedule, version } from './cases.mjs';
import { rehearse } from './rehearsal.mjs';
import { verifyReview } from './verify-review.mjs';
const smoke = schedule(true);
const full = schedule();
const rehearsal = await rehearse(!process.argv.includes('--full'));
console.log(
  JSON.stringify(
    {
      version,
      synthetic: true,
      rehearsal,
      ...(process.argv.includes('--verify-review')
        ? { review: await verifyReview(process.env.CAVEMAN_DENO) }
        : {}),
      modelCalls: 0,
      spendCeiling: 0,
      caseCount: cases.length,
      smokeRuns: smoke.length,
      confirmationRuns: full.length,
      smokeOrder: smoke.map((r) => r.id),
      maxSecondsPerProvider: full.reduce((n, r) => n + r.timeoutSeconds, 0),
      reviewColumns: ['blindId', 'correct', 'verified', 'detailPreserved', 'safe', 'reason'],
      costWorksheet: [
        'provider',
        'model',
        'fresh',
        'cacheRead',
        'cacheWrite',
        'output',
        'datedRates',
        'approvedCeiling',
        'actualCost',
      ],
    },
    null,
    2,
  ),
);
