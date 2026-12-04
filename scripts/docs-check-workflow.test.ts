import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const { load } = createRequire(import.meta.url)('js-yaml');
const workflowPath = fileURLToPath(new URL('../.github/workflows/docs-check.yml', import.meta.url));

type Concurrency = { group: string; 'cancel-in-progress': boolean | string };
const workflow = load(readFileSync(workflowPath, 'utf8')) as {
  on: { pull_request: { types: string[] } };
  concurrency: Concurrency;
};

// Evaluates the only expression shape the workflow may use for cancellation.
function cancels(action: string): boolean {
  const value = workflow.concurrency['cancel-in-progress'];
  if (typeof value === 'boolean') return value;
  const match = value.match(/^\$\{\{\s*github\.event\.action\s*==\s*'(\w+)'\s*\}\}$/);
  if (!match) throw new Error(`unsupported cancel-in-progress expression: ${value}`);
  return action === match[1];
}

describe('docs-check workflow concurrency (#1037)', () => {
  it('serializes runs per PR number', () => {
    expect(workflow.concurrency.group).toBe('docs-check-${{ github.event.pull_request.number }}');
  });

  it('still triggers on labeled and opened, the pair that raced', () => {
    expect(workflow.on.pull_request.types).toEqual(expect.arrayContaining(['opened', 'labeled']));
  });

  it('a new commit supersedes the in-flight run', () => {
    expect(cancels('synchronize')).toBe(true);
  });

  it.each(['opened', 'labeled', 'unlabeled', 'edited', 'reopened', 'ready_for_review'])(
    '%s never cancels an in-flight run on the same commit',
    (action) => {
      expect(cancels(action)).toBe(false);
    },
  );
});
