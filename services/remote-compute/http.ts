import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { RemotePlanner } from '../../packages/plugin-sdk/src/remote-compute.js';
import { actions, AdmissionRefused, AssignmentConflict, artifactQuery, prompt, proposals, submit, type Summarize } from './contracts.js';
import { TeamConnectionLost } from './team.js';
import { WatchBusy } from './team-stream.js';
import type { RemoteWorker } from './worker.js';
import { operate, pairing, scheduleMutation } from './device.js';
import { protectPreviewServer } from '../mobile-relay/protected-ports.mjs';

const page = readFileSync(new URL('./index.html', import.meta.url));
const script = readFileSync(new URL('./console.js', import.meta.url));
const teamPage = readFileSync(new URL('./team-page.html', import.meta.url));
const teamScript = readFileSync(new URL('./team-page.js', import.meta.url));
const hash = (text: string) => createHash('sha256').update(text).digest();
const taskAction = z.strictObject({ id: z.uuid(), action: actions, confirm: z.string().optional() });
const scheduleAction = z.union([scheduleMutation, z.strictObject({ id: z.uuid(), action: z.enum(['pause', 'resume', 'remove']) })]);
const artifact = z.strictObject({ id: z.uuid(), kind: z.enum(['log', 'patch', 'preview']) });

async function body(request: IncomingMessage) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('JSON required');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 100_000) throw new Error('Oversized request');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export function consoleServer(worker: RemoteWorker, key: string, planner?: RemotePlanner, summarize?: Summarize) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Expected a 32-byte hex operator key');
  const expected = hash(`Bearer ${key}`);
  let planning = false;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const path = request.url;
    const host = request.headers.host;
    if (!host || !/^(localhost|127\.0\.0\.1):\d{1,5}$/.test(host)
      || (request.headers.origin && request.headers.origin !== `http://${host}`)) return json({ error: 'Forbidden' }, 403);
    if (request.method === 'GET' && (path === '/team' || path === '/team.js')) {
      response.writeHead(200, { 'content-type': path === '/team' ? 'text/html; charset=utf-8' : 'text/javascript' });
      response.end(path === '/team' ? teamPage : teamScript);
      return;
    }
    if (request.method === 'GET' && (path === '/' || path === '/console.js')) {
      response.writeHead(200, { 'content-type': path === '/' ? 'text/html; charset=utf-8' : 'text/javascript' });
      response.end(path === '/' ? page : script);
      return;
    }
    const authorization = request.headers.authorization ?? '';
    if (path === '/device/team' && request.method === 'POST' && worker.team) {
      if (!/^Bearer zrw_[a-f0-9]{64}$/.test(authorization)) return json({ error: 'Work key required' }, 401);
      const controller = new AbortController();
      response.once('close', () => controller.abort());
      try { return json(await worker.team.request(authorization.slice(7), await body(request), controller.signal)); }
      catch (error) {
        if (error instanceof TeamConnectionLost) return json({ error: 'Team connection unavailable' }, 503);
        if (error instanceof WatchBusy) response.setHeader('x-team-watch', 'busy');
        if (error instanceof AdmissionRefused) return json({ error: 'ADMISSION_REFUSED' }, 409);
        return json({ error: 'Team operation unavailable' }, 403);
      }
    }
    const lookup = path?.match(/^\/device\/(result|history)\/([a-fA-F0-9-]{36})$/);
    if (path === '/device/status' || path === '/device/command' || path === '/device/preflight' || path === '/device/artifact' || lookup) {
      if (!/^Bearer rw1\.[0-9a-f]{64}$/.test(authorization)) return json({ error: 'Device key required' }, 401);
      const secret = authorization.slice(7);
      try {
        if (path === '/device/preflight' && request.method === 'GET') return json(await worker.preflight(secret));
        if (path === '/device/artifact' && request.method === 'POST') {
          const { id, kind, offset } = artifactQuery.parse(await body(request));
          return json(worker.agentArtifact(worker.device(secret), id, kind, offset));
        }
        if (lookup && request.method === 'GET') {
          const grant = worker.device(secret);
          const id = z.uuid().parse(lookup[2]);
          return json(lookup[1] === 'history' ? { id, runs: worker.deviceRuns(grant, id) } : worker.agentResult(grant, id));
        }
        if (path === '/device/status' && request.method === 'GET') return json(worker.deviceStatus(worker.device(secret)));
        if (path === '/device/command' && request.method === 'POST') return json(await operate(worker, secret, await body(request)));
      } catch (error) {
        if (error instanceof AssignmentConflict) return json({ error: 'ASSIGNMENT_CONFLICT' }, 409);
        if (error instanceof AdmissionRefused) return json({ error: 'ADMISSION_REFUSED' }, 409);
        return json({ error: 'Device or operation unavailable' }, 403);
      }
      return json({ error: 'Not found' }, 404);
    }
    if (!timingSafeEqual(expected, hash(authorization))) return json({ error: 'Sign in required' }, 401);
    try {
      if (request.method === 'GET' && path === '/status') return json({ ...worker.status(), devices: worker.devices(), planner: !!planner, summarize: !!summarize });
      if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
      const input = await body(request);
      if (path === '/pair') return json(worker.pair(pairing.parse(input)));
      if (path === '/revoke') {
        worker.revoke(z.strictObject({ id: z.uuid() }).parse(input).id);
        return json({ ok: true });
      }
      if (path === '/submit') return json({ id: worker.accept(submit.parse(input)) });
      if (path === '/control') {
        const { frozen } = z.strictObject({ frozen: z.boolean() }).parse(input);
        worker.freeze(frozen);
      } else if (path === '/resolve') {
        const { id, evidence } = z.strictObject({ id: z.uuid(), evidence: z.string() }).parse(input);
        worker.resolveUnknown(id, evidence);
      } else if (path === '/act') {
        const { action, id, confirm } = taskAction.parse(input);
        if (action === 'release' && confirm !== `delete ${id}`) return json({ error: 'Confirm deletion' }, 409);
        await worker.act(id, action);
      } else if (path === '/schedule') {
        const request = scheduleAction.parse(input);
        if ('requestId' in request) return json(worker.mutateSchedule(request));
        const { action, id } = request;
        if (action === 'remove') worker.removeSchedule(id);
        else worker.setSchedule(id, action === 'pause');
      } else if (path === '/artifact') {
        const { id, kind } = artifact.parse(input);
        const data = await worker.artifact(id, kind);
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${id}.${kind}"` });
        response.end(data);
        return;
      } else if (path === '/summarize' && summarize && !planning && !worker.frozen) {
        const { reports } = z.strictObject({ reports: z.array(z.strictObject({ id: z.uuid(), summary: z.string().min(1).max(8192) })).min(1).max(8) }).parse(input);
        const { runs } = worker.status();
        if (reports.some(report => !runs.some(row => row.id === report.id && row.result?.summary === report.summary))) throw new Error('Report changed');
        planning = true;
        try { return json({ summary: await summarize(reports.map(report => report.summary), AbortSignal.timeout(45000)) }); }
        finally { planning = false; }
      } else if (path === '/plan' && planner && !planning && !worker.frozen) {
        const { objective } = z.strictObject({ objective: prompt }).parse(input);
        const targets = worker.targets.list().map(row => row.id);
        planning = true;
        try {
          const drafts = proposals.parse(await planner.propose(objective, targets, AbortSignal.timeout(45_000)));
          if (drafts.some(row => !targets.includes(row.target))) throw new Error('Unknown target');
          return json({ drafts });
        } finally { planning = false; }
      } else return json({ error: 'Unavailable' }, 404);
      json({ ok: true });
    } catch { json({ error: 'Request refused or outcome uncertain. Refresh status before taking further action.' }, 409); }
  });
  protectPreviewServer(server);
  return server;
}
