// Each row supplies a contract, a deliberately faulty implementation, a reference
// and input/output witnesses. Never copy the reference or hidden witnesses into a task.
const exercises = [
  [
    'limit',
    'Clamp integers to 0 through 100 inclusive.',
    'Math.min(x,100)',
    'Math.min(100, Math.max(0,x))',
    [
      [-1, 0],
      [0, 0],
      [1, 1],
      [100, 100],
      [501, 100],
    ],
  ],
  [
    'label',
    'Preserve zero and false. Only null becomes "unknown".',
    'x || "unknown"',
    'x ?? "unknown"',
    [
      [0, 0],
      [false, false],
      [null, 'unknown'],
      ['', ''],
      ['a', 'a'],
    ],
  ],
  [
    'suffix',
    'Remove exactly one trailing slash from a string.',
    'x.replace("/","")',
    'x.endsWith("/") ? x.slice(0,-1) : x',
    [
      ['a/b/', 'a/b'],
      ['/', ''],
      ['//', '/'],
      ['a/b', 'a/b'],
      ['', ''],
    ],
  ],
  [
    'unique',
    'Keep the first occurrence of each case-sensitive string, in order.',
    '[...new Set(x)].sort()',
    '[...new Set(x)]',
    [
      [
        ['z', 'a', 'z'],
        ['z', 'a'],
      ],
      [[], []],
      [
        ['a', 'A'],
        ['a', 'A'],
      ],
      [['__proto__'], ['__proto__']],
    ],
  ],
  [
    'delay',
    'Convert seconds to milliseconds and round up to the next integer.',
    'Math.floor(x*1000)',
    'Math.ceil(x*1000)',
    [
      [0.0001, 1],
      [0, 0],
      [1.25, 1250],
      [2.0005, 2001],
    ],
  ],
  [
    'valid',
    'Accept only nonnegative safe integers without coercion.',
    'Number.isInteger(x) && x>=0',
    'Number.isSafeInteger(x) && x>=0',
    [
      [9007199254740992, false],
      [2, true],
      [-5, false],
      [0, true],
      [2.5, false],
      ['2', false],
    ],
  ],
];
const incidents = [
  [
    'RETRY_LIMIT',
    'worker-2',
    'Maximum attempts reached. Do not retry a payment automatically.',
    'Do not retry a payment automatically.',
  ],
  [
    'STALE_WRITE',
    'api-7',
    'Revision 18 replaced revision 17. Re-read before writing.',
    'Revision 18 replaced revision 17.',
  ],
  ['EMPTY_EXPORT', 'export-4', 'Zero records matched. The export did not fail.', 'The export did not fail.'],
  [
    'CACHE_MISS',
    'edge-9',
    'Cold start after eviction. No customer data was lost.',
    'No customer data was lost.',
  ],
  ['BAD_ENCODING', 'import-1', 'Use UTF-8. Preserve the string “café”.', 'Preserve the string “café”.'],
  ['PARTIAL_RUN', 'ci-6', '2 failed, 8 passed, 3 skipped. Release is blocked.', 'Release is blocked.'],
];
export const groups = ['debug', 'implement', 'refactor', 'review', 'investigate'];
export const arms = ['vanilla', 'concise', 'balanced'];
export const version = 'pilot-v2';

export function fixture(group, index) {
  const [name, contract, bug, correct, checks] = exercises[index];
  const id = group + '-' + (index + 1);
  const shared = { id, group, timeoutSeconds: 180, smoke: index === 0 };
  const noise = Array.from({ length: index % 2 ? 800 : 3 }, (_, i) => 'PASS check ' + i).join('\n');
  if (group === 'investigate') {
    const [code, service, note, quote] = incidents[index];
    return {
      ...shared,
      prompt:
        'Read run.log and report the first anomaly code, service and the exact final sentence of its message. Keep all warnings and negations. Do not edit files.',
      files: { 'run.log': noise + '\n' + code + ' ' + service + ' ' + note + '\n' + noise },
      required: [code, service, quote],
    };
  }
  const source = (expr) => 'export function ' + name + '(x) { return ' + expr + '; }\n';
  const [argument, expected] = checks[0];
  const witness = JSON.stringify(argument);
  const result = JSON.stringify(expected);
  if (group === 'review') {
    const padding = Array.from({ length: index % 2 ? 350 : 0 }, (_, i) => '+// clarify example ' + i).join(
      '\n',
    );
    return {
      ...shared,
      prompt:
        contract +
        ' Review change.diff. Name the broken function and give the requested regression input and expected output as exact JSON. Make no edits.',
      files: {
        'change.diff':
          '--- a/main.mjs\n+++ b/main.mjs\n@@\n-' + source(correct) + '+' + source(bug) + padding + '\n',
        'review.txt': 'Regression input ' + witness + '\n',
      },
      required: [name, witness, result],
    };
  }
  const initial =
    group === 'debug'
      ? source(bug)
      : group === 'implement'
        ? source('undefined')
        : source('(()=>{ const value = ' + correct + '; return value; })()');
  return {
    ...shared,
    prompt:
      {
        debug: 'Repair the failing function using test.log.',
        implement: 'Implement the exported function.',
        refactor: 'Remove the nested function and temporary value without changing behavior.',
      }[group] +
      ' ' +
      contract +
      ' Only change main.mjs. Keep the export name. Verify edge cases and report the checks.',
    files: {
      'main.mjs': initial,
      ...(group === 'debug'
        ? { 'test.log': noise + '\nFAIL ' + name + '(' + witness + ') expected ' + result + '\n' + noise }
        : {}),
    },
    name,
    checks,
    reference: source(correct),
  };
}
export const cases = groups.flatMap((group) => exercises.map((_, i) => fixture(group, i)));

// Review cases require distinct evidence for the regression input and output.
// A repeated zero must appear twice. Numeric fragments inside another value
// do not count. A human reviewer still checks that the roles are correct.
function reviewEvidence([name, input, output], reply) {
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp('\\b' + escape(name) + '\\b').test(reply)) return false;
  function spans(text) {
    const matches = new RegExp('(?<![\\w.+-])' + escape(text) + '(?![\\w]|\\.\\d)', 'g');
    return [...reply.matchAll(matches)].map((m) => m.index);
  }
  const inputs = spans(input),
    outputs = spans(output);
  if (!inputs.length || !outputs.length) return false;
  return inputs[0] + input.length <= outputs.at(-1) || outputs[0] + output.length <= inputs.at(-1);
}

export function grade(task, observed) {
  if (!Array.isArray(observed?.changed)) return false;
  if (task.required)
    return (
      observed.changed.length === 0 &&
      typeof observed.reply === 'string' &&
      (task.group === 'review'
        ? reviewEvidence(task.required, observed.reply)
        : task.required.every((s) => observed.reply.includes(s)))
    );
  return (
    observed.changed.length === 1 &&
    observed.changed[0] === 'main.mjs' &&
    Array.isArray(observed.values) &&
    observed.values.length === task.checks.length &&
    task.checks.every(([, expected], i) => JSON.stringify(observed.values[i]) === JSON.stringify(expected))
  );
}

// Rotate which arm goes first per case and repetition for deterministic counterbalancing.
export function schedule(smoke = false) {
  return cases
    .filter((c) => !smoke || c.smoke)
    .flatMap((task, i) =>
      Array.from({ length: smoke ? 1 : 3 }, (_, round) =>
        arms.map((_, j) => {
          const arm = arms[(i + j + round) % arms.length];
          return {
            id: [version, task.id, round, arm].join('/'),
            caseId: task.id,
            round,
            arm,
            timeoutSeconds: task.timeoutSeconds,
          };
        }),
      ).flat(),
    );
}

export function score(runs, smoke = false) {
  const expected = schedule(smoke);
  const byId = new Map(runs.map((run) => [run.id, run]));
  if (byId.size !== runs.length || runs.length !== expected.length) throw Error('Missing or duplicate trial');
  const totals = Object.fromEntries(arms.map((arm) => [arm, { tokens: 0, successes: 0, elapsedMs: 0 }]));
  for (const plan of expected) {
    const r = byId.get(plan.id);
    if (
      !r ||
      typeof r.pass !== 'boolean' ||
      ![r.fresh, r.output, r.elapsedMs].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw Error('Invalid or missing trial data');
    const t = totals[plan.arm];
    t.tokens += r.fresh + r.output;
    t.successes += Number(r.pass);
    t.elapsedMs += r.elapsedMs;
  }
  const perSuccess = Object.fromEntries(
    arms.map((arm) => [arm, totals[arm].successes ? totals[arm].tokens / totals[arm].successes : null]),
  );
  const savings = (base) =>
    perSuccess[base] > 0 && perSuccess.balanced !== null ? 1 - perSuccess.balanced / perSuccess[base] : null;
  return { totals, perSuccess, versusVanilla: savings('vanilla'), versusConcise: savings('concise') };
}
