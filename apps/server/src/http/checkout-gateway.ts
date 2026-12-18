import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import type { HostReadFileResult } from '@zana-ai/zcc-contracts/host-rpc';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { getConversationThread, getEnvironment, getHost, getPrimaryHost } from '@zana-ai/zcc-db';
import { protectPreviewServer } from '../../../../services/mobile-relay/protected-ports.mjs';
import { boundedJson, name } from '../../../../services/remote-compute/contracts.js';
import { destination, origin, principal, workKey } from '../../../../services/remote-compute/team-contract.js';
import { privatePath } from '../../../../services/remote-compute/private-path.js';
import { createConversationFromRequest } from '../services/threads/conversation-create.js';
import { resumeConversationStrict } from '../services/threads/conversation-host-rpc.js';
import type { ProductHttpContext } from './product-context.js';
import { createHttpRequestDrain } from './http-request-drain.js';
import { readJsonBody, sendJson } from './json.js';
import { isSafeRelPath } from './library-via-host.js';
import { isDeniedProjectRelPath } from './project-fs-via-host.js';

const maxReadBytes = 256 * 1024;

const location = z.strictObject({
  sourceId: z.uuid(), hostId: z.uuid(), label: name,
  readers: z.array(z.uuid()).max(100), runners: z.array(z.uuid()).max(100)
});
const policy = destination.extend({
  origin, port: z.number().int().min(1024).max(65535), localProject: z.uuid(), provider: name,
  locations: z.array(location).max(31)
}).refine(p => new Set(p.locations.map(row => row.sourceId)).size === p.locations.length);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('default'), sourceId: z.uuid() }),
  z.strictObject({ action: z.literal('read'), sourceId: z.uuid(), path: z.string().max(1024) }),
  z.strictObject({ action: z.literal('spawn'), sourceId: z.uuid(), prompt: z.string().trim().min(1).max(8192) }),
  z.strictObject({ action: z.enum(['status', 'resume']), sourceId: z.uuid(), threadId: z.uuid() })
]);
type Policy = z.infer<typeof policy>;
type Actor = z.infer<typeof principal>;
type Location = z.infer<typeof location>;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function deny(): never { throw new Error('Access denied'); }

// Never derive a teammate's preference from the desktop owner, a client label or a supplied user ID.
function preferenceKey(p: Policy, actor: Actor) {
  return sha(JSON.stringify([p.origin, p.projectId, p.localProject, p.audience, p.revision, actor.userId, actor.grantId]));
}
function preferredSource(ctx: ProductHttpContext, p: Policy, actor: Actor) {
  const row = ctx.db.sqlite.prepare('SELECT source_id FROM shared_checkout_defaults WHERE principal_hash = ?')
    .get(preferenceKey(p, actor)) as { source_id: string } | undefined;
  return row?.source_id;
}

async function identify(p: Policy, hash: string, transport: typeof fetch): Promise<Actor> {
  const { projectId, audience, revision } = p;
  const response = await transport(p.origin + '/api/connect/collaboration/work-check/', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, audience, revision, hash })
  });
  const actor = principal.parse(await boundedJson(response, 65536));
  if (actor.projectId !== projectId || actor.audience !== audience || actor.revision !== revision ||
      actor.expires <= Date.now() || !actor.people.some(person => person.userId === actor.userId &&
        person.grantId === actor.grantId && person.scope === actor.scope)) deny();
  return actor;
}

function permissions(row: Location, actor: Actor) {
  const run = actor.scope === 'run' && row.runners.includes(actor.grantId);
  return { run, read: row.readers.includes(actor.grantId) };
}

/** The client can select an approved registration, never a host, root or provider. */
function registered(ctx: ProductHttpContext, p: Policy, row: Location) {
  const host = getHost(ctx.db, row.hostId);
  const project = ctx.toProjects().find(item => item.id === p.localProject);
  if (!host || host.destroyedAt !== null || host.enrollmentCapability !== 'execution' ||
      row.hostId === getPrimaryHost(ctx.db)?.id || !project || project.remote || project.quickAgent ||
      project.hostId === row.hostId) deny();
  const source = project.sources?.find(item => item.id === row.sourceId && item.hostId === row.hostId);
  if (!source?.binding || !source.verification) deny();
  return source;
}

async function execute(ctx: ProductHttpContext, p: Policy, actor: Actor, input: z.infer<typeof command>,
  reauthorize: () => Promise<void>) {
  const projectId = p.localProject;
  if (input.action === 'list') {
    const locations = [];
    // Bound fan-out while keeping 31 eight-second probes inside the CLI timeout.
    for (let i = 0; i < p.locations.length; i += 4) {
      const batch = await Promise.all(p.locations.slice(i, i + 4).map(async row => {
        const { read, run } = permissions(row, actor);
        if (!read && !run) return;
        try {
          registered(ctx, p, row);
          await ctx.verifyCheckout(projectId, row.hostId, row.sourceId);
          return { sourceId: row.sourceId, label: row.label, read, run };
        } catch { /* Withdrawn, stale and unavailable locations are omitted. */ }
      }));
      for (const item of batch) if (item) locations.push(item);
    }
    await reauthorize();
    const selected = preferredSource(ctx, p, actor);
    const available = locations.find(location => location.sourceId === selected && location.run);
    return { locations, defaultSourceId: available?.sourceId ?? null, defaultUnavailable: !!selected && !available };
  }
  const { sourceId } = input;
  const row = p.locations.find(item => item.sourceId === sourceId) ?? deny();
  const allowed = permissions(row, actor);
  if (input.action === 'read' ? !allowed.read : !allowed.run) deny();
  const { hostId } = row;
  const { path, binding } = registered(ctx, p, row);
  const recheck = async () => {
    await ctx.verifyCheckout(projectId, hostId, sourceId);
    await reauthorize();
    if (registered(ctx, p, row).binding !== binding) deny();
  };
  if (input.action === 'default') {
    await recheck();
    // Keep only recent preferences. Eviction requires explicit selection on the next spawn.
    ctx.db.sqlite.transaction(() => {
      ctx.db.sqlite.prepare('INSERT OR REPLACE INTO shared_checkout_defaults(principal_hash, source_id) VALUES (?, ?)')
        .run(preferenceKey(p, actor), sourceId);
      ctx.db.sqlite.prepare('DELETE FROM shared_checkout_defaults WHERE rowid IN (SELECT rowid FROM shared_checkout_defaults ORDER BY rowid DESC LIMIT -1 OFFSET 1024)').run();
    })();
    return { defaultSourceId: sourceId };
  }
  const hash = sha(JSON.stringify([p.origin, p.projectId, p.audience, p.revision, projectId, hostId, sourceId,
    actor.userId, actor.grantId, p.provider]));
  if (input.action === 'read') {
    if (!isSafeRelPath(input.path) || /[\\\x00-\x1f\x7f]/.test(input.path) ||
        input.path.split('/').some(part => part.startsWith('.')) || isDeniedProjectRelPath(input.path)) deny();
    await ctx.verifyCheckout(projectId, hostId, sourceId);
    // The range reader opens one confined descriptor and never reopens the path.
    const file = await ctx.hostHub.callHostOnlineRpc<HostReadFileResult>({
      hostId, command: { type: 'host.read_file', root: path, relPath: input.path,
        byteRange: { offset: 0, length: maxReadBytes, requireCanonicalRoot: true } }
    });
    if (file.encoding !== 'base64' || file.totalBytes === undefined || file.totalBytes > maxReadBytes ||
        file.content.length !== 4 * Math.ceil(file.totalBytes / 3)) deny();
    const bytes = Buffer.from(file.content, 'base64');
    if (bytes.length !== file.totalBytes || !isUtf8(bytes) || bytes.includes(0)) deny();
    await recheck();
    const content = bytes.toString('utf8');
    return { content, sha256: sha(content) };
  }
  if (input.action === 'spawn') {
    const thread = await createConversationFromRequest(ctx, {
      id: randomUUID(), projectId, hostId, projectSourceId: sourceId, providerId: p.provider,
      origin: 'agent', permissionMode: 'accept-edits', environment: { kind: 'unmanaged' }, title: 'Shared checkout · ' + row.label,
      input: [input.prompt], promptInput: [{ type: 'text', text: input.prompt, mentions: [] }]
    }, undefined, { hash, recheck });
    return { threadId: thread.id, status: thread.status };
  }
  const owned = () => {
    const thread = getConversationThread(ctx.db, input.threadId);
    if (!thread || thread.archivedAt !== null || thread.projectId !== projectId || thread.hostId !== hostId ||
        thread.projectSourceId !== sourceId || !thread.environmentId ||
        !ctx.db.sqlite.prepare('SELECT 1 FROM threads WHERE id = ? AND checkout_grant_hash = ?').get(thread.id, hash)) deny();
    const env = getEnvironment(ctx.db, thread.environmentId);
    if (!env || env.path !== path || env.hostId !== hostId || env.projectId !== projectId || env.status !== 'ready') deny();
    return thread;
  };
  await ctx.verifyCheckout(projectId, hostId, sourceId);
  const thread = owned();
  if (input.action === 'resume') {
    const expected = thread.providerThreadId;
    if (!expected || thread.status !== 'idle') deny();
    await resumeConversationStrict(ctx, thread.id, expected, () => {
      const current = owned();
      if (current.status !== 'idle' || current.providerThreadId !== expected || current.environmentId !== thread.environmentId) deny();
    }, recheck);
  }
  return { threadId: thread.id, status: owned().status };
}

/** Independent port with no routing, proxy, upgrade or owner API fallback. */
export function startCheckoutGateway(ctx: ProductHttpContext, transport = fetch) {
  const file = join(realpathSync(ctx.dataDir), 'checkout-sharing.json');
  const load = () => policy.parse(JSON.parse(readFileSync(privatePath(file), 'utf8')));
  let boot: Policy;
  try { boot = load(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[checkouts] Sharing configuration rejected');
    return;
  }
  const binding = ({ locations: _, ...fixed }: Policy) => JSON.stringify(fixed);
  const initial = binding(boot);
  let stopped = false;
  let running = 0;
  const busy = new Set<string>();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST' || req.url !== '/checkout' || req.headers.origin !== undefined ||
        req.headers['content-type'] !== 'application/json' || req.headers['sec-fetch-site'] !== undefined) {
      sendJson(res, 403, { error: 'Unavailable' }); return;
    }
    if (running >= 8) { sendJson(res, 429, { error: 'Busy' }); return; }
    running++;
    let action = 'invalid', grant: string | undefined, source: string | undefined, lock: string | undefined;
    try {
      const key = req.headers.authorization?.match(/^Bearer (zrw_[a-f0-9]{64})$/)?.[1];
      const hash = sha(workKey.parse(key));
      const { clientProject, input: requested } = z.strictObject({ clientProject: name,
        input: z.union([command, z.strictObject({ action: z.literal('spawn'), prompt: z.string().trim().min(1).max(8192) })])
      }).parse(await readJsonBody(req, 65536));
      action = requested.action;
      const p = load();
      if (binding(p) !== initial || stopped) deny();
      const actor = await identify(p, hash, transport);
      if (actor.clientProject !== clientProject) deny();
      grant = sha(actor.grantId);
      const input = requested.action === 'spawn' && !('sourceId' in requested)
        ? { ...requested, sourceId: preferredSource(ctx, p, actor) ?? deny() } : requested;
      if ('sourceId' in input) source = sha(input.sourceId);
      const current = () => {
        if (stopped || res.destroyed || JSON.stringify(load()) !== JSON.stringify(p) || actor.expires <= Date.now()) deny();
      };
      current();
      if (input.action === 'spawn' || input.action === 'resume') {
        if (busy.has(input.sourceId)) deny();
        lock = input.sourceId;
        busy.add(lock);
      }
      const result = await execute(ctx, p, actor, input, async () => {
        const fresh = await identify(p, hash, transport);
        if (fresh.grantId !== actor.grantId || fresh.userId !== actor.userId || fresh.scope !== actor.scope ||
            fresh.clientProject !== clientProject) deny();
        current();
      });
      current();
      sendJson(res, 200, result);
    } catch {
      if (!res.destroyed) sendJson(res, 403, { error: 'Unavailable' });
    } finally {
      if (lock) busy.delete(lock);
      running--;
      console.info(JSON.stringify({ event: 'checkout.access', grant, source, action, status: res.destroyed ? 499 : res.statusCode }));
    }
  };
  const requests = createHttpRequestDrain(handle);
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, requests.handle);
  server.maxConnections = 32;
  server.on('error', () => console.warn('[checkouts] Sharing listener unavailable'));
  protectPreviewServer(server);
  server.listen(boot.port, '127.0.0.1');
  return {
    async close() {
      stopped = true;
      requests.dispose();
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.all([closed, requests.whenIdle()]);
    }
  };
}
