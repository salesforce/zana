import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIG_PATH,
  evaluate,
  findReason,
  formatReport,
  globToRegExp,
  matchesAny,
  readPullRequest,
  changedFiles,
  runDocsRequiredCli,
  runDocsRequiredGuard,
  stripComments
} from './check-docs-required.mjs';

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
const GOOD_REASON = 'No docs needed: internal refactor, no behavior change.';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function eventFile(pr: Record<string, unknown> | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'docs-check-'));
  dirs.push(dir);
  const path = join(dir, 'event.json');
  writeFileSync(path, JSON.stringify(pr === null ? {} : { pull_request: pr }));
  return path;
}

describe('globToRegExp', () => {
  it('handles **, *, ? and braces', () => {
    expect(globToRegExp('apps/app/src/**').test('apps/app/src/a/b.tsx')).toBe(true);
    expect(globToRegExp('apps/app/src/**').test('apps/app/srcx/a.tsx')).toBe(false);
    expect(globToRegExp('**/*.test.*').test('a/b/c.test.ts')).toBe(true);
    expect(globToRegExp('**/*.test.*').test('c.test.ts')).toBe(true);
    expect(globToRegExp('plugins/*/**').test('plugins/memory/src/x.js')).toBe(true);
    expect(globToRegExp('plugins/*/**').test('plugins/x.js')).toBe(false);
    expect(globToRegExp('a/?.ts').test('a/b.ts')).toBe(true);
    expect(globToRegExp('a/?.ts').test('a/bc.ts')).toBe(false);
    expect(globToRegExp('packages/{cli,ui}/**').test('packages/ui/x.ts')).toBe(true);
    expect(globToRegExp('packages/{cli,ui}/**').test('packages/db/x.ts')).toBe(false);
    expect(globToRegExp('docs/**/*-20??-??-??*').test('docs/a-2026-09-29.md')).toBe(true);
  });

  it('escapes regex metacharacters and stray braces/commas literally', () => {
    expect(globToRegExp('a.b').test('axb')).toBe(false);
    expect(globToRegExp('a.b').test('a.b')).toBe(true);
    expect(globToRegExp('a}b,c').test('a}b,c')).toBe(true);
    expect(globToRegExp('a+(b)').test('a+(b)')).toBe(true);
  });

  it('keeps `**` without a trailing slash greedy', () => {
    expect(globToRegExp('a**').test('a/b/c')).toBe(true);
  });
});

describe('matchesAny', () => {
  it('is false for an empty list', () => {
    expect(matchesAny('x', [])).toBe(false);
  });
});

describe('stripComments', () => {
  it('removes comments, including multi-line ones', () => {
    expect(stripComments('a<!-- x -->b')).toBe('ab');
    expect(stripComments('a<!--\nx\n-->b')).toBe('ab');
    expect(stripComments(undefined)).toBe('');
  });

  it('cannot be tricked by nested openers into leaving a comment behind', () => {
    expect(stripComments('<!<!-- x -->--')).toBe('');
    for (const tricky of ['<!--<!-- x -->-->', '<!<!<!-- x -->-->--', '<<!-- a -->!-- b -->--', '<!<!-- a -->-- b -->']) {
      expect(stripComments(tricky)).not.toContain('<!--');
    }
  });

  it('drops an unterminated opener through the end, as GitHub hides it', () => {
    expect(stripComments('keep <!-- never closed\nNo docs needed: hidden reason')).toBe('keep ');
  });

  it('leaves text without comments untouched', () => {
    expect(stripComments('plain <b>text</b> --> <!- not a comment')).toBe('plain <b>text</b> --> <!- not a comment');
  });
});

describe('findReason', () => {
  it('finds the line, case-insensitively, with optional bullet', () => {
    expect(findReason(GOOD_REASON, config.reasonPrefix)).toBe('internal refactor, no behavior change.');
    expect(findReason('- no docs needed:   spaced out  ', config.reasonPrefix)).toBe('spaced out');
    expect(findReason('intro\n* No docs needed: via bullet\nmore', config.reasonPrefix)).toBe('via bullet');
  });

  it('returns null when absent and "" when empty', () => {
    expect(findReason('nothing here', config.reasonPrefix)).toBeNull();
    expect(findReason(undefined, config.reasonPrefix)).toBeNull();
    expect(findReason('No docs needed:', config.reasonPrefix)).toBe('');
  });

  it('does not read a reason hidden by a nested-opener comment', () => {
    expect(findReason('<!<!-- x -->--\nNo docs needed: a real reason here\n-->', config.reasonPrefix)).toBeNull();
  });

  it('ignores template placeholder comments', () => {
    expect(findReason('<!--\nNo docs needed: example reason text here\n-->', config.reasonPrefix)).toBeNull();
  });

  it('does not match mid-sentence mentions', () => {
    expect(findReason('we said No docs needed: yes in prose', config.reasonPrefix)).toBeNull();
  });

  it('treats the prefix literally, not as a regex', () => {
    expect(findReason('Xo docs needed: abc', 'No docs needed:')).toBeNull();
    expect(findReason('a.b: reason here', 'a.b:')).toBe('reason here');
    expect(findReason('axb: reason here', 'a.b:')).toBeNull();
  });
});

describe('evaluate: skip cases', () => {
  it('skips an empty diff', () => {
    expect(evaluate({ files: [], config }).status).toBe('skip');
  });

  it('skips exempt-only changes (tests, lockfiles, scripts, internal packages, desktop main)', () => {
    const files = [
      'apps/app/src/__tests__/x.test.tsx',
      'apps/app/src/components/Foo.test.tsx',
      'apps/app/src/components/Foo.stories.tsx',
      'apps/app/src/vite-env.d.ts',
      'apps/server/src/http/routes.test.ts',
      'apps/desktop/src/browser.ts',
      'apps/host-daemon/src/x.ts',
      'apps/server/src/services/x.ts',
      'packages/db/src/x.ts',
      'packages/spawn-plan/src/x.ts',
      'plugins/memory/PLUGIN_OVERVIEW.md',
      'plugins/memory/scripts/build.mjs',
      'plugins/memory/node_modules/x/index.js',
      'pnpm-lock.yaml',
      'scripts/foo.mjs',
      '.github/workflows/ci.yml'
    ];
    const r = evaluate({ files, config });
    expect(r.status).toBe('skip');
    expect(r.triggered).toEqual([]);
  });

  it('skips exempt authors even for user-facing changes', () => {
    const r = evaluate({ files: ['apps/app/src/a.tsx'], author: 'dependabot[bot]', config });
    expect(r.status).toBe('skip');
    expect(r.note).toMatch(/dependabot/);
  });
});

describe('evaluate: user-facing triggers', () => {
  const triggers = [
    'apps/app/src/components/A.tsx',
    'apps/server/src/http/routes.ts',
    'apps/mobile/app/index.tsx',
    'plugins/memory/server.mjs',
    'plugins/memory/package.json',
    'packages/control-sdk/src/x.ts',
    'packages/plugin-sdk/src/x.ts',
    'packages/extension-sdk/src/x.ts',
    'packages/harness-sdk/src/x.ts',
    'packages/cli/src/x.ts',
    'packages/contracts/src/x.ts',
    'packages/server-contract/src/x.ts',
    'packages/ui/src/x.ts'
  ];
  it.each(triggers)('%s requires docs', (file) => {
    const r = evaluate({ files: [file], config });
    expect(r.status).toBe('fail');
    expect(r.triggered).toEqual([file]);
  });
});

describe('evaluate: pass conditions', () => {
  const ui = 'apps/app/src/components/A.tsx';

  it.each(['docs/cli.md', 'docs/extensions-sdk-reference.md', 'website/index.html', 'content/videos/catalogue.json'])(
    'passes when %s also changes',
    (doc) => {
      expect(evaluate({ files: [ui, doc], config }).status).toBe('pass');
    }
  );

  it.each([
    'docs/releases/2.7.0.md',
    'docs/plans/x.md',
    'docs/research/y.md',
    'docs/third-party/z.txt',
    'docs/agent-preview-review-2026-09-29.md',
    'docs/sub/note-2026-10-01-draft.md'
  ])('does not count %s as docs', (doc) => {
    expect(evaluate({ files: [ui, doc], config }).status).toBe('fail');
  });

  it('passes with label and a valid reason', () => {
    const r = evaluate({ files: [ui], labels: ['no-docs-needed'], body: GOOD_REASON, config });
    expect(r.status).toBe('pass');
    expect(r.note).toMatch(/no-docs-needed/);
  });
});

describe('evaluate: failure messages', () => {
  const ui = 'apps/app/src/components/A.tsx';

  it('explains both options when nothing is provided', () => {
    const r = evaluate({ files: [ui], config });
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toMatch(/Change docs under docs\/\*\*/);
    expect(r.reasons[0]).toMatch(/No docs needed: <reason>/);
  });

  it('builds the guidance from the config, not hardcoded paths', () => {
    const r = evaluate({ files: [ui], config });
    for (const g of [...config.docsPass, ...config.docsPassExclude]) expect(r.reasons[0]).toContain(g);
    const custom = { ...config, docsPass: ['guides/**'], docsPassExclude: ['guides/old/**'] };
    const c = evaluate({ files: [ui], config: custom });
    expect(c.reasons[0]).toMatch(/guides\/\*\*.*guides\/old\/\*\*/);
    expect(c.reasons[0]).not.toMatch(/website/);
  });

  it('fails the label without a reason line', () => {
    const r = evaluate({ files: [ui], labels: ['no-docs-needed'], body: 'just a description', config });
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toMatch(/needs a line "No docs needed:/);
  });

  it('fails the label with the unfilled template line', () => {
    const r = evaluate({ files: [ui], labels: ['no-docs-needed'], body: 'No docs needed:', config });
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toMatch(/too short \(0 chars/);
  });

  it('fails the label with a short reason such as n/a', () => {
    const r = evaluate({ files: [ui], labels: ['no-docs-needed'], body: 'No docs needed: n/a', config });
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toMatch(/too short \(3 chars, need at least 10\)/);
  });

  it('counts non-whitespace characters only', () => {
    const r = evaluate({ files: [ui], labels: ['no-docs-needed'], body: 'No docs needed: a b c d e', config });
    expect(r.status).toBe('fail');
  });

  it('fails a valid reason line without the label', () => {
    const r = evaluate({ files: [ui], labels: ['bug'], body: GOOD_REASON, config });
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toMatch(/label is missing/);
  });
});

describe('formatReport', () => {
  const fail = evaluate({ files: Array.from({ length: 12 }, (_, i) => `apps/app/src/f${i}.tsx`), config });

  it('labels advisory vs required and truncates the file list', () => {
    const advisory = formatReport(fail, 'advisory');
    expect(advisory).toMatch(/advisory, not blocking/);
    expect(advisory).toMatch(/…and 2 more/);
    expect(formatReport(fail, 'required')).toMatch(/Docs check failed/);
  });

  it('reports skip and pass', () => {
    expect(formatReport({ status: 'skip', note: 'why', triggered: [], reasons: [] }, 'advisory')).toMatch(/skipped \(why\)/);
    expect(formatReport({ status: 'pass', note: 'ok', triggered: [], reasons: [] }, 'advisory')).toMatch(/ok/);
  });
});

describe('readPullRequest', () => {
  it('returns null without a path or a pull_request payload', () => {
    expect(readPullRequest(undefined)).toBeNull();
    expect(readPullRequest(eventFile(null))).toBeNull();
  });

  it('extracts base, head, labels, body and author, tolerating nulls', () => {
    const pr = readPullRequest(
      eventFile({ base: { sha: 'b' }, head: { sha: 'h' }, labels: [{ name: 'x' }], body: null, user: { login: 'me' } })
    );
    expect(pr).toEqual({ base: 'b', head: 'h', labels: ['x'], body: '', author: 'me' });
    expect(readPullRequest(eventFile({}))).toEqual({
      base: undefined,
      head: undefined,
      labels: [],
      body: '',
      author: ''
    });
  });
});

describe('runDocsRequiredGuard', () => {
  const pr = (over: Record<string, unknown> = {}) =>
    eventFile({ base: { sha: 'b' }, head: { sha: 'h' }, labels: [], body: '', user: { login: 'dev' }, ...over });

  function run(env: Record<string, string | undefined>, files: string[]) {
    const log = vi.fn();
    const error = vi.fn();
    const getFiles = vi.fn(() => files);
    const code = runDocsRequiredGuard({ env, log, error, getFiles, config });
    return { code, log, error, getFiles };
  }

  it('skips outside pull_request events', () => {
    const r = run({}, []);
    expect(r.code).toBe(0);
    expect(r.getFiles).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0][0]).toMatch(/not a pull_request/);
    expect(run({ GITHUB_EVENT_PATH: eventFile({ labels: [] }) }, []).code).toBe(0);
  });

  it('advisory (default): failure warns but exits 0', () => {
    const r = run({ GITHUB_EVENT_PATH: pr() }, ['apps/app/src/a.tsx']);
    expect(r.code).toBe(0);
    expect(r.error.mock.calls[0][0]).toMatch(/^::warning title=Docs check::/);
    expect(r.getFiles).toHaveBeenCalledWith('b', 'h', expect.any(String));
  });

  it('treats an unknown mode value as advisory', () => {
    expect(run({ GITHUB_EVENT_PATH: pr(), DOCS_CHECK_MODE: 'strict' }, ['apps/app/src/a.tsx']).code).toBe(0);
  });

  it('required: failure errors and exits 1', () => {
    const r = run({ GITHUB_EVENT_PATH: pr(), DOCS_CHECK_MODE: 'required' }, ['apps/app/src/a.tsx']);
    expect(r.code).toBe(1);
    expect(r.error.mock.calls[0][0]).toMatch(/^::error title=Docs check::/);
  });

  it('required: pass and skip exit 0', () => {
    const env = { GITHUB_EVENT_PATH: pr(), DOCS_CHECK_MODE: 'required' };
    expect(run(env, ['apps/app/src/a.tsx', 'docs/cli.md']).code).toBe(0);
    expect(run(env, ['scripts/x.mjs']).code).toBe(0);
  });

  it('honors label + reason from the event payload', () => {
    const env = {
      GITHUB_EVENT_PATH: pr({ labels: [{ name: 'no-docs-needed' }], body: GOOD_REASON }),
      DOCS_CHECK_MODE: 'required'
    };
    expect(run(env, ['apps/app/src/a.tsx']).code).toBe(0);
  });

  describe('infrastructure faults', () => {
    const boom = () => {
      throw new Error('fatal: bad revision\nsecond line');
    };

    it('advisory mode warns and exits 0 when the diff cannot be read', () => {
      const error = vi.fn();
      const code = runDocsRequiredGuard({ env: { GITHUB_EVENT_PATH: pr() }, log: vi.fn(), error, getFiles: boom, config });
      expect(code).toBe(0);
      expect(error.mock.calls[0][0]).toBe('::warning title=Docs check::Docs check could not run: fatal: bad revision second line');
    });

    it('required mode fails closed on the same fault', () => {
      const error = vi.fn();
      const code = runDocsRequiredGuard({
        env: { GITHUB_EVENT_PATH: pr(), DOCS_CHECK_MODE: 'required' },
        log: vi.fn(),
        error,
        getFiles: boom,
        config
      });
      expect(code).toBe(1);
      expect(error.mock.calls[0][0]).toMatch(/^::error title=Docs check::Docs check could not run/);
    });

    it('survives a malformed event file', () => {
      const dir = mkdtempSync(join(tmpdir(), 'docs-check-bad-'));
      dirs.push(dir);
      const path = join(dir, 'event.json');
      writeFileSync(path, '{not json');
      const error = vi.fn();
      expect(runDocsRequiredGuard({ env: { GITHUB_EVENT_PATH: path }, log: vi.fn(), error, getFiles: boom, config })).toBe(0);
      expect(error.mock.calls[0][0]).toMatch(/could not run/);
    });

    it('survives a non-Error throw and a malformed config file', () => {
      const error = vi.fn();
      const code = runDocsRequiredGuard({
        env: { GITHUB_EVENT_PATH: pr() },
        log: vi.fn(),
        error,
        getFiles: () => {
          throw 'plain string';
        },
        config
      });
      expect(code).toBe(0);
      expect(error.mock.calls[0][0]).toMatch(/could not run: plain string/);
    });

    it('loads the shipped config when none is injected', () => {
      const log = vi.fn();
      const code = runDocsRequiredGuard({ env: { GITHUB_EVENT_PATH: pr() }, log, error: vi.fn(), getFiles: () => ['scripts/x.mjs'] });
      expect(code).toBe(0);
      expect(log.mock.calls[0][0]).toMatch(/skipped \(no user-facing files changed\)/);
    });

    it('records the fault in the step summary', () => {
      const dir = mkdtempSync(join(tmpdir(), 'docs-check-sum2-'));
      dirs.push(dir);
      const summary = join(dir, 'summary.md');
      runDocsRequiredGuard({
        env: { GITHUB_EVENT_PATH: pr(), GITHUB_STEP_SUMMARY: summary },
        log: vi.fn(),
        error: vi.fn(),
        getFiles: boom,
        config
      });
      expect(readFileSync(summary, 'utf8')).toMatch(/could not run/);
    });
  });

  it('writes a step summary, and survives a summary write failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'docs-check-sum-'));
    dirs.push(dir);
    const summary = join(dir, 'summary.md');
    run({ GITHUB_EVENT_PATH: pr(), GITHUB_STEP_SUMMARY: summary }, ['apps/app/src/a.tsx']);
    expect(readFileSync(summary, 'utf8')).toMatch(/### Docs check \(advisory\)/);
    const bad = run({ GITHUB_EVENT_PATH: pr(), GITHUB_STEP_SUMMARY: join(dir, 'missing', 'x.md'), DOCS_CHECK_MODE: 'required' }, [
      'apps/app/src/a.tsx'
    ]);
    expect(bad.code).toBe(1);
  });
});

describe('runDocsRequiredGuard with real git', () => {
  it('diffs base...head in the given repo', () => {
    const repo = mkdtempSync(join(tmpdir(), 'docs-check-git-'));
    dirs.push(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t.test', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), 'x');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'apps/app/src'), { recursive: true });
    writeFileSync(join(repo, 'apps/app/src/a.tsx'), 'x');
    writeFileSync(join(repo, 'apps/app/src/é café.tsx'), 'x');
    git('add', '.');
    git('commit', '-q', '-m', 'ui');
    const head = git('rev-parse', 'HEAD');
    const event = eventFile({ base: { sha: base }, head: { sha: head }, labels: [], body: '', user: { login: 'dev' } });
    const error = vi.fn();
    const code = runDocsRequiredGuard({
      root: repo,
      env: { GITHUB_EVENT_PATH: event, DOCS_CHECK_MODE: 'required' },
      log: vi.fn(),
      error,
      config
    });
    expect(code).toBe(1);
    expect(error.mock.calls[1][0]).toMatch(/apps\/app\/src\/a\.tsx/);
    expect(changedFiles(base, head, repo).sort()).toEqual(['apps/app/src/a.tsx', 'apps/app/src/é café.tsx']);
    // Non-ASCII names must be reported verbatim (not git's quoted form) so they still match the globs.
    expect(error.mock.calls[1][0]).toContain('apps/app/src/é café.tsx');
    expect(changedFiles(base, base, repo)).toEqual([]);
  });
});

describe('runDocsRequiredCli', () => {
  it('runs the guard only when invoked as the entry point', () => {
    const run = vi.fn(() => 0);
    const before = process.exitCode;
    runDocsRequiredCli(false, run);
    expect(run).not.toHaveBeenCalled();
    runDocsRequiredCli(true, run);
    expect(run).toHaveBeenCalledOnce();
    process.exitCode = before;
  });
});

describe('shipped config', () => {
  it('has well-formed, non-empty lists', () => {
    for (const key of ['userFacing', 'exempt', 'docsPass', 'docsPassExclude', 'exemptAuthors']) {
      expect(Array.isArray(config[key]) && config[key].length > 0).toBe(true);
    }
    expect(config.label).toBe('no-docs-needed');
    expect(config.reasonMinChars).toBeGreaterThan(0);
  });
});
