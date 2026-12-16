#!/usr/bin/env node
// Rebuild the `unit` section of ci-test-durations.json from the Vitest JSON
// reports that the CI `unit` job writes to coverage/root-N/test-results.json.
//
//   gh run download <run-id> --pattern 'unit-coverage-root-*' --dir /tmp/unit
//   node scripts/ci-update-durations.mjs --run <run-id> /tmp/unit
//
// Only files whose every test passed are recorded, so failed or timed-out
// files never inflate the weights (docs/ci-runtime.md). Files under the floor
// are omitted and fall back to the sequencer's default. `e2e` is untouched.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FLOOR_MS = 1000;

/** Collect every test-results.json below dir. */
export function findReports(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...findReports(path));
    else if (entry === 'test-results.json') found.push(path);
  }
  return found.sort();
}

/**
 * Merge Vitest JSON reports into repo-relative durations in ms.
 * A file's cost is the larger of its start-to-end span and the sum of its
 * test durations; module import time is covered by the sequencer's overhead.
 * @param {Array<{testResults: Array<{name: string, status: string, startTime: number, endTime: number, assertionResults: Array<{duration?: number|null}>}>}>} reports
 * @param {string} root
 * @returns {Record<string, number>}
 */
export function mergeDurations(reports, root) {
  const out = {};
  const failed = new Set();
  for (const report of reports) {
    for (const file of report.testResults ?? []) {
      const key = relative(root, file.name).replaceAll('\\', '/');
      if (key.startsWith('..')) continue;
      if (file.status !== 'passed') { failed.add(key); continue; }
      const span = Math.max(0, file.endTime - file.startTime);
      const summed = (file.assertionResults ?? []).reduce((total, test) => total + (test.duration ?? 0), 0);
      const ms = Math.round(Math.max(span, summed));
      if (ms >= FLOOR_MS) out[key] = Math.max(out[key] ?? 0, ms);
    }
  }
  for (const key of failed) delete out[key];
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Replace `unit` and `source`, keep every other section. */
export function updateDurationsFile(existing, unit, runId, date) {
  return {
    ...existing,
    source: `GitHub Actions run ${runId}, ${date}; successful test durations in milliseconds. Root files below ${FLOOR_MS / 1000}s use a conservative default.`,
    unit
  };
}

function main(argv) {
  const args = argv.slice(2);
  const runIndex = args.indexOf('--run');
  const runId = runIndex === -1 ? null : args.splice(runIndex, 2)[1];
  const dir = args[0];
  if (!runId || !/^\d+$/.test(runId) || !dir) {
    console.error('usage: ci-update-durations.mjs --run <actions-run-id> <dir-with-test-results>');
    process.exit(2);
  }
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const reports = findReports(dir).map(path => JSON.parse(readFileSync(path, 'utf8')));
  if (reports.length === 0) {
    console.error(`no test-results.json found under ${dir}`);
    process.exit(1);
  }
  // Report paths are absolute on the CI runner; rebase them onto this checkout.
  const rebased = reports.map(report => ({
    testResults: (report.testResults ?? []).map(file => ({ ...file, name: rebase(file.name, root) }))
  }));
  const target = join(root, 'scripts', 'ci-test-durations.json');
  const next = updateDurationsFile(JSON.parse(readFileSync(target, 'utf8')), mergeDurations(rebased, root), runId, new Date().toISOString().slice(0, 10));
  writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`wrote ${Object.keys(next.unit).length} unit durations from ${reports.length} report(s)`);
}

/** CI checkouts live under .../<repo>/; keep the repo-relative tail. */
function rebase(name, root) {
  if (name.startsWith(root)) return name;
  const marker = ['/apps/', '/packages/', '/plugins/', '/scripts/', '/website/', '/e2e/', '/extensions/', '/services/', '/marketplace/']
    .map(part => name.indexOf(part)).filter(i => i >= 0).sort((a, b) => a - b)[0];
  return marker === undefined ? name : join(root, name.slice(marker));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv);
