/**
 * Exact-session resume over HTTP (#860): `POST /api/v1/cli-agents` with `resumeSessionId` passes main's
 * ownership check against a seeded native history row, and the built app launches the harness with the
 * resume projection in argv. A stub Claude binary records `process.argv.slice(2)` on every launch
 * (pattern: cli-agent-restore-after-quit.spec.ts). An id with no history row for the project is refused
 * with 403 `RESUME_FORBIDDEN` and never reaches argv.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectCwd } from '../packages/domain/src/path-encoding.js';
import { test as base, expect } from './fixtures/app.js';
import { writeHomeConfig } from './fixtures/aida-p2.js';
import { makeFakeAgentBinary } from './sdk/harness.js';

const PRODUCT_PORT = 20_000 + ((process.pid + 11) % 10_000);
const PRODUCT_URL = `http://127.0.0.1:${PRODUCT_PORT}`;
const scratch = mkdtempSync(join(tmpdir(), 'zcc-http-resume-'));
const argvLog = join(scratch, 'argv.log');
const stubJs = join(scratch, 'claude-stub.cjs');
writeFileSync(stubJs, [
  "const { appendFileSync } = require('node:fs');",
  'const args = process.argv.slice(2);',
  "if (args.includes('--version')) { console.log('2.1.296 (Claude Code)'); process.exit(0); }",
  "if (args.includes('--print')) { console.log('Probe'); process.exit(0); }",
  `appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify({ cwd: process.cwd(), args }) + '\\n');`,
  'process.stdin.resume();',
  'setInterval(() => {}, 1000);'
].join('\n'));
const agent = makeFakeAgentBinary({
  profile: 'claude',
  script: `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubJs)} "$@"`
});

const launches = (): Array<{ cwd: string; args: string[] }> => existsSync(argvLog)
  ? readFileSync(argvLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { cwd: string; args: string[] })
    // Model-list probes run in the app's thread-storage; only agent launches count.
    .filter((launch) => !launch.cwd.includes('thread-storage'))
  : [];

const test = base.extend<{ projectDir: string }>({
  projectDir: async ({}, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-http-resume-project-')));
    try { await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  launchEnv: async ({ home }, use) => {
    writeHomeConfig(home, { claudeBinary: agent.path, defaultHarness: 'claude' });
    await use({ ZCC_SERVER_PORT: String(PRODUCT_PORT) });
  }
});
test.use({ e2e: true });
test.setTimeout(120_000);
test.afterAll(() => { agent.cleanup(); rmSync(scratch, { recursive: true, force: true }); });

async function post(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${PRODUCT_URL}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

test('HTTP resumeSessionId launches the harness with the resume projection once ownership passes', async ({ app, home, projectDir }) => {
  await expect.poll(async () => (await fetch(`${PRODUCT_URL}/api/v1/health`).catch(() => null))?.ok ?? false, { timeout: 30_000 }).toBe(true);
  const project = await post('/api/v1/projects', { path: projectDir });
  const projectId = (project.json.project as { id: string }).id;

  // Seed a native Claude history row owned by this project (`cwd` is the project's realpath).
  const owned = randomUUID();
  const historyDir = join(home, '.claude/projects', encodeProjectCwd(projectDir));
  mkdirSync(historyDir, { recursive: true });
  writeFileSync(join(historyDir, `${owned}.jsonl`), [
    { type: 'user', cwd: projectDir, sessionId: owned, message: { role: 'user', content: 'seeded resume row' } },
    { type: 'assistant', cwd: projectDir, sessionId: owned, message: { role: 'assistant', content: 'ok' } }
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');

  // An id with no history row is refused before any spawn.
  const stranger = randomUUID();
  const refused = await post('/api/v1/cli-agents', { projectId, profile: 'claude', resumeSessionId: stranger });
  expect(refused.status, JSON.stringify(refused.json)).toBe(403);
  expect(JSON.stringify(refused.json)).toContain('RESUME_FORBIDDEN');

  const launched = await post('/api/v1/cli-agents', { projectId, profile: 'claude', resumeSessionId: owned });
  expect(launched.status, JSON.stringify(launched.json)).toBe(201);
  await expect.poll(() => launches().some((l) => l.args.join(' ').includes(`--resume ${owned}`)), { timeout: 30_000 }).toBe(true);
  const argv = launches().find((l) => l.args.includes(owned))!.args;
  expect(argv[argv.indexOf('--resume') + 1]).toBe(owned);
  expect(launches().some((l) => l.args.includes(stranger))).toBe(false);

  const id = (launched.json.session as { id: string }).id;
  await post(`/api/v1/cli-agents/${encodeURIComponent(id)}/stop`, {});
  void app;
});
