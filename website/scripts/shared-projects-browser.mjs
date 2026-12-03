// Run on demand with the repository's installed Node SQLite ABI and Chromium:
// node --test website/scripts/shared-projects-browser.mjs
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const website = join(repo, 'website');

function prepareWebsite(dir) {
  const app = join(dir, 'website');
  mkdirSync(app);
  for (const entry of [
    'app',
    'lib',
    'connect',
    'slack',
    'drizzle',
    'relay',
    'content',
    'public',
    'package.json',
    'tsconfig.json',
    'next-env.d.ts',
    'next.config.mjs',
    'middleware.ts'
  ]) {
    cpSync(join(website, entry), join(app, entry), { recursive: true });
  }
  symlinkSync(join(website, 'node_modules'), join(app, 'node_modules'), 'junction');
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'junction');
  // Next's test fixture hook keeps public font services outside this test.
  const font = join(website, 'node_modules/next/dist/next-devtools/server/font/geist-latin.woff2');
  const css =
    "/* latin */\n@font-face {font-family: 'Fixture'; font-style: normal; font-weight: 100 900; src: url(" +
    font.replaceAll('\\', '/') +
    ") format('woff2');}";
  writeFileSync(join(dir, 'fonts.cjs'), 'module.exports = new Proxy({}, {get: () => ' + JSON.stringify(css) + '});');
  return app;
}

function createAccounts(dir, secret) {
  const db = new Database(join(dir, 'accounts.sqlite'));
  try {
    const migrations = join(website, 'drizzle/sqlite');
    for (const name of readdirSync(migrations)
      .filter((f) => f.endsWith('.sql'))
      .sort())
      db.exec(readFileSync(join(migrations, name), 'utf8'));
    return ['Owner', 'Reviewer', 'Team Reader'].map((name) => {
      const id = randomUUID();
      const session = randomUUID();
      db.prepare('INSERT INTO users (id,github_login,created_at) VALUES (?,?,?)').run(id, name, Date.now());
      db.prepare('INSERT INTO sessions (id,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(
        session,
        id,
        Date.now(),
        Date.now() + 3_600_000
      );
      return { id, cookie: session + '.' + createHmac('sha256', secret).update(session).digest('base64url') };
    });
  } finally {
    db.close();
  }
}

// Opt in to a disposable local object store to exercise a real cross-origin PUT.
async function startTestStorage() {
  if (process.env.ZCC_CONNECT_TEST_LARGE_FILES !== '1') return;
  const run = promisify(execFile);
  const docker = args => run('docker', args, { timeout: 45_000 });
  const name = 'zana-project-files-' + randomUUID();
  const image = 'minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e';
  const accessKeyId = 'project-test';
  const secretAccessKey = randomBytes(24).toString('hex');
  const stop = () => docker(['rm', '-f', name]);
  try {
    await docker(['run', '-d', '--rm', '--pull=never', '--name', name, '-p', '127.0.0.1::9000',
      '-e', 'MINIO_ROOT_USER=' + accessKeyId, '-e', 'MINIO_ROOT_PASSWORD=' + secretAccessKey, image, 'server', '/data']);
    const { stdout } = await docker(['port', name, '9000/tcp']);
    const endpoint = 'http://' + stdout.trim();
    assert.equal(new URL(endpoint).hostname, '127.0.0.1');
    const { S3Client, CreateBucketCommand } = await import('@aws-sdk/client-s3');
    const region = 'us-east-1', bucket = 'project-tests';
    const client = new S3Client({ region, endpoint, credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true });
    try {
      const deadline = Date.now() + 30_000;
      while (!(await fetch(endpoint + '/minio/health/ready').catch(() => null))?.ok) {
        if (Date.now() >= deadline) throw Error('Local object store did not start');
        await delay(250);
      }
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } finally { client.destroy(); }
    return { stop, env: { PROJECT_FILES_S3_BUCKET: bucket, PROJECT_FILES_S3_REGION: region, PROJECT_FILES_S3_ENDPOINT: endpoint,
      AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } };
  } catch (error) {
    try { await stop(); } catch (cleanupError) {
      if (!/no such container/i.test(cleanupError.stderr ?? '')) {
        throw new Error('Could not reconcile the disposable Docker container ' + name, { cause: cleanupError });
      }
    }
    throw error;
  }
}

function visit(page, url) {
  return page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
}

async function testLargeFile(owner, reviewer, storage, dir, projectId, origin) {
  // A disk-backed fixture also exercises browser uploads above Playwright's in-memory file limit.
  const path = join(dir, 'release-assets.bin');
  const chunk = randomBytes(1024 * 1024);
  const digest = createHash('sha256');
  const fd = openSync(path, 'wx');
  try {
    for (let i = 0; i < 100; i++) { writeSync(fd, chunk); digest.update(chunk); }
  } finally { closeSync(fd); }
  await visit(owner, origin + '/projects/?' + new URLSearchParams({ project: projectId }));
  await owner.getByText('Upload a file', { exact: true }).click();
  await owner.getByLabel(/Local file.*100 MiB/).setInputFiles(path);
  const put = owner.waitForResponse(res => res.request().method() === 'PUT' &&
    new URL(res.url()).origin === storage.env.PROJECT_FILES_S3_ENDPOINT, { timeout: 90_000 });
  await owner.getByRole('button', { name: 'Publish file' }).click();
  assert.equal((await put).status(), 200);
  await owner.getByRole('button', { name: 'Copy version link' }).click();
  await expect(owner.getByRole('button', { name: 'Version link copied' })).toBeVisible();
  await visit(reviewer, await owner.evaluate(() => navigator.clipboard.readText()));
  const link = reviewer.getByRole('link', { name: 'Download file' });
  const url = new URL(await link.getAttribute('href'), origin);
  assert.equal(url.origin, origin);
  const [download] = await Promise.all([reviewer.waitForEvent('download'), link.click()]);
  const received = createHash('sha256');
  let count = 0;
  for await (const bytes of createReadStream(await download.path())) { received.update(bytes); count += bytes.length; }
  assert.equal(count, 100 * 1024 * 1024);
  assert.equal(received.digest('hex'), digest.digest('hex'));
  return url.href;
}

// Opt in after building the CLI. Browser-issued keys are the only credentials the child receives.
async function testAssetCli(owner, dir, origin, projectId, hasLargeFile) {
  const run = promisify(execFile);
  const issue = async (name, scope) => {
    await owner.getByLabel('Agent name', { exact: true }).fill(name);
    await owner.getByLabel('File permissions').selectOption(scope);
    await owner.getByRole('button', { name: 'Create agent key' }).click();
    const field = owner.getByLabel('Key for ' + name, { exact: true });
    await expect(field).toBeVisible();
    const key = await field.inputValue();
    await owner.getByRole('button', { name: 'Hide key' }).click();
    return async (...args) => {
      const env = { HOME: dir, PATH: process.env.PATH, ZCC_ASSET_TOKEN: key, ZCC_ASSET_ORIGIN: origin };
      const result = await run(process.execPath, [join(repo, 'packages/cli/dist/bin/zcc'), 'assets', ...args, '--json'],
        { cwd: dir, env, timeout: 120_000 });
      return JSON.parse(result.stdout);
    };
  };
  const writer = await issue('Account writer', 'write');
  const reader = await issue('Account reader', 'read');
  const project = await reader('project');
  assert.equal(project.id, projectId);
  assert.equal(project.scope, 'read');
  const source = join(dir, 'proposal.bin');
  const bytes = Buffer.from([0, 255, 4]);
  writeFileSync(source, bytes);
  const file = await writer('publish', source, '--path', 'sales/proposal.bin');
  assert.equal((await reader('list', '--directory', 'sales')).files[0].id, file.id);
  await assert.rejects(reader('publish', source, '--path', 'denied.bin'), { code: 5 });
  writeFileSync(source, 'updated');
  const next = await writer('revise', file.id, source, '--expected-version', '1');
  assert.equal(next.version, 2);
  writeFileSync(source, 'stale');
  await assert.rejects(writer('revise', file.id, source, '--expected-version', '1'), { code: 4 });
  const detail = await writer('comment', file.id, '--version', '2', '--body', 'Pricing reviewed');
  const history = await reader('history', file.id);
  assert.deepEqual(history.versions.map(v => v.version), [2, 1]);
  assert.equal(history.versions[0].authorId, detail.authorId);
  const latest = await reader('show', file.id);
  assert.equal(latest.comments[0].body, 'Pricing reviewed');
  const output = join(dir, 'original.bin');
  await reader('download', file.id, '--version', '1', '--out', output);
  assert.deepEqual(readFileSync(output), bytes);
  await assert.rejects(reader('download', file.id, '--out', output), { code: 1 });
  assert.deepEqual(readFileSync(output), bytes);
  if (hasLargeFile) {
    const id = randomUUID();
    const publish = () => writer('revise', file.id, join(dir, 'release-assets.bin'), '--expected-version', '2', '--request-id', id);
    const large = await publish();
    assert.equal(large.version, 3);
    assert.equal(large.byteCount, 100 * 1024 * 1024);
    assert.equal((await publish()).version, 3);
    const result = await reader('download', file.id, '--version', '3', '--out', join(dir, 'verified-100mib.bin'));
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(join(dir, 'release-assets.bin'))) digest.update(chunk);
    assert.equal(result.sha256, digest.digest('hex'));
  }
  await owner.getByRole('button', { name: 'Revoke key for Account reader' }).click();
  await expect(owner.getByRole('button', { name: 'Revoke key for Account reader' })).toHaveCount(0);
  await assert.rejects(reader('show', file.id), { code: 5 });
  assert.equal((await writer('show', file.id)).id, file.id);
}

async function startNext(dir, app, secret, storageEnv) {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const origin = 'http://localhost:' + port;
  const child = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: app,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: [dirname(process.execPath), process.env.PATH].join(process.platform === 'win32' ? ';' : ':'),
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: dir,
        TMPDIR: dir,
        BROWSER: 'none',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: join(dir, 'fonts.cjs'),
        PUBLIC_BASE_URL: origin,
        CONNECT_DOMAIN: 'connect.example.test',
        DATABASE_URL: 'file:' + join(dir, 'accounts.sqlite'),
        SESSION_SECRET: secret,
        ...storageEnv
      }
    }
  );
  let log = '';
  const record = (chunk) => {
    log = (log + chunk).slice(-4000);
  };
  child.stderr.on('data', record);
  child.stdout.on('data', record);
  const exited = new Promise((resolve) => {
    child.on('exit', resolve);
    child.on('error', resolve);
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([exited, delay(4000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  };
  try {
    const deadline = Date.now() + 75_000;
    while (Date.now() < deadline && child.exitCode === null) {
      const res = await fetch(origin + '/api/connect/collaboration/home/', { signal: AbortSignal.timeout(2500) }).catch(
        () => null
      );
      if (res?.status === 401) return { origin, stop };
      await delay(250);
    }
    throw Error('Connect never reached its authenticated HTTP entry point.\n' + log);
  } catch (e) {
    await stop();
    throw e;
  }
}

test(
  'Connect shares private Project files, delegates team sharing, and keeps team assets on the roster',
  { timeout: 360_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zana-project-sharing-'));
    let server, browser, storage;
    try {
      const secret = randomBytes(32).toString('hex');
      const users = createAccounts(dir, secret);
      storage = await startTestStorage();
      server = await startNext(dir, prepareWebsite(dir), secret, storage?.env);
      browser = await chromium.launch(
        existsSync(chromium.executablePath()) ? { executablePath: chromium.executablePath() } : { channel: 'chrome' }
      );

      const openAccount = async (user) => {
        const context = await browser.newContext({
          acceptDownloads: true,
          permissions: ['clipboard-read', 'clipboard-write']
        });
        const allowed = new Set([server.origin, storage?.env.PROJECT_FILES_S3_ENDPOINT]);
        await context.route(/^https?:/, route => allowed.has(new URL(route.request().url()).origin)
          ? route.continue() : route.abort());
        await context.addCookies([
          { name: 'zcc_session', value: user.cookie, url: server.origin, httpOnly: true, sameSite: 'Lax' }
        ]);
        const page = await context.newPage();
        page.setDefaultTimeout(30_000);
        await visit(page, server.origin + '/projects/');
        return page;
      };
      const [owner, reviewer, teamReader] = await Promise.all(users.map(openAccount));
      await owner.getByLabel('Organization name').fill('Harbor Engineering');
      await owner.getByRole('button', { name: 'Create organization' }).click();
      await owner.getByRole('button', { name: 'People', exact: true }).click();
      await owner.getByLabel('Connect account ID').fill(users[1].id);
      await owner.getByLabel('Invitation role').selectOption('operator');
      await owner.getByRole('button', { name: 'Send invitation' }).click();
      await expect(owner.getByRole('heading', { name: 'Pending invitations' })).toBeVisible();
      await reviewer.getByRole('button', { name: 'Refresh', exact: true }).click();
      await reviewer.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(reviewer.getByRole('heading', { name: 'Harbor Engineering' })).toBeVisible();

      await owner.getByRole('button', { name: 'Projects', exact: true }).click();
      await owner.getByText('New Project', { exact: true }).click();
      await owner.getByLabel('Project name').fill('Private release review');
      await owner.getByLabel('Visibility').selectOption('private');
      await owner.getByRole('button', { name: 'Create Project' }).click();
      await expect(owner.getByRole('heading', { name: 'Private release review' })).toBeVisible();
      await visit(reviewer, owner.url());
      const denied = reviewer.getByRole('alert').filter({ hasText: 'unavailable' });
      await expect(denied).toBeVisible();

      await owner.getByRole('button', { name: 'Project access', exact: true }).click();
      await owner.getByLabel('Organization member').selectOption(users[1].id);
      await owner.getByRole('button', { name: 'Grant Project access' }).click();
      const revoke = owner.getByRole('button', { name: 'Revoke grant for Reviewer' });
      await expect(revoke).toBeVisible();
      await owner.getByRole('button', { name: 'Files', exact: true }).click();
      await owner.getByText('Upload a file', { exact: true }).click();
      const bytes = Buffer.from('# Release\n\nReview the server schema.\n');
      await owner
        .getByLabel(/Local file/)
        .setInputFiles({ name: 'release.md', mimeType: 'text/markdown', buffer: bytes });
      await owner.getByLabel('Destination path in Project root').fill('docs/release.md');
      await owner.getByRole('button', { name: 'Publish file' }).click();
      await owner.getByRole('button', { name: 'Copy version link' }).click();
      await expect(owner.getByRole('button', { name: 'Version link copied' })).toBeVisible();
      const sharedLink = await owner.evaluate(() => navigator.clipboard.readText());
      await visit(reviewer, sharedLink);
      await reviewer.getByRole('button', { name: 'Preview text' }).click();
      await expect(reviewer.locator('pre')).toContainText('Review the server schema.');
      const link = reviewer.getByRole('link', { name: 'Download file' });
      const fileUrl = new URL(await link.getAttribute('href'), server.origin).href;
      const [download] = await Promise.all([reviewer.waitForEvent('download'), link.click()]);
      assert.deepEqual(readFileSync(await download.path()), bytes);

      await reviewer.getByLabel('Comment on v1').fill('Reviewed revision one.');
      await reviewer.getByRole('button', { name: 'Post comment' }).click();
      await expect(reviewer.getByText('Reviewed revision one.', { exact: true })).toBeVisible();
      await owner.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(owner.getByText('Reviewed revision one.', { exact: true })).toBeVisible();

      const revisedBytes = Buffer.from('# Release\n\nThe server schema has been approved.\n');
      await reviewer.getByText('Publish a new version', { exact: true }).click();
      const revisionForm = reviewer.locator('form').filter({
        has: reviewer.getByRole('button', { name: 'Publish version', exact: true })
      });
      await revisionForm.getByLabel(/Local file/).setInputFiles({
        name: 'release.md',
        mimeType: 'text/markdown',
        buffer: revisedBytes
      });
      await revisionForm.getByRole('button', { name: 'Publish version' }).click();
      await expect(reviewer.getByLabel('Version', { exact: true })).toHaveValue('2');
      await reviewer.getByRole('button', { name: 'Copy version link' }).click();
      await expect(reviewer.getByRole('button', { name: 'Version link copied' })).toBeVisible();
      const revisedLink = await reviewer.evaluate(() => navigator.clipboard.readText());
      const original = new URL(sharedLink).searchParams;
      const revised = new URL(revisedLink).searchParams;
      assert.equal(original.get('version'), '1');
      assert.equal(revised.get('file'), original.get('file'));
      assert.equal(revised.get('project'), original.get('project'));
      assert.equal(revised.get('version'), '2');

      // Submit the owner's revision-one edit after the reviewer has published revision two.
      const stale = await owner.request.post(server.origin + '/api/connect/collaboration/publish/', {
        headers: { Origin: server.origin },
        data: {
          projectId: original.get('project'),
          fileId: original.get('file'),
          path: 'docs/release.md',
          expectedVersion: 1,
          contentBase64: Buffer.from('An older draft').toString('base64')
        }
      });
      assert.equal(stale.status(), 409);
      assert.equal((await stale.json()).error, 'file_version_conflict');
      await visit(owner, revisedLink);
      await expect(owner.getByRole('option', { name: 'v2 · latest' })).toHaveCount(1);
      const revisedDownloadLink = owner.getByRole('link', { name: 'Download file' });
      const revisedFileUrl = new URL(await revisedDownloadLink.getAttribute('href'), server.origin).href;
      const revisedDownload = await owner.request.get(revisedFileUrl);
      assert.equal(revisedDownload.status(), 200);
      assert.deepEqual(await revisedDownload.body(), revisedBytes);
      await visit(reviewer, sharedLink);
      await expect(reviewer.getByLabel('Version', { exact: true })).toHaveValue('1');
      await expect(reviewer.getByText('Reviewed revision one.', { exact: true })).toBeVisible();
      const originalDownload = await reviewer.request.get(fileUrl);
      assert.equal(originalDownload.status(), 200);
      assert.deepEqual(await originalDownload.body(), bytes);

      const largeUrl = storage && await testLargeFile(owner, reviewer, storage, dir, original.get('project'), server.origin);
      await owner.getByRole('button', { name: 'Project access', exact: true }).click();
      if (process.env.ZCC_CONNECT_TEST_ASSET_CLI === '1') {
        await testAssetCli(owner, dir, server.origin, original.get('project'), Boolean(storage));
      }
      await revoke.click();
      await expect(revoke).toHaveCount(0);
      await visit(reviewer, sharedLink);
      await expect(denied).toBeVisible();
      assert.equal((await reviewer.request.get(fileUrl)).status(), 404);
      assert.equal((await reviewer.request.get(revisedFileUrl)).status(), 404);
      if (largeUrl) assert.equal((await reviewer.request.get(largeUrl)).status(), 404);
      await expect(link).toHaveCount(0);

      await owner.getByRole('button', { name: '‹ Harbor Engineering', exact: true }).click();
      await owner.getByRole('button', { name: 'People', exact: true }).click();
      await owner.getByLabel('Connect account ID').fill(users[2].id);
      await owner.getByLabel('Invitation role').selectOption('viewer');
      await owner.getByRole('button', { name: 'Send invitation' }).click();
      await expect(owner.getByText(new RegExp(users[2].id))).toBeVisible();
      await teamReader.getByRole('button', { name: 'Refresh', exact: true }).click();
      await teamReader.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(teamReader.getByRole('heading', { name: 'Harbor Engineering' })).toBeVisible();

      await owner.getByRole('button', { name: 'Teams', exact: true }).click();
      const createTeam = async (name, memberId) => {
        const nameField = owner.getByLabel('Team name', { exact: true }).first();
        if (!(await nameField.isVisible())) await owner.getByText('New team', { exact: true }).click();
        await nameField.fill(name);
        await owner.getByRole('button', { name: 'Create team', exact: true }).click();
        const team = owner.getByRole('region', { name, exact: true });
        await team.getByLabel('Add an organization member').selectOption(memberId);
        await team.getByRole('button', { name: 'Add member', exact: true }).click();
        return team;
      };
      const leads = await createTeam('Release Engineering', users[1].id);
      await leads.getByRole('button', { name: 'Make Reviewer a team lead' }).click();
      await expect(leads.getByText('Lead', { exact: true })).toBeVisible();
      const readers = await createTeam('Reviewers', users[2].id);
      await expect(readers.locator('strong', { hasText: /^Team Reader$/ })).toBeVisible();

      await owner.getByRole('button', { name: 'Projects', exact: true }).click();
      await owner.getByRole('button', { name: 'Private release review', exact: true }).click();
      await owner.getByRole('button', { name: 'Project access', exact: true }).click();
      const ownerTeamAccess = owner.getByRole('region', { name: 'Team sharing' });
      await ownerTeamAccess.getByRole('combobox', { name: 'Team', exact: true }).selectOption({ label: 'Release Engineering' });
      await ownerTeamAccess.getByLabel('Team permission').selectOption('manage_sharing');
      await ownerTeamAccess.getByRole('button', { name: 'Share with team' }).click();
      await expect(ownerTeamAccess.getByRole('button', { name: 'Revoke team grant for Release Engineering' })).toBeVisible();

      await visit(reviewer, sharedLink);
      await reviewer.getByRole('button', { name: 'Project access', exact: true }).click();
      const leadAccess = reviewer.getByRole('region', { name: 'Team sharing' });
      await expect(leadAccess.getByText('Release Engineering', { exact: true })).toBeVisible();
      await expect(reviewer.getByRole('button', { name: 'Save visibility' })).toHaveCount(0);
      await expect(reviewer.getByRole('button', { name: 'Create agent key' })).toHaveCount(0);
      await leadAccess.getByRole('combobox', { name: 'Team', exact: true }).selectOption({ label: 'Reviewers' });
      await leadAccess.getByRole('button', { name: 'Share with team' }).click();
      await expect(leadAccess.getByRole('button', { name: 'Revoke team grant for Reviewers' })).toBeVisible();
      await visit(teamReader, sharedLink);
      await expect(teamReader.getByLabel('Version', { exact: true })).toHaveValue('1');
      await expect(teamReader.getByRole('button', { name: 'Project access', exact: true })).toHaveCount(0);
      assert.equal((await teamReader.request.get(fileUrl)).status(), 200);
      await leadAccess.getByRole('button', { name: 'Revoke team grant for Reviewers' }).click();
      await expect(leadAccess.getByRole('button', { name: 'Revoke team grant for Reviewers' })).toHaveCount(0);
      assert.equal((await teamReader.request.get(fileUrl)).status(), 404);
      await ownerTeamAccess.getByRole('button', { name: 'Revoke team grant for Release Engineering' }).click();
      await expect(ownerTeamAccess.getByRole('button', { name: 'Revoke team grant for Release Engineering' })).toHaveCount(0);
      assert.equal((await reviewer.request.get(fileUrl)).status(), 404);

      await owner.getByRole('button', { name: '‹ Harbor Engineering', exact: true }).click();
      await owner.getByRole('button', { name: 'Teams', exact: true }).click();
      await owner.getByRole('button', { name: /^Release Engineering/ }).click();
      const releaseTeam = owner.getByRole('region', { name: 'Release Engineering', exact: true });
      await releaseTeam.getByLabel('Add an organization member').selectOption(users[2].id);
      await releaseTeam.getByRole('button', { name: 'Add member', exact: true }).click();
      const removeTeamReader = releaseTeam.getByRole('button', { name: 'Remove Team Reader from team' });
      await expect(removeTeamReader).toBeVisible();
      await expect(releaseTeam.getByRole('button', { name: 'Assets', exact: true })).toHaveCount(0);
      const releaseTeamUrl = owner.url();

      await visit(reviewer, releaseTeamUrl);
      await reviewer.getByRole('button', { name: 'Assets', exact: true }).click();
      await expect(reviewer.getByRole('heading', { name: 'Release Engineering assets' })).toBeVisible();
      await expect(reviewer.getByRole('heading', { name: 'Team files' })).toBeVisible();
      await expect(reviewer.getByRole('button', { name: 'Project access', exact: true })).toHaveCount(0);
      await reviewer.getByText('Upload a file', { exact: true }).click();
      await reviewer.getByLabel(/Local file/).setInputFiles({
        name: 'team-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Team release notes.')
      });
      await reviewer.getByRole('button', { name: 'Publish file' }).click();
      await reviewer.getByRole('button', { name: 'Copy version link' }).click();
      await expect(reviewer.getByRole('button', { name: 'Version link copied' })).toBeVisible();
      const teamAssetLink = await reviewer.evaluate(() => navigator.clipboard.readText());
      await visit(teamReader, teamAssetLink);
      await expect(teamReader.getByLabel('Version', { exact: true })).toHaveValue('1');
      const assetUrl = new URL(await teamReader.getByRole('link', { name: 'Download file' }).getAttribute('href'), server.origin).href;
      assert.equal(await (await teamReader.request.get(assetUrl)).text(), 'Team release notes.');
      await visit(owner, teamAssetLink);
      await expect(owner.getByRole('alert').filter({ hasText: 'unavailable' })).toBeVisible();
      await visit(owner, releaseTeamUrl);
      await removeTeamReader.click();
      await expect(removeTeamReader).toHaveCount(0);
      assert.equal((await teamReader.request.get(assetUrl)).status(), 404);
      assert.equal(await (await reviewer.request.get(assetUrl)).text(), 'Team release notes.');
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          await server?.stop();
        } finally {
          try { await storage?.stop(); } finally { rmSync(dir, { force: true, recursive: true }); }
        }
      }
    }
  }
);
