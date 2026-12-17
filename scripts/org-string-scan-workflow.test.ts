import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const { load } = createRequire(import.meta.url)('js-yaml');
const read = (name: string) => readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8');

type Step = { id?: string; name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string>; if?: string };
type Job = { name?: string; 'timeout-minutes'?: number; if?: string; needs?: string; permissions?: Record<string, string>; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, Job> };

const prText = read('org-string-scan.yml');
const pr = load(prText) as Workflow;
const handoffText = read('org-string-scan-handoff.yml');
const handoff = load(handoffText) as Workflow;
const dispatchText = read('org-string-scan-dispatch.yml');
const dispatch = load(dispatchText) as Workflow;
const fork = load(read('org-string-scan-fork.yml')) as Workflow;
const sync = read('dependabot-lockfile-sync.yml');
const forkText = read('org-string-scan-fork.yml');
const reportScript = readFileSync(fileURLToPath(new URL('./org-string-scan-report.sh', import.meta.url)), 'utf8');
const runs = (job: Job) => job.steps.map((s) => s.run ?? '').join('\n');

describe('org-string-scan PR workflow (#1118)', () => {
  it('uses pull_request only, never pull_request_target or workflow_dispatch', () => {
    expect(Object.keys(pr.on)).toEqual(['pull_request']);
    expect(Object.keys(handoff.on)).toEqual(['pull_request']);
    expect(prText).not.toContain('workflow_dispatch');
    expect(handoffText).not.toContain('pull_request_target');
    expect(handoff.jobs['fork-handoff'].if).toContain("github.event_name == 'pull_request'");
  });

  it('is read-only at workflow level', () => {
    expect(pr.permissions).toEqual({ contents: 'read' });
    expect(handoff.permissions).toEqual({ contents: 'read' });
    expect(pr.jobs['fork-handoff']).toBeUndefined();
  });

  it('scans only same-repo PRs with the secret; forks only hand off', () => {
    expect(pr.jobs.scan.if).toBe('github.event.pull_request.head.repo.full_name == github.repository');
    expect(handoff.jobs['fork-handoff'].if).toContain('!= github.repository');
    expect(JSON.stringify(handoff.jobs['fork-handoff'])).not.toContain('secrets.');
    expect(runs(handoff.jobs['fork-handoff'])).not.toMatch(/checkout|node |pnpm /);
    expect(handoff.jobs['fork-handoff'].steps.some((s) => s.uses?.startsWith('actions/checkout'))).toBe(false);
  });

  it('exposes the secret only to the scan step, outside the checkout, and fails when it is missing', () => {
    const withSecret = pr.jobs.scan.steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.ZANA_ORG_SCAN_PATTERNS_TEXT'));
    expect(withSecret).toHaveLength(1);
    expect(withSecret[0].run).toContain('${RUNNER_TEMP}');
    expect(withSecret[0].run).toContain('umask 077');
    expect(withSecret[0].run).toMatch(/-z "\$\{PATTERNS_TEXT\}"/);
    expect(withSecret[0].run).toContain('--range');
  });

  it('scans from the merge base so a stale base sha cannot trip the strict commit cap', () => {
    const step = pr.jobs.scan.steps.find((s) => s.run?.includes('--range'));
    expect(step?.run).toMatch(/git merge-base "\$\{BASE_SHA\}" "\$\{HEAD_SHA\}"/);
    expect(step?.run).not.toMatch(/--range "\$\{BASE_SHA\}\.\./);
  });

  it('scans in strict mode so an incomplete scan cannot pass', () => {
    expect(runs(pr.jobs.scan)).toContain('ZANA_ORG_SCAN_STRICT=1');
    expect(runs(fork.jobs['scan-fork'])).toContain('ZANA_ORG_SCAN_STRICT=1');
  });

  it('never interpolates event data into a shell script', () => {
    for (const job of Object.values(pr.jobs)) expect(runs(job)).not.toContain('${{');
  });
});

describe('org-string-scan PR workflow: the required check is a job that owns its check suite', () => {
  const job = pr.jobs.required;

  it('is never skipped (no job-level condition other than always()), because a skipped required check passes', () => {
    expect(job.if).toBe('always()');
    expect(job.needs).toBe('scan');
  });

  it('passes same-repo PRs only on a passing scan, and waits for the fork result on forks', () => {
    const run = runs(job);
    expect(run).toContain('"${HEAD_REPO}" = "${REPO}"');
    expect(run).toContain('"${SCAN_RESULT}" != "success"');
    expect(run).toContain('check_name="Org string scan (fork result)"');
    expect(run).toContain('.app.slug == "github-actions"');
    expect(job.steps.some((s) => s.uses?.startsWith('actions/checkout'))).toBe(false);
    expect(JSON.stringify(job)).not.toContain('secrets.');
    expect(job.steps[0].env?.SCAN_RESULT).toBe('${{ needs.scan.result }}');
    expect(job.steps[0].env?.HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
    expect(job.permissions).toEqual({ checks: 'read' });
    expect(job['timeout-minutes']).toBeGreaterThan(20);
  });

  it('is the only job of that name in the PR workflow', () => {
    expect(Object.values(pr.jobs).filter((j) => j.name === 'Org string scan (required)')).toHaveLength(1);
  });

  describe.skipIf(process.platform === 'win32')('script behaviour', () => {
    const script = runs(job);
    const sh = (head: string, scan: string, ghOut = '', extra: Record<string, string> = {}) => {
      const dir = mkdtempSync(join(tmpdir(), 'req-'));
      const log = join(dir, 'gh.log');
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nprintf '%s' "$STUB_OUT"\n`);
      chmodSync(join(dir, 'gh'), 0o755);
      const r = spawnSync('bash', ['-c', script], {
        env: { PATH: `${dir}:/usr/bin:/bin`, HEAD_REPO: head, REPO: 'o/r', SCAN_RESULT: scan, HEAD_SHA: 'a'.repeat(40), POLL_SECONDS: '0', WAIT_SECONDS: '0', STUB_OUT: ghOut, ...extra },
        encoding: 'utf8',
      });
      let calls = '';
      try { calls = readFileSync(log, 'utf8'); } catch { /* gh never ran */ }
      return { status: r.status, calls, stderr: r.stderr };
    };

    it('same-repo: passes only when the scan job succeeded, never calls the API', () => {
      expect(sh('o/r', 'success').status).toBe(0);
      expect(sh('o/r', 'success').calls).toBe('');
      for (const scan of ['failure', 'skipped', 'cancelled']) expect(sh('o/r', scan).status).toBe(1);
    });

    it('fork: mirrors the fork scan result, ignoring the (skipped) scan job', () => {
      expect(sh('fork/r', 'skipped', 'success').status).toBe(0);
      expect(sh('fork/r', 'skipped', 'failure').status).toBe(1);
      expect(sh('fork/r', 'skipped', 'cancelled').status).toBe(1);
      const r = sh('fork/r', 'skipped', 'success');
      expect(r.calls).toContain(`repos/o/r/commits/${'a'.repeat(40)}/check-runs`);
      expect(r.calls).toContain('check_name=Org string scan (fork result)');
    });

    it('fork: no result within the wait fails closed', () => {
      const r = sh('fork/r', 'skipped', '');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('No fork scan result arrived in time');
    });

    it('fork: keeps polling until the result appears', () => {
      const dir = mkdtempSync(join(tmpdir(), 'req2-'));
      const count = join(dir, 'n');
      writeFileSync(count, '0');
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\nn=$(cat "${count}"); n=$((n+1)); echo $n > "${count}"\n[ "$n" -ge 3 ] && printf success\nexit 0\n`);
      chmodSync(join(dir, 'gh'), 0o755);
      const r = spawnSync('bash', ['-c', script], {
        env: { PATH: `${dir}:/usr/bin:/bin`, HEAD_REPO: 'f/r', REPO: 'o/r', SCAN_RESULT: 'skipped', HEAD_SHA: 'a'.repeat(40), POLL_SECONDS: '0', WAIT_SECONDS: '60' },
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(readFileSync(count, 'utf8').trim()).toBe('3');
    });
  });
});

describe('org-string-scan dispatch workflow: the Dependabot sync scan is itself the required check', () => {
  const job = dispatch.jobs.scan;

  it('runs on workflow_dispatch only, so no skipped job of the required name ever appears on a PR run', () => {
    expect(Object.keys(dispatch.on)).toEqual(['workflow_dispatch']);
    expect(dispatchText.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')).not.toMatch(/pull_request/);
    expect(job.if).toBeUndefined();
    expect(Object.keys(dispatch.jobs)).toEqual(['scan']);
  });

  it('names its job exactly like the required check, and no job in any other workflow shares that name', () => {
    expect(job.name).toBe('Org string scan (required)');
    const dir = fileURLToPath(new URL('../.github/workflows/', import.meta.url));
    const files = readdirSync(dir).filter((f) => /\.ya?ml$/u.test(f));
    expect(files).toContain('ci.yml');
    const owners = files.filter((f) => Object.values((load(read(f)) as Workflow).jobs ?? {}).some((j) => j.name === 'Org string scan (required)'));
    // Only the PR workflow (never skipped, see its own describe) and the dispatch workflow may own the name.
    expect(owners).toEqual(['org-string-scan-dispatch.yml', 'org-string-scan.yml']);
  });

  it('takes a required base_sha input and scans the commit it runs on, so the check and the scan share one sha', () => {
    const inputs = (dispatch.on.workflow_dispatch as { inputs: Record<string, { required: boolean }> }).inputs;
    expect(Object.keys(inputs)).toEqual(['base_sha']);
    expect(inputs.base_sha.required).toBe(true);
    const checkout = job.steps.find((s) => s.uses?.startsWith('actions/checkout'));
    expect(checkout?.with?.ref).toBe('${{ github.sha }}');
    const scan = job.steps.find((s) => s.run?.includes('--range'));
    expect(scan?.env?.BASE_SHA).toBe('${{ inputs.base_sha }}');
    expect(scan?.env?.HEAD_SHA).toBe('${{ github.sha }}');
    expect(scan?.run).toMatch(/git merge-base "\$\{BASE_SHA\}" "\$\{HEAD_SHA\}"/);
    expect(scan?.run).toContain('ZANA_ORG_SCAN_STRICT=1');
    expect(scan?.run).toMatch(/-z "\$\{PATTERNS_TEXT\}"/);
    expect(JSON.stringify(dispatch)).not.toContain('inputs.head_sha');
    // No moved-head guard: a branch that moved is scanned at its new head, never failed on it.
    expect(job.steps.some((s) => s.run?.includes('DISPATCH_HEAD_SHA'))).toBe(false);
  });

  it('is read-only, exposes the secret to one step only, and never interpolates event data into a script', () => {
    expect(dispatch.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toBeUndefined();
    const withSecret = job.steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.ZANA_ORG_SCAN_PATTERNS_TEXT'));
    expect(withSecret).toHaveLength(1);
    expect(withSecret[0].run).toContain('umask 077');
    expect(runs(job)).not.toContain('${{');
  });

  it('queues a second dispatch for the same head instead of cancelling a scan', () => {
    expect(dispatchText).toMatch(/cancel-in-progress: false/);
  });
});

describe('org-string-scan fork workflow (#1118)', () => {
  it('runs on workflow_run for the PR workflow, fork runs only', () => {
    expect(fork.on).toEqual({ workflow_run: { workflows: ['Org string scan handoff'], types: ['completed'] } });
    const cond = fork.jobs['scan-fork'].if ?? '';
    expect(cond).toContain("workflow_run.event == 'pull_request'");
    // Triggered by the handoff workflow, not the PR workflow: the PR workflow's required job waits on this scan.
    expect(cond).toContain("workflow_run.conclusion == 'success'");
    expect(cond).toContain('head_repository.full_name != github.repository');
  });

  it('checks out the default branch, never the fork head', () => {
    const checkouts = fork.jobs['scan-fork'].steps.filter((s) => s.uses?.startsWith('actions/checkout'));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0].with?.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(JSON.stringify(checkouts[0].with)).not.toContain('workflow_run');
  });

  it('grants only the permissions it needs', () => {
    expect(fork.jobs['scan-fork'].permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read', checks: 'write' });
    expect(JSON.stringify(fork)).not.toContain('statuses');
  });

  it('discards scanner output and validates the handoff', () => {
    const script = runs(fork.jobs['scan-fork']);
    expect(script).toMatch(/org-string-scan\.mjs --range "\$\{RANGE\}" >\/dev\/null 2>&1/);
    expect(script).toContain('^[0-9a-f]{40}$');
    expect(script).toContain('git check-ref-format');
    expect(script).toContain('refs/pull/${number}/head');
  });

  it('posts nothing when the handoff artifact is missing, and never turns that into a pass', () => {
    const steps = fork.jobs['scan-fork'].steps;
    const check = steps.find((s) => s.run?.includes('org-string-scan-handoff'));
    expect(check?.run).toContain('.expired == false');
    expect(check?.run).toContain('present=false');
    expect(check?.run).not.toMatch(/result=success|org-string-scan-report/);
    const gate = "steps.handoff.outputs.present == 'true'";
    const download = steps.find((s) => s.uses?.startsWith('actions/download-artifact'));
    expect(download?.if).toBe(gate);
    expect(steps.find((s) => s.run?.includes('Resolve') || s.run?.includes('handoff too large'))?.if).toBe(gate);
    expect(steps.find((s) => s.run?.includes('org-string-scan.mjs'))?.if).toContain(gate);
    const report = steps.find((s) => s.run?.includes('org-string-scan-report.sh'));
    expect(report?.if).toContain('always()');
    expect(report?.if).toContain(gate);
  });

  it('still fails closed when the scan cannot run (missing patterns) or the download itself breaks', () => {
    const script = runs(fork.jobs['scan-fork']);
    expect(script).toContain('refusing to pass an unscanned PR');
    expect(script).toMatch(/refusing to pass an unscanned PR[\s\S]*result=failure/);
    const download = fork.jobs['scan-fork'].steps.find((s) => s.uses?.startsWith('actions/download-artifact')) as Step & { 'continue-on-error'?: boolean };
    expect(download['continue-on-error']).toBeUndefined();
  });

  it('keeps the handoff artifact for 7 days so an older run can be re-run', () => {
    const upload = handoff.jobs['fork-handoff'].steps.find((s) => s.uses?.startsWith('actions/upload-artifact'));
    expect(upload?.with?.['retention-days']).toBe(7);
  });

  it('never interpolates event data into a shell script', () => {
    expect(runs(fork.jobs['scan-fork'])).not.toContain('${{');
  });

  it('exposes the secret only to the scan step', () => {
    const withSecret = fork.jobs['scan-fork'].steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.'));
    expect(withSecret).toHaveLength(1);
    expect(withSecret[0].run).toContain('umask 077');
  });
});

describe('org-string-scan required check posted with the workflow token (#1118)', () => {
  const reporters = ['scan-fork'] as const;

  it('both reporting jobs post with the workflow token and ask only for checks: write plus reads', () => {
    for (const name of reporters) {
      const job = fork.jobs[name];
      const report = job.steps.find((s) => s.run?.includes('org-string-scan-report.sh'));
      expect(report?.env?.GH_TOKEN).toBe('${{ github.token }}');
      expect(job.permissions?.checks).toBe('write');
      expect(Object.keys(job.permissions ?? {}).filter((k) => job.permissions?.[k] === 'write')).toEqual(['checks']);
    }
    expect(forkText).not.toMatch(/create-github-app-token|ORG_SCAN_APP/);
  });

  it('never checks out fork code in the reporting jobs', () => {
    for (const name of reporters) {
      const checkouts = fork.jobs[name].steps.filter((s) => s.uses?.startsWith('actions/checkout'));
      for (const c of checkouts) expect(c.with?.ref).toBe('${{ github.event.repository.default_branch }}');
    }
    expect(forkText).not.toContain('pull_request_target');
  });

  it('no longer re-posts same-repo results through the API: that check lives in the PR workflow', () => {
    expect(Object.keys(fork.jobs)).toEqual(['scan-fork']);
    expect(forkText).not.toContain('report-same-repo');
  });

  it('the report script fails closed and posts a check run for a full sha', () => {
    expect(reportScript).toContain('${GH_TOKEN:?');
    expect(reportScript).toContain('^[0-9a-f]{40}$');
    expect(reportScript).toContain('check_name="${CHECK_NAME:-Org string scan (required)}"');
    expect(reportScript).toContain('-f name="${check_name}"');
    expect(reportScript).toContain('repos/${GITHUB_REPOSITORY}/check-runs');
    expect(reportScript).toMatch(/success\) conclusion=success/);
    expect(reportScript).toMatch(/\*\) conclusion=failure/);
    expect(reportScript).not.toMatch(/org-string-scan\.mjs|PATTERNS/);
  });

  it('keeps the existing job names that required checks match by name', () => {
    expect(pr.jobs.scan.name).toBe('Org string scan');
    expect(handoff.jobs['fork-handoff'].name).toBe('Org string scan (fork handoff)');
    expect(pr.jobs.required.name).toBe('Org string scan (required)');
    expect(fork.jobs['scan-fork'].name).toBe('Org string scan (fork)');
  });

  it('the Dependabot sync dispatches the scan on every head, not only after a push, and skips scanned heads', () => {
    const step = sync.slice(sync.indexOf('name: Scan the head commit for org strings'));
    expect(step).toContain('NEW_SHA:-$HEAD_SHA');
    expect(step).toContain("check_name='Org string scan (required)'");
    // Only a passing result counts: a failed PR-workflow run (missing Dependabot secret) must still be dispatched.
    expect(step).toContain('select(.conclusion == "success")');
    // A failed dispatch is not repeated every hour: any earlier dispatch on the head counts.
    expect(step).toContain('gh run list --repo "$REPO" --workflow org-string-scan-dispatch.yml --commit "$head"');
    expect(step).toMatch(/gh workflow run org-string-scan-dispatch\.yml --repo "\$REPO" --ref "\$BRANCH" -f base_sha="\$BASE_SHA"\n/);
    expect(step.slice(0, step.indexOf('run:'))).not.toMatch(/\bif:/);
    expect(sync).toContain('checks: read');
  });
});

// Runs the real "Check the handoff artifact exists" step with a gh stub that applies the step's own
// jq filter to canned API JSON, so a typo in the field or artifact name fails here, not silently in CI.
describe.skipIf(process.platform === 'win32')('handoff artifact check step behaviour', () => {
  const step = fork.jobs['scan-fork'].steps.find((s) => s.run?.includes('org-string-scan-handoff'));
  const art = (name: string, expired: boolean) => ({ name, expired });
  const run = (json: unknown | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'osh-'));
    const out = join(dir, 'out');
    writeFileSync(out, '');
    // gh api <path> --jq <filter>: apply the filter with real jq, or fail like a rate-limited call.
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\n[ -n "$STUB_JSON" ] || { echo 'HTTP 403' >&2; exit 1; }\nprintf '%s' "$STUB_JSON" | jq -r "$4"\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    const r = spawnSync('bash', ['-c', step?.run ?? ''], {
      env: { PATH: `${dir}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`, GITHUB_REPOSITORY: 'o/r', RUN_ID: '1', GITHUB_OUTPUT: out, STUB_JSON: json === null ? '' : JSON.stringify(json) },
      encoding: 'utf8',
    });
    return { status: r.status, output: readFileSync(out, 'utf8').trim(), stdout: r.stdout };
  };

  it.each([
    ['no artifacts', { artifacts: [] }, 'present=false'],
    ['the handoff has expired', { artifacts: [art('org-string-scan-handoff', true)] }, 'present=false'],
    ['only an unrelated artifact', { artifacts: [art('other', false)] }, 'present=false'],
    ['a live handoff', { artifacts: [art('other', false), art('org-string-scan-handoff', false)] }, 'present=true'],
  ])('%s -> %s', (_label, json, expected) => {
    const r = run(json);
    expect(r.status).toBe(0);
    expect(r.output).toBe(expected);
    if (expected === 'present=false') expect(r.stdout).toContain('::notice::');
  });

  it('lets the download decide when the artifact listing itself fails, rather than skipping', () => {
    const r = run(null);
    expect(r.status).toBe(0);
    expect(r.output).toBe('present=true');
    expect(r.stdout).toContain('::warning::');
  });
});

// The script is bash and the gh stub is a POSIX shell script; CI runs it on Linux.
describe.skipIf(process.platform === 'win32')('org-string-scan-report.sh behaviour', () => {
  const sha = 'a'.repeat(40);
  const run = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'osr-'));
    const log = join(dir, 'gh.log');
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    const script = fileURLToPath(new URL('./org-string-scan-report.sh', import.meta.url));
    const r = spawnSync('bash', [script], { env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/r', VERIFY_DELAY_SECONDS: '0', ...env }, encoding: 'utf8' });
    let calls = '';
    try { calls = readFileSync(log, 'utf8'); } catch { /* gh never ran */ }
    return { status: r.status, calls, stderr: r.stderr };
  };

  it('posts a successful check run and exits 0', () => {
    const r = run({ GH_TOKEN: 't', HEAD_SHA: sha, RESULT: 'success' });
    expect(r.status).toBe(0);
    expect(r.calls).toContain('repos/o/r/check-runs');
    expect(r.calls).toContain('name=Org string scan (required)');
    expect(r.calls).toContain(`head_sha=${sha}`);
    expect(r.calls).toContain('conclusion=success');
  });

  it('posts under CHECK_NAME when set, and the fork workflow uses the non-required fork result name without verification', () => {
    const r = run({ GH_TOKEN: 't', HEAD_SHA: sha, RESULT: 'success', CHECK_NAME: 'Org string scan (fork result)' });
    expect(r.calls).toContain('name=Org string scan (fork result)');
    const report = fork.jobs['scan-fork'].steps.find((s) => s.run?.includes('org-string-scan-report.sh'));
    expect(report?.env?.CHECK_NAME).toBe('Org string scan (fork result)');
    expect(report?.env?.VERIFY_ATTEMPTS).toBe('0');
  });

  it.each(['failure', '', 'cancelled'])('posts a failing check run and exits 1 for result %j', (result) => {
    const r = run({ GH_TOKEN: 't', HEAD_SHA: sha, RESULT: result });
    expect(r.status).toBe(1);
    expect(r.calls).toContain('conclusion=failure');
  });

  it('fails closed without a token or with a bad sha, and posts nothing', () => {
    expect(run({ GH_TOKEN: '', HEAD_SHA: sha, RESULT: 'success' })).toMatchObject({ status: 1, calls: '' });
    expect(run({ GH_TOKEN: 't', HEAD_SHA: 'abc', RESULT: 'success' })).toMatchObject({ status: 1, calls: '' });
    expect(run({ GH_TOKEN: 't', HEAD_SHA: `${sha};x`, RESULT: 'success' })).toMatchObject({ status: 1, calls: '' });
  });
});

// A gh stub that answers the verification calls: `states` lists, per GraphQL call, what the PR
// rollup reports for the check ("ok" | "missing" | "moved"); the last entry repeats.
describe.skipIf(process.platform === 'win32')('org-string-scan-report.sh merge-box verification', () => {
  const sha = 'a'.repeat(40);
  const run = (states: string[], env: Record<string, string> = {}, prs: string[] = ['7']) => {
    const dir = mkdtempSync(join(tmpdir(), 'osv-'));
    const log = join(dir, 'gh.log');
    writeFileSync(join(dir, 'states'), states.join('\n') + '\n');
    writeFileSync(join(dir, 'prs'), prs.join('\n') + '\n');
    writeFileSync(join(dir, 'gh'), [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> "${log}"`,
      'case "$*" in',
      `  *"/pulls"*) n=$(grep -c '/pulls' "${log}"); line=$(sed -n "\${n}p" "${join(dir, 'prs')}"); [ -n "$line" ] || line=$(tail -n 1 "${join(dir, 'prs')}"); printf '%s\\n' "$line" ;;`,
      '  *graphql*)',
      `    n=$(grep -c graphql "${log}"); line=$(sed -n "\${n}p" "${join(dir, 'states')}"); [ -n "$line" ] || line=$(tail -n 1 "${join(dir, 'states')}")`,
      '    printf \'%s\\n\' "$line" ;;',
      'esac', ''].join('\n'));
    chmodSync(join(dir, 'gh'), 0o755);
    const script = fileURLToPath(new URL('./org-string-scan-report.sh', import.meta.url));
    const r = spawnSync('bash', [script], { env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 't', HEAD_SHA: sha, RESULT: 'success', VERIFY_DELAY_SECONDS: '0', ...env }, encoding: 'utf8' });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    return { status: r.status, posts: calls.filter((c) => c.includes('/check-runs')).length, stderr: r.stderr, queries: calls.filter((c) => c.includes('graphql')).length };
  };

  it('posts once when the pull request counts the check', () => {
    expect(run(['ok'])).toMatchObject({ status: 0, posts: 1 });
  });

  it('reposts when the first result is not counted, then succeeds', () => {
    expect(run(['missing', 'ok'])).toMatchObject({ status: 0, posts: 2 });
  });

  it('fails loudly after the attempts when the check is never counted', () => {
    const r = run(['missing']);
    expect(r.status).toBe(1);
    expect(r.posts).toBe(3);
    expect(r.stderr).toContain('does not count it as required');
  });

  it('treats a PR that moved to a newer head as verified by that head', () => {
    expect(run(['moved'])).toMatchObject({ status: 0, posts: 1 });
  });

  it('does not pass vacuously when no open pull request is linked yet: it warns after the attempts', () => {
    const r = run(['ok'], {}, ['']);
    expect(r).toMatchObject({ status: 0, posts: 1, queries: 0 });
    expect(r.stderr).toContain('::warning::');
    expect(r.stderr).toContain('could not be verified');
  });

  it('waits for a lagging commit-to-PR link, then verifies it', () => {
    expect(run(['ok'], {}, ['', '7'])).toMatchObject({ status: 0, posts: 1, queries: 1 });
    expect(run(['missing'], {}, ['', '7'])).toMatchObject({ status: 1 });
  });

  it('reads the check by name, per check suite, so it cannot fall off a 100-context page', () => {
    expect(reportScript).toContain('checkRuns(first:100,filterBy:{checkName:"Org string scan (required)"})');
    expect(reportScript).not.toContain('contexts(first:100)');
  });

  it('skips verification when VERIFY_ATTEMPTS is 0', () => {
    expect(run(['missing'], { VERIFY_ATTEMPTS: '0' })).toMatchObject({ status: 0, posts: 1 });
  });

  it('still exits 1 for a failing scan even once the failure is registered', () => {
    expect(run(['ok'], { RESULT: 'failure' })).toMatchObject({ status: 1, posts: 1 });
  });
});

// Runs a workflow step's shell script with a stub `gh` that records its argv and prints `ghOut`.
function runStep(script: string, env: Record<string, string>, ghOut: string, failOn = '') {
  const dir = mkdtempSync(join(tmpdir(), 'step-'));
  const log = join(dir, 'gh.log');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n${failOn ? `case "$*" in *${failOn}*) exit 1;; esac\n` : ''}printf '%s\\n' "${ghOut}"\n`);
  chmodSync(join(dir, 'gh'), 0o755);
  const r = spawnSync('bash', ['-c', script], { env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_OUTPUT: join(dir, 'out'), ...env }, encoding: 'utf8' });
  const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  return { status: r.status, calls: read(log).split('\n').filter(Boolean), output: read(join(dir, 'out')) };
}
const stepScript = (steps: Step[] & { name?: string }[], name: string) =>
  (steps as Array<Step & { name?: string }>).find((s) => s.name === name)?.run ?? '';

describe.skipIf(process.platform === 'win32')('Dependabot sync scan step', () => {
  const syncSteps = (load(sync) as { jobs: { sync: { steps: Step[] } } }).jobs.sync.steps;
  const scan = stepScript(syncSteps, 'Scan the head commit for org strings');
  const base = { REPO: 'o/r', BRANCH: 'dependabot/x', BASE_SHA: 'b'.repeat(40), HEAD_SHA: 'a'.repeat(40) };

  it('dispatches the scan on the pushed commit when none has a result', () => {
    const r = runStep(scan, { ...base, NEW_SHA: 'c'.repeat(40) }, '0');
    expect(r.status).toBe(0);
    expect(r.calls[0]).toContain(`repos/o/r/commits/${'c'.repeat(40)}/check-runs`);
    expect(r.calls.at(-1)).toContain('workflow run org-string-scan-dispatch.yml');
    expect(r.calls.at(-1)).not.toContain('head_sha');
  });

  it('falls back to the PR head when nothing was pushed', () => {
    const r = runStep(scan, { ...base, NEW_SHA: '' }, '0');
    expect(r.calls[0]).toContain(`commits/${'a'.repeat(40)}/check-runs`);
    expect(r.calls.at(-1)).toContain('workflow run org-string-scan-dispatch.yml');
  });

  it('warns and skips, without failing the job, when the branch has no dispatch workflow yet', () => {
    const r = runStep(scan, { ...base, NEW_SHA: '' }, '0', 'contents/.github/workflows/org-string-scan-dispatch.yml');
    expect(r.status).toBe(0);
    expect(r.calls.some((c) => c.includes('workflow run'))).toBe(false);
    expect(r.calls.some((c) => c.includes('ref=dependabot/x'))).toBe(true);
  });

  it.each(['1', '2'])('does not dispatch again when the head already has %s result(s), pass or fail', (count) => {
    const r = runStep(scan, { ...base, NEW_SHA: '' }, count);
    expect(r.status).toBe(0);
    expect(r.calls.some((c) => c.includes('workflow run'))).toBe(false);
  });

  // A failed result from the PR workflow (for example a missing Dependabot secret) is not a scan by
  // the Actions secret, so the sync must still dispatch. Only a passing result or a prior dispatch skips.
  it.each([
    ['only a failed PR-workflow result and no dispatch', '0', '0', true],
    ['a passing result', '1', '0', false],
    ['a prior dispatch of any outcome', '0', '1', false],
  ])('with %s', (_name, passed, dispatched, shouldDispatch) => {
    const dir = mkdtempSync(join(tmpdir(), 'step-'));
    const log = join(dir, 'gh.log');
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\ncase "$*" in\n*check-runs*) echo ${passed};;\n*"run list"*) echo ${dispatched};;\n*) echo x;;\nesac\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    const r = spawnSync('bash', ['-c', scan], { env: { PATH: `${dir}:/usr/bin:/bin`, ...base, NEW_SHA: '' }, encoding: 'utf8' });
    const calls = readFileSync(log, 'utf8');
    expect(r.status).toBe(0);
    expect(calls.includes('workflow run org-string-scan-dispatch.yml')).toBe(shouldDispatch);
  });
});
