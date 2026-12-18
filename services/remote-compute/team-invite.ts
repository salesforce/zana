import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { SHARED_ACCOUNT, signInWithBrowser } from '../../apps/desktop/src/window/shared-sign-in.js';
import { atomicDurableWrite } from '../../apps/server/src/durable-store.js';
import { boundedJson, digest, name } from './contracts.js';
import { privatePath } from './private-path.js';
import { accountId, destination, origin, person, principal, workKey } from './team-contract.js';

export type Ask = (prompt: string) => Promise<string>;
const scope = person.shape.scope;
const invitation = destination.extend({ version: z.literal(1), target: name, scope, grantId: z.uuid() });
const grant = z.object({ id: z.uuid(), scope });
const roster = z.object({ grants: z.array(grant.extend({ userId: accountId })).max(100) });
const login = z.object({ token: workKey, userId: accountId, scope, expires: z.number().int() });
const controller = principal.strip().extend({ target: name, execution: z.boolean(), machineAccess: z.boolean() });
const local = z.strictObject({ project: name, port: z.coerce.number().int().min(1024).max(65535),
  file: z.string().max(4096).refine(path => isAbsolute(path) && resolve(path) === path && !/\p{C}/u.test(path)) });

export async function connect(base: string, transport: typeof fetch, show: (url: string) => void) {
  const trusted = (url: string) => {
    if (!url.startsWith(`${SHARED_ACCOUNT}/api/connect/desktop/`) && !url.startsWith(`${SHARED_ACCOUNT}/connect/?desktop=`)) {
      throw new Error('Unexpected account destination');
    }
    return base + url.slice(SHARED_ACCOUNT.length);
  };
  const session = await signInWithBrowser({
    fetch: (url, init) => transport(trusted(url), init), openExternal: async url => show(trusted(url))
  }, AbortSignal.timeout(600000));
  return {
    expiresAt: session.expiresAt,
    async post(action: 'grant' | 'grants' | 'login' | 'check' | 'revoke' | 'project-link' | 'project-links' | 'project-unlink', body: object) {
      const headers = new Headers({ 'content-type': 'application/json' });
      if (action !== 'check') {
        headers.set('origin', base);
        headers.set('cookie', `zcc_session=${session.cookieValue}`);
      }
      const route = action.startsWith('project-') ? action : 'work-' + action;
      return boundedJson(await transport(`${base}/api/connect/collaboration/${route}/`, {
        method: 'POST', signal: AbortSignal.timeout(10000), redirect: 'error', headers, body: JSON.stringify(body)
      }), 65536);
    }
  };
}

function available(file: string) {
  privatePath(dirname(file), true);
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error('Choose a new client file');
}

function install(file: string, config: object) {
  available(file);
  const temp = `${file}.tmp-${randomUUID()}`;
  atomicDurableWrite(temp, Buffer.from(JSON.stringify(config)), { expectedHash: null });
  try { linkSync(temp, file); } finally { unlinkSync(temp); }
}

function verify(actor: z.infer<typeof principal>, expected: z.infer<typeof invitation>, userId: string, project: string, expires: number) {
  const members = actor.people.filter(row => row.userId === userId || row.grantId === expected.grantId);
  if (actor.projectId !== expected.projectId || actor.audience !== expected.audience || actor.revision !== expected.revision
    || actor.userId !== userId || actor.grantId !== expected.grantId || actor.scope !== expected.scope
    || actor.clientProject !== project || actor.expires !== expires || expires <= Date.now()
    || members.length !== 1 || members[0].userId !== userId || members[0].grantId !== expected.grantId || members[0].scope !== expected.scope) {
    throw new Error('Unexpected work grant');
  }
}

export async function onboard(action: 'invite' | 'accept', ask: Ask, transport: typeof fetch, show: (url: string) => void) {
  const base = origin.parse(await ask('Independently approved Connect HTTPS origin: '));
  const userId = accountId.regex(/^[!-~]+$/).parse(await ask(action === 'invite' ? 'Recipient Connect account ID: ' : 'Your Connect account ID: '));
  const fingerprint = (value: z.infer<typeof invitation>) => digest([base, userId, value]).slice(0, 32);
  if (action === 'invite') {
    const binding = destination.parse({ projectId: await ask('Shared Project UUID: '), audience: await ask('Controller audience UUID: '),
      revision: await ask('Approved target revision (64 hex): ') });
    const target = name.parse(await ask('Target: '));
    const access = scope.parse(await ask('Project work access (review/run): '));
    const summary = { origin: base, userId, scope: access, target, ...binding };
    if (await ask(`${JSON.stringify(summary, null, 2)}\nType invite to confirm this grant now: `) !== 'invite') throw new Error('Cancelled');
    const session = await connect(base, transport, show);
    const issued = grant.parse(await session.post('grant', { ...binding, userId, scope: access }));
    const { grants } = roster.parse(await session.post('grants', binding));
    if (issued.scope !== access || !grants.some(row => row.id === issued.id && row.userId === userId && row.scope === access)) {
      throw new Error('Grant not confirmed');
    }
    const value = invitation.parse({ ...binding, version: 1, target, scope: access, grantId: issued.id });
    return { invitation: value, fingerprint: fingerprint(value) };
  }

  const line = z.string().max(1024).parse(await ask('Paste the single-line invitation JSON: '));
  const value = invitation.parse(JSON.parse(line));
  const { projectId, audience, revision, target } = value;
  const binding = { projectId, audience, revision };
  const { project, port, file } = local.parse({ project: await ask('Your local Project ID: '),
    port: await ask('Your trusted loopback tunnel port: '), file: await ask('New absolute private client file: ') });
  available(file);
  const summary = { origin: base, userId, ...value, project, port, file };
  if (await ask(`${JSON.stringify(summary, null, 2)}\nConfirm these details with the manager. Enter their separate fingerprint to accept: `)
    !== fingerprint(value)) throw new Error('Invitation mismatch');

  const session = await connect(base, transport, show);
  const ticket = login.parse(await session.post('login', { ...binding, clientProject: project }));
  const { token, expires } = ticket;
  if (ticket.userId !== userId || ticket.scope !== value.scope || expires <= Date.now() || expires > session.expiresAt
    || expires > Date.now() + 8 * 3600000) throw new Error('Unexpected work login');
  const hash = createHash('sha256').update(token).digest('hex');
  verify(principal.parse(await session.post('check', { ...binding, hash })), value, userId, project, expires);
  const actor = controller.parse(await boundedJson(await transport(`http://127.0.0.1:${port}/device/team`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ target, project, command: { action: 'people' } })
  }), 65536));
  verify(actor, value, userId, project, expires);
  if (actor.target !== target || (actor.machineAccess && actor.scope !== 'run')) throw new Error('Unexpected controller');
  install(file, { project, port, grants: [{ target, secret: token }] });
  return { installed: true, scope: actor.scope, expires, execution: actor.execution, machineAccess: actor.machineAccess };
}
