import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { clientConfig } from './client.js';
import { Targets } from './contracts.js';
import { manage, runAccess } from './team-access.js';
import { RemoteWorker } from './worker.js';

const origin = 'https://connect.example';
const userCode = 'A'.repeat(22);
const deviceCode = 'Z'.repeat(43);
const answers = (...lines: string[]) => vi.fn(async () => lines.shift()!);

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-invite-')));
  const file = join(root, 'private.json');
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const load = (module: string) => import(`../../website/connect/${module}.mjs`);
  const { openConnectDatabase } = await load('database');
  const { createRegistry } = await load('registry');
  const { createConnectApi } = await load('http');
  const db = await openConnectDatabase(':memory:', { production: false });
  onTestFinished(() => db.close());
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,created_at BIGINT,expires_at BIGINT)');
  const sessionSecret = randomBytes(32).toString('hex');
  const registry = createRegistry(db, { domain: 'relay.example', accountUrl: origin });
  const api = createConnectApi({ db, registry, sessionSecret });
  const org = randomUUID(), projectId = randomUUID(), audience = randomUUID();
  await db.query("INSERT INTO connect_organizations VALUES($1,'Team','alice',0)", [org]);
  await db.query("INSERT INTO connect_shared_projects VALUES($1,$2,'App','organization')", [projectId, org]);
  const expiresAt = Date.now() + 3600000;
  const cookies = new Map<string, string>();
  for (const [user, role] of [['alice', 'owner'], ['bob', 'operator'], ['reader', 'viewer']]) {
    const id = randomBytes(32).toString('base64url');
    cookies.set(user, `${id}.${createHmac('sha256', sessionSecret).update(id).digest('base64url')}`);
    await db.query('INSERT INTO users VALUES($1,$1)', [user]);
    await db.query('INSERT INTO sessions VALUES($1,$2,0,$3)', [id, user, expiresAt]);
    await db.query('INSERT INTO connect_organization_members VALUES($1,$2,$3)', [org, user, role]);
  }
  const targets = new Targets();
  const revision = targets.add({ id: 'build', project: 'app', account: 'pool', provider: 'test', settings: {} }, {
    identity: 'test', description: 'test', submit: vi.fn(), observe: vi.fn()
  });
  const binding = { projectId, audience, revision };
  const worker = new RemoteWorker(':memory:', targets, 2, 10, undefined, [], {
    ...binding, origin, target: 'build', dailyLimit: 2, execution: false
  }, async (url, init) => api.dispatch(new Request(url, init)));
  onTestFinished(() => worker.close());
  const show = vi.fn();
  const probe = vi.fn(async (request: Request) => {
    expect(request.headers.has('cookie')).toBe(false);
    const body = await request.json();
    expect(body).toEqual({ target: 'build', project: 'local-app', command: { action: 'people' } });
    return Response.json(await worker.team!.request(request.headers.get('authorization')!.slice(7), body));
  });
  const browser = { user: 'alice' };
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const request = new Request(url, init);
    expect(request.redirect).toBe('error');
    expect(request.method).toBe('POST');
    if (request.url === 'http://127.0.0.1:18796/device/team') return probe(request);
    expect(request.url).toMatch(/^https:\/\/connect\.example\/api\/connect\/(desktop\/(start|poll)|collaboration\/(work-(grant|grants|revoke|login|check)|project-(link|links|unlink)))\/$/);
    expect(request.headers.has('authorization')).toBe(false);
    if (request.url.endsWith('/start/')) return Response.json({ userCode, deviceCode, expiresAt: Date.now() + 60000 });
    if (request.url.endsWith('/poll/')) {
      expect(await request.json()).toEqual({ deviceCode });
      return Response.json({ cookieValue: cookies.get(browser.user), expiresAt });
    }
    if (request.url.endsWith('/work-check/')) expect(request.headers.has('cookie')).toBe(false);
    return api.dispatch(request);
  });
  const invite = async (recipient = 'bob', role = 'run', send = transport) => {
    const result = await manage(['invite'], send, show, answers(origin, recipient, projectId, audience, revision, 'build', role, 'invite'));
    if (!('invitation' in result) || !result.invitation) throw new Error('Missing invitation');
    return result;
  };
  const accept = (issued: Awaited<ReturnType<typeof invite>>, recipient = 'bob', send = transport) => manage(['accept'], send, show,
    answers(origin, recipient, JSON.stringify(issued.invitation), 'local-app', '18796', file, issued.fingerprint));
  const revoke = (id: string) => manage(['revoke', origin, projectId, audience, revision, id], transport, show);
  return { file, root, browser, show, probe, transport, binding, invite, accept, revoke };
}

it.each([['bob', 'run'], ['reader', 'review']])('installs only a verified private client for %s (%s)', async (user, role) => {
  const { invite, accept, browser, show, file, binding, probe } = await fixture();
  const issued = await invite(user, role);
  expect(issued.invitation).toEqual({ ...binding, version: 1, target: 'build', scope: role, grantId: expect.any(String) });
  expect(issued.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  browser.user = user;
  const receipt = await accept(issued, user);
  expect(receipt).toEqual({ installed: true, scope: role, expires: expect.any(Number), execution: false, machineAccess: false });
  expect(show.mock.calls).toEqual(Array(2).fill([`${origin}/connect/?desktop=${userCode}`]));
  expect(probe).toHaveBeenCalledOnce();
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(file).nlink).toBe(1);
  const config = clientConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
  expect(config).toEqual({ project: 'local-app', port: 18796, grants: [{ target: 'build', secret: expect.stringMatching(/^zrw_/) }] });
  await expect(accept(issued, user)).rejects.toThrow();
  expect(show).toHaveBeenCalledTimes(2);
});

it('requires a manager and an eligible named member; copying an invitation grants nothing', async () => {
  const { browser, invite, accept, probe, file } = await fixture();
  await expect(invite('outsider')).rejects.toThrow();
  await expect(invite('reader', 'run')).rejects.toThrow();
  const issued = await invite('bob', 'review');
  browser.user = 'reader';
  await expect(invite()).rejects.toThrow();
  await expect(accept(issued)).rejects.toThrow();
  browser.user = 'alice';
  await invite('reader', 'review');
  browser.user = 'reader';
  await expect(accept(issued)).rejects.toThrow('Unexpected work login');
  expect(probe).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it('rejects a revoked grant even after the same member and role are granted again', async () => {
  const { invite, accept, revoke, browser, probe, file } = await fixture();
  const old = await invite();
  await revoke(old.invitation.grantId);
  const fresh = await invite();
  expect(fresh.invitation.grantId).not.toBe(old.invitation.grantId);
  browser.user = 'bob';
  await expect(accept(old)).rejects.toThrow('Unexpected work grant');
  expect(probe).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it('uses the same grants and client format as manual team access', async () => {
  const { binding, invite, transport, show, browser, file } = await fixture();
  const manual = (action: string, ...args: string[]) => manage([action, origin, binding.projectId, binding.audience, binding.revision, ...args], transport, show);
  const grant = await manual('grant', 'bob', 'review');
  const issued = await invite('bob', 'review');
  expect(grant).toEqual({ id: issued.invitation.grantId, scope: 'review' });
  expect(await manual('grants')).toEqual({ grants: [{ ...grant, userId: 'bob', issuerId: 'alice' }] });
  browser.user = 'bob';
  const login = await manual('login', 'local-app', 'build', file, '18796');
  expect(login).toEqual({ userId: 'bob', scope: 'review', expires: expect.any(Number), project: 'local-app', target: 'build' });
  await expect(manual('login', 'local-app', 'build', file, '18796')).rejects.toThrow();
  await expect(manual('unknown')).rejects.toThrow();
});

it('rejects changed fields, origin, account, injected routes or machine permissions before sign-in', async () => {
  const { invite, accept, show, transport, file } = await fixture();
  const issued = await invite();
  transport.mockClear();
  show.mockClear();
  for (const patch of [{ version: 2 }, { scope: 'review' }, { scope: 'admin' }, { target: 'other' }, { grantId: randomUUID() },
    { projectId: randomUUID() }, { audience: randomUUID() }, { revision: '0'.repeat(64) }, { origin: 'https://evil.example' },
    { port: 8080 }, { file }, { machineGrants: [issued.invitation.grantId] }, { token: 'fake' }]) {
    const input = JSON.stringify({ ...issued.invitation, ...patch });
    await expect(manage(['accept'], transport, show, answers(origin, 'bob', input, 'local-app', '18796', file, issued.fingerprint))).rejects.toThrow();
  }
  for (const host of ['http://connect.example', origin + '/path', 'https://user@connect.example', 'https://wrong.example']) {
    await expect(manage(['accept'], transport, show, answers(host, 'bob', JSON.stringify(issued.invitation), 'local-app', '18796', file, issued.fingerprint))).rejects.toThrow();
  }
  await expect(accept(issued, 'reader')).rejects.toThrow();
  await expect(accept({ ...issued, fingerprint: '' })).rejects.toThrow();
  await expect(manage(['invite'], transport, show, answers(origin, 'bob', randomUUID(), randomUUID(), 'a'.repeat(64), 'build', 'run', 'no'))).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it('fails closed on an unconfirmed grant, wrong login role or expiry, or mismatched Connect or controller evidence', async () => {
  const { invite, accept, browser, transport, probe, file } = await fixture();
  const change = (endpoint: string, patch: object) => vi.fn<typeof fetch>(async (url, init) => {
    const response = await transport(url, init);
    if (!String(url).endsWith(endpoint)) return response;
    return Response.json({ ...await response.json(), ...patch });
  });
  await expect(invite('bob', 'run', change('work-grants/', { grants: [] }))).rejects.toThrow('Grant not confirmed');
  const issued = await invite();
  browser.user = 'bob';
  for (const patch of [{ scope: 'review' }, { expires: 0 }, { expires: Date.now() + 9 * 3600000 }]) {
    await expect(accept(issued, 'bob', change('work-login/', patch))).rejects.toThrow('Unexpected work login');
  }
  for (const patch of [{ audience: randomUUID() }, { people: [] }, { clientProject: 'other' }, { userId: 'reader' }]) {
    await expect(accept(issued, 'bob', change('work-check/', patch))).rejects.toThrow('Unexpected work grant');
  }
  expect(probe).not.toHaveBeenCalled();
  for (const patch of [{ target: 'other' }, { revision: 'f'.repeat(64) }, { projectId: randomUUID() }, { scope: 'review' }, { expires: 0 }]) {
    await expect(accept(issued, 'bob', change('/device/team', patch))).rejects.toThrow(/Unexpected/);
  }
  expect(existsSync(file)).toBe(false);
});

it('refuses unsafe destinations and preserves a file created during verification', async () => {
  const { invite, accept, browser, transport, file, root } = await fixture();
  const issued = await invite();
  browser.user = 'bob';
  transport.mockClear();
  chmodSync(root, 0o755);
  await expect(accept(issued)).rejects.toThrow();
  chmodSync(root, 0o700);
  symlinkSync(join(root, 'missing'), file);
  await expect(accept(issued)).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  rmSync(file);
  const race = vi.fn<typeof fetch>(async (url, init) => {
    const response = await transport(url, init);
    if (String(url).endsWith('/device/team')) writeFileSync(file, 'existing');
    return response;
  });
  await expect(accept(issued, 'bob', race)).rejects.toThrow();
  expect(readFileSync(file, 'utf8')).toBe('existing');
});

it('prints only public metadata and a safe receipt on stdout, never the private client or browser session', async () => {
  const { binding, browser, transport, file } = await fixture();
  vi.stubEnv('ZCC_SESSION_ID', '');
  vi.stubEnv('ZCC_THREAD_ID', '');
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const notes = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => { vi.unstubAllEnvs(); output.mockRestore(); notes.mockRestore(); });
  const close = vi.fn();
  await runAccess(['invite'], transport, () => ({ close, question: answers(origin, 'bob', binding.projectId, binding.audience,
    binding.revision, 'build', 'run', 'invite') }));
  const line = output.mock.calls[0][0];
  expect(JSON.parse(line)).toEqual({ ...binding, version: 1, target: 'build', scope: 'run', grantId: expect.any(String) });
  const fingerprint = notes.mock.calls[1][0].split(' ').at(-1);
  browser.user = 'bob';
  await runAccess(['accept'], transport, () => ({ close, question: answers(origin, 'bob', line, 'local-app', '18796', file, fingerprint) }));
  expect(output).toHaveBeenCalledTimes(2);
  expect(JSON.parse(output.mock.calls[1][0])).toEqual({ installed: true, expires: expect.any(Number), scope: 'run', execution: false, machineAccess: false });
  expect(notes.mock.calls).toEqual([[`Approve your own sign-in: ${origin}/connect/?desktop=${userCode}`],
    [`Confirm separately with the recipient. Fingerprint: ${fingerprint}`], [`Approve your own sign-in: ${origin}/connect/?desktop=${userCode}`]]);
  expect(close).toHaveBeenCalledTimes(2);
});

it('rejects positional inputs, noninteractive invocation and agent terminals without echoing input', async () => {
  const send = vi.fn<typeof fetch>();
  await expect(manage(['accept', 'private'], send, vi.fn(), answers())).rejects.toThrow();
  await expect(manage(['invite'], send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  for (const action of ['invite', 'accept']) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'services/remote-compute/team-access.ts', action], {
      input: 'sensitive-input', encoding: 'utf8', env: { PATH: process.env.PATH, ZCC_THREAD_ID: action === 'invite' ? 'thread' : '' }
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('independent terminal');
    expect(result.stderr).not.toContain('sensitive-input');
    expect(result.stderr).not.toContain('Approve your own sign-in');
  }
});

it('links and unlinks only the signed-in participant’s Project and verifies a linked login before installation', async () => {
  const { binding, file, transport, show, browser, invite } = await fixture();
  await invite('bob', 'review');
  browser.user = 'bob';
  const localId = randomUUID();
  const installation = randomUUID();
  const project = (action: string, ...args: string[]) => manage([action, origin, binding.projectId, ...args], transport, show);
  const link = await project('link', installation, localId);
  if (!('installationId' in link)) throw new Error('Expected a private link');
  expect(link).toEqual({ id: expect.any(String), installationId: installation, localId });
  expect(await project('links')).toEqual({ links: [link] });
  expect(await project('link', installation, localId)).toEqual(link);
  const login = ['login-linked', origin, binding.projectId, binding.audience, binding.revision, link.id, localId, 'build', file, '18796'];
  const stale: typeof fetch = async (url, init) => {
    const response = await transport(url, init);
    return String(url).endsWith('/work-login/') ? Response.json({ ...await response.json(), linkId: randomUUID() }) : response;
  };
  await expect(manage(login, stale, show)).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
  const receipt = await manage(login, transport, show);
  expect(receipt).toMatchObject({ userId: 'bob', project: localId, scope: 'review', linkId: link.id });
  expect(JSON.stringify(receipt)).not.toContain('zrw_');
  expect(clientConfig.parse(JSON.parse(readFileSync(file, 'utf8'))).project).toBe(localId);
  expect(await project('unlink', link.id)).toEqual({ unlinked: true });
  expect(await project('links')).toEqual({ links: [] });
  await expect(project('links', localId)).rejects.toThrow();
  await expect(project('link', installation, '/private')).rejects.toThrow();
  await expect(project('unlink', 'bad')).rejects.toThrow();
});
