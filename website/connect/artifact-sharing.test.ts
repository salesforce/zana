import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createArtifactSharing, MAX_SNAPSHOT_BYTES } from './artifact-sharing.mjs';
import { openConnectDatabase } from './database.mjs';
import { createConnectApi } from './http.mjs';
import { createRegistry } from './registry.mjs';

const origin = 'https://share.example.test';
const secret = 'artifact-test-session';
const email = 'recipient@example.test';
const samples = new Map<string, Buffer>();
const objects = {
  put: vi.fn(async (key: string, value: Buffer) => { samples.set(key, value); }),
  get: vi.fn(async (key: string) => { const value = samples.get(key); if (!value) throw new Error('missing object'); return value; })
};
const mail = { sendCode: vi.fn(async (_to: string, _code: string) => {}) };
let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let artifacts: ReturnType<typeof createArtifactSharing>;
let api: ReturnType<typeof createConnectApi>;
let time: number;

function session(user: string) {
  const id = `fixture-${user}`;
  return `zcc_session=${id}.${createHmac('sha256', secret).update(id).digest('base64url')}`;
}

beforeEach(async () => {
  time = Date.now();
  samples.clear();
  vi.clearAllMocks();
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,expires_at BIGINT)');
  for (const name of ['owner', 'member', 'outsider']) {
    await db.query('INSERT INTO users VALUES($1,$1)', [name]);
    await db.query('INSERT INTO sessions VALUES($1,$2,$3)', [`fixture-${name}`, name, time + 2 * 3600_000]);
  }
  const now = () => time;
  artifacts = createArtifactSharing({ db, secret, objects, mail, now });
  const registry = createRegistry(db, { domain: 'connect.example.test', accountUrl: origin, now });
  api = createConnectApi({ registry, db, sessionSecret: secret, artifacts, now });
});
afterEach(async () => { await db.close(); });

function call(path: string, body?: unknown, cookie?: string, source = origin) {
  const headers: Record<string, string> = cookie ? { cookie } : {};
  if (body !== undefined) Object.assign(headers, { origin: source, 'content-type': 'application/json' });
  return api.dispatch(new Request(`${origin}/api/connect/artifacts/${path}`, {
    headers, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  }), 'fixture');
}

function snapshot() {
  return { requestId: randomUUID(), format: 'html', content: '<h1>Version one</h1>', title: 'Report', recipients: [email] };
}

async function issueVerification(id: string) {
  const result = await call(`share/${id}/code/`, { email });
  expect(result.status).toBe(202);
  await vi.waitFor(() => expect(mail.sendCode).toHaveBeenCalled());
  const { attempt } = await result.json();
  const code = mail.sendCode.mock.calls.at(-1)![1];
  return { attempt, code };
}

it('publishes an immutable snapshot and grants a share-specific, one-time guest session', async () => {
  const input = snapshot();
  expect((await call('publish/', input)).status).toBe(401);
  expect((await call('publish/', input, session('owner'), 'https://untrusted.example.test')).status).toBe(403);
  const created = await call('publish/', input, session('owner'));
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const other = await artifacts.publish('owner', { ...snapshot(), content: '<h1>Version two</h1>' });
  expect(await (await call('publish/', input, session('owner'))).json()).toEqual({ id });
  expect((await call('publish/', { ...input, content: 'changed' }, session('owner'))).status).toBe(409);
  expect((await call(`share/${id}/`)).status).toBe(404);
  expect((await call(`share/${id}/`, undefined, session('outsider'))).status).toBe(404);
  const uninvited = await call(`share/${id}/code/`, { email: 'uninvited@example.test' });
  expect(uninvited.status).toBe(202);
  expect(await uninvited.json()).toMatchObject({ attempt: expect.any(String) });
  expect(mail.sendCode).not.toHaveBeenCalled();
  const inputCode = await issueVerification(id);
  expect((await call(`share/${other.id}/verify/`, inputCode)).status).toBe(403);
  const correct = await call(`share/${id}/verify/`, inputCode);
  expect(correct.status).toBe(200);
  expect((await call(`share/${id}/verify/`, inputCode)).status).toBe(403);
  const cookie = correct.headers.get('set-cookie')!;
  expect(cookie).toContain(`Path=/api/connect/artifacts/share/${id}/; HttpOnly; SameSite=Strict; Max-Age=1800; Secure`);
  const guest = cookie.split(';')[0];
  expect((await call(`share/${other.id}/`, undefined, guest)).status).toBe(404);
  const authorized = await call(`share/${id}/`, undefined, guest);
  expect(authorized.headers.get('cache-control')).toBe('no-store');
  expect(authorized.headers.get('content-type')).toContain('application/json');
  expect(await authorized.json()).toEqual({ title: input.title, format: input.format, content: input.content });
  const [grant] = await artifacts.grants('owner', id);
  expect((await call(`revoke/?id=${id}`, { grantId: grant.id }, session('outsider'))).status).toBe(404);
  expect((await call(`revoke/?id=${id}`, { grantId: grant.id }, session('owner'))).status).toBe(200);
  expect((await call(`share/${id}/`, undefined, guest)).status).toBe(404);
  expect((await call(`revoke/?id=${id}`, {}, session('owner'))).status).toBe(200);
  expect((await call(`share/${id}/`, undefined, session('owner'))).status).toBe(404);
});

it('stages interrupted uploads and confirms stored bytes before activation', async () => {
  const input = snapshot();
  objects.put.mockRejectedValueOnce(new Error('offline'));
  await expect(artifacts.publish('owner', input)).rejects.toThrow('offline');
  const [pending] = await artifacts.publications('owner');
  expect(pending.activated_at).toBeNull();
  await expect(artifacts.read(pending.id, 'owner', '')).rejects.toThrow('share_unavailable');
  objects.get.mockResolvedValueOnce(Buffer.from('wrong content'));
  await expect(artifacts.publish('owner', input)).rejects.toThrow('snapshot_unavailable');
  const result = await artifacts.publish('owner', input);
  expect(result.id).toBe(pending.id);
  expect(await artifacts.read(result.id, 'owner', '')).toMatchObject({ content: input.content });
  objects.get.mockResolvedValueOnce(Buffer.alloc(Buffer.byteLength(input.content)));
  await expect(artifacts.read(result.id, 'owner', '')).rejects.toThrow('snapshot_unavailable');
  await expect(artifacts.publish('owner', { ...input, content: 'é'.repeat(MAX_SNAPSHOT_BYTES) })).rejects.toThrow('invalid_snapshot');
});

it('requires named active members and invalidates an account and guest session when offboarded', async () => {
  const organization = await artifacts.createOrganization('owner', 'Engineering');
  await expect(artifacts.addMember('outsider', organization.id, { userId: 'member', email })).rejects.toThrow('organization_access_required');
  await artifacts.addMember('owner', organization.id, { userId: 'member', email });
  expect(await artifacts.members('member', organization.id)).toContainEqual({ id: 'member', name: 'member', role: 'member', guestEnabled: true });
  const input = { ...snapshot(), organizationId: organization.id, recipients: ['member'] };
  await expect(artifacts.publish('outsider', input)).rejects.toThrow('organization_access_required');
  await expect(artifacts.publish('owner', { ...input, recipients: ['outsider'] })).rejects.toThrow('organization_access_required');
  const { id } = await artifacts.publish('owner', input);
  const { attempt, code } = await issueVerification(id);
  const guest = await artifacts.verifyGuest(id, attempt, code);
  expect(await artifacts.read(id, 'member', '')).toMatchObject({ title: input.title });
  expect(await artifacts.read(id, null, guest)).toMatchObject({ title: input.title });
  await artifacts.removeMember('owner', organization.id, 'member');
  await expect(artifacts.read(id, 'member', '')).rejects.toThrow('share_unavailable');
  await expect(artifacts.read(id, null, guest)).rejects.toThrow('share_unavailable');
});

it('bounds attempts, resends, and guest lifetime', async () => {
  const { id } = await artifacts.publish('owner', snapshot());
  const { attempt, code } = await issueVerification(id);
  await artifacts.startGuest(id, email);
  expect(mail.sendCode).toHaveBeenCalledTimes(1);
  const wrong = code === '00000000' ? '00000001' : '00000000';
  for (let i = 0; i < 5; i++) await expect(artifacts.verifyGuest(id, attempt, wrong)).rejects.toThrow('invalid_verification');
  await expect(artifacts.verifyGuest(id, attempt, code)).rejects.toThrow('invalid_verification');
  time += 60_001;
  const second = await issueVerification(id);
  expect(mail.sendCode).toHaveBeenCalledTimes(2);
  const guest = await artifacts.verifyGuest(id, second.attempt, second.code);
  time += 30 * 60_000;
  await expect(artifacts.read(id, null, guest)).rejects.toThrow('share_unavailable');
});

it('keeps organizations manageable after the publisher leaves and preserves the last admin', async () => {
  const organization = await artifacts.createOrganization('owner', 'Design');
  await expect(artifacts.removeMember('owner', organization.id, 'owner')).rejects.toThrow('member_unavailable');
  await artifacts.addMember('owner', organization.id, { userId: 'member', email, role: 'admin' });
  const { id } = await artifacts.publish('owner', { ...snapshot(), organizationId: organization.id, recipients: ['member'] });
  await artifacts.removeMember('member', organization.id, 'owner');
  expect(await artifacts.publications('member')).toContainEqual(expect.objectContaining({ id }));
  await expect(artifacts.revoke('owner', id)).rejects.toThrow('organization_access_required');
  await artifacts.revoke('member', id);
  await expect(artifacts.read(id, 'member', '')).rejects.toThrow('share_unavailable');
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('publishes and revokes an organization snapshot across Postgres connections', async () => {
  const persisted = await openConnectDatabase(process.env.ZCC_CONNECT_TEST_DATABASE_URL, { production: true });
  const viewer = await openConnectDatabase(process.env.ZCC_CONNECT_TEST_DATABASE_URL, { production: true });
  const owner = randomUUID();
  const member = randomUUID();
  let organization: string | undefined;
  try {
    await persisted.migrate();
    for (const id of [owner, member]) await persisted.query('INSERT INTO users(id,created_at) VALUES($1,$2)', [id, time]);
    const publisher = createArtifactSharing({ db: persisted, secret, objects, mail });
    const reader = createArtifactSharing({ db: viewer, secret, objects, mail });
    organization = (await publisher.createOrganization(owner, 'Research')).id;
    await publisher.addMember(owner, organization, { userId: member, email });
    const input = { ...snapshot(), organizationId: organization, recipients: [member] };
    const results = await Promise.all([publisher.publish(owner, input), reader.publish(owner, input)]);
    expect(results[0]).toEqual(results[1]);
    expect(await reader.read(results[0].id, member, '')).toMatchObject({ title: input.title });
    await publisher.removeMember(owner, organization, member);
    await expect(reader.read(results[0].id, member, '')).rejects.toThrow('share_unavailable');
  } finally {
    if (organization) {
      await persisted.query('DELETE FROM artifact_publications WHERE organization_id=$1', [organization]);
      await persisted.query('DELETE FROM artifact_members WHERE organization_id=$1', [organization]);
      await persisted.query('DELETE FROM artifact_organizations WHERE id=$1', [organization]);
    }
    await persisted.query('DELETE FROM users WHERE id IN ($1,$2)', [owner, member]);
    await Promise.all([persisted.close(), viewer.close()]);
  }
});
