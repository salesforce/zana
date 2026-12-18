import { existsSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { atomicDurableWrite } from '../../apps/server/src/durable-store.js';
import { name } from './contracts.js';
import { privatePath } from './private-path.js';
import { accountId, destination, origin, workKey } from './team-contract.js';
import { connect, onboard, type Ask } from './team-invite.js';

export async function manage(args: string[], transport = fetch, show = (url: string) => console.error(`Approve your own sign-in: ${url}`), ask?: Ask) {
  const [action, host, projectId, audience, revision, ...rest] = args;
  if (action === 'invite' || action === 'accept') {
    if (args.length !== 1 || !ask) throw new Error('Use the interactive prompts only');
    return onboard(action, ask, transport, show);
  }
  const base = origin.parse(host);
  if (action === 'link' || action === 'links' || action === 'unlink') {
    const project = z.uuid().parse(projectId);
    const params = args.slice(3);
    const link = z.strictObject({ id: z.uuid(), installationId: z.uuid(), localId: z.uuid() });
    if (action === 'link') {
      const [installationId, localId] = z.tuple([z.uuid().toLowerCase(), z.uuid().toLowerCase()]).parse(params);
      const session = await connect(base, transport, show);
      return link.extend({ installationId: z.literal(installationId), localId: z.literal(localId) })
        .parse(await session.post('project-link', { projectId: project, installationId, localId }));
    }
    if (action === 'unlink') {
      const [linkId] = z.tuple([z.uuid()]).parse(params);
      const session = await connect(base, transport, show);
      return z.strictObject({ unlinked: z.literal(true) }).parse(await session.post('project-unlink', { projectId: project, linkId }));
    }
    if (params.length) throw new Error('Unexpected Project link arguments');
    const session = await connect(base, transport, show);
    return z.strictObject({ links: z.array(link).max(32) }).parse(await session.post('project-links', { projectId: project }));
  }
  const binding = destination.parse({ projectId, audience, revision });
  const options: Record<string, string> = {};
  let file: string | undefined;
  let project: string | undefined;
  let target: string | undefined;
  let port: number | undefined;
  if (action === 'grant') {
    [options.userId, options.scope] = z.tuple([accountId, z.enum(['review', 'run'])]).parse(rest);
  } else if (action === 'revoke') {
    [options.grantId] = z.tuple([z.uuid()]).parse(rest);
  } else if (action === 'login' || action === 'login-linked') {
    if (action === 'login-linked') options.linkId = z.uuid().parse(rest.shift());
    [project, target, file, port] = z.tuple([options.linkId ? z.uuid().toLowerCase() : name, name,
      z.string().refine(isAbsolute), z.coerce.number().int().min(1024).max(65535)]).parse(rest);
    privatePath(dirname(file), true);
    options.clientProject = project;
    if (existsSync(file)) throw new Error('Choose a new client file');
  } else if (action !== 'grants' || rest.length) throw new Error('Invalid action');
  const session = await connect(base, transport, show);
  const result = await session.post(action === 'login-linked' ? 'login' : action, { ...binding, ...options });
  if (file) {
    if (options.linkId) z.object({ linkId: z.literal(options.linkId) }).parse(result);
    const { token, expires, userId, scope } = z.object({ token: workKey, expires: z.number().int(), userId: accountId, scope: z.enum(['review', 'run']) }).parse(result);
    atomicDurableWrite(file, Buffer.from(JSON.stringify({ project, port, grants: [{ target, secret: token }] })), { expectedHash: null });
    return { userId, scope, expires, project, target, ...(options.linkId ? { linkId: options.linkId } : {}) };
  }
  if (action === 'grants') return z.object({ grants: z.array(z.object({ id: z.uuid(), userId: accountId, issuerId: accountId, scope: z.string() })).max(100) }).parse(result);
  if (action === 'revoke') return z.object({ revoked: z.literal(true) }).parse(result);
  return z.object({ id: z.uuid(), scope: z.enum(['review', 'run']) }).parse(result);
}

function openTerminal(): { question: Ask; close(): void } {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Use an independent terminal');
  return createInterface({ input: process.stdin, output: process.stderr });
}

export async function runAccess(args: string[], transport = fetch, open = openTerminal) {
  if (process.env.ZCC_SESSION_ID || process.env.ZCC_THREAD_ID) throw new Error('Use an independent terminal');
  const terminal = args[0] === 'invite' || args[0] === 'accept' ? open() : undefined;
  try {
    const result = await manage(args, transport, undefined, terminal?.question.bind(terminal));
    if ('invitation' in result) {
      console.error(`Confirm separately with the recipient. Fingerprint: ${result.fingerprint}`);
      console.log(JSON.stringify(result.invitation));
    } else console.log(JSON.stringify(result));
  } finally { terminal?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runAccess(process.argv.slice(2));
  } catch {
    console.error('Team access failed. Use an independent terminal. Verify the approved Connect origin, binding, permissions, tunnel and private file path. Inspect grants before retrying.');
    process.exitCode = 1;
  }
}
