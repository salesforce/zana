import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

type Step = { uses?: string; run?: string; with?: Record<string, string>; ['working-directory']?: string };

const workflow = yaml.load(readFileSync(join(__dirname, '..', '.github', 'workflows', 'dependabot-lockfile-sync.yml'), 'utf8')) as {
  on: Record<string, unknown>;
  jobs: { sync: { steps: Step[]; permissions: Record<string, string> } };
};
const steps = workflow.jobs.sync.steps;

// The job runs on a schedule with a write token, so the only code it may
// execute is main's. The Dependabot branch is checked out as data into pr/ and
// validated by a script from trusted/.
describe('dependabot-lockfile-sync workflow trust boundary', () => {
  it('never uses pull_request_target, which public repositories restrict by default', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
  });

  it('checks main out into trusted/ and the PR head into pr/, without persisting credentials', () => {
    const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts.map(step => step.with?.path)).toEqual(['trusted', 'pr']);
    expect(checkouts[0].with?.ref).toBe('${{ github.sha }}');
    expect(checkouts[1].with?.ref).toBe('${{ matrix.head_sha }}');
    for (const checkout of checkouts) expect(checkout.with?.['persist-credentials']).toBe(false);
  });

  it('reads the pnpm version from main, not the PR', () => {
    const setup = steps.find(step => step.uses?.startsWith('pnpm/action-setup@'));
    expect(setup?.with?.package_json_file).toBe('trusted/package.json');
  });

  it('runs the validator from trusted/ against the pr/ checkout', () => {
    const validate = steps.find(step => step.run?.includes('dependabot-lockfile-sync.mjs'));
    expect(validate?.run).toMatch(/^node trusted\/scripts\/dependabot-lockfile-sync\.mjs --repo pr /u);
  });

  it('never executes anything else from pr/ before the validator has run', () => {
    const validateIndex = steps.findIndex(step => step.run?.includes('dependabot-lockfile-sync.mjs'));
    for (const step of steps.slice(0, validateIndex)) {
      expect(step.run ?? '').not.toMatch(/\bpr\//u);
      expect(step['working-directory']).toBeUndefined();
    }
  });

  it('may read check runs and dispatch workflows, and never gets more than it needs', () => {
    expect(workflow.jobs.sync.permissions).toEqual({ contents: 'write', actions: 'write', checks: 'read' });
  });

  it('dispatches the org-string scan with the base sha, on the branch head', () => {
    const step = (steps as Array<Step & { name?: string }>).find((s) => s.name === 'Scan the head commit for org strings');
    expect(step?.run).toContain('gh workflow run org-string-scan-dispatch.yml');
    expect(step?.run).toContain('-f base_sha="$BASE_SHA"');
    expect(step?.run).not.toContain('head_sha');
  });
});
