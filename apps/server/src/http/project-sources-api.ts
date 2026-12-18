import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { countLiveThreadsForEnvironment, listEnvironmentsByProject, getHost, getPrimaryHost } from '@zana-ai/zcc-db';
import { projectSources } from '@zana-ai/zcc-domain/project';
import type { ProductHttpContext } from './product-context.js';
import { readJsonBody, sendJson } from './json.js';
import { CheckoutError, inspectRegistration } from './checkout-access.js';

export async function handleProjectSourcesApi(req: IncomingMessage, res: ServerResponse, ctx: ProductHttpContext, path: string, method: string): Promise<boolean> {
  const match = /^\/api\/v1\/projects\/([^/]+)\/sources(?:\/([^/]+))?$/.exec(path);
  if (!match) return false;
  const projectId = decodeURIComponent(match[1]!);
  let machineId: string | undefined;
  if (method === 'POST' || method === 'DELETE') {
    // Correlate registry changes without logging caller-controlled names, paths,
    // credentials, origin URLs, request bodies or review receipts.
    const reference = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24);
    res.once('finish', () => console.info(JSON.stringify({
      event: 'project.checkout', action: method === 'DELETE' ? 'remove' : match[2] === 'default' ? 'default' : 'register',
      project: reference(projectId), machine: machineId && reference(machineId), status: res.statusCode
    })));
  }
  const sourceParam = match[2];
  const project = ctx.toProjects().find(row => row.id === projectId);
  if (!project) { sendJson(res, 404, { error: 'Project is not registered' }); return true; }
  const primary = getPrimaryHost(ctx.db);
  if (method === 'GET' && !sourceParam) {
    const sources = projectSources(project, primary?.id);
    const defaultSourceId = project.defaultSourceId ?? 'original:' + project.id;
    sendJson(res, 200, { sources, defaultSourceId, defaultMissing: !sources.some(row => row.id === defaultSourceId) });
    return true;
  }
  if (method === 'POST' && sourceParam === 'default') {
    const body = await readJsonBody(req) as { sourceId?: unknown };
    if (!body || typeof body.sourceId !== 'string' || Object.keys(body).length !== 1) {
      sendJson(res, 400, { error: 'Choose one checkout' }); return true;
    }
    const source = projectSources(project, primary?.id).find(row => row.id === body.sourceId);
    if (!source || !primary || project.remote || project.quickAgent) {
      sendJson(res, 404, { error: 'Checkout is not registered on this Project' }); return true;
    }
    machineId = source.hostId;
    try {
      const host = getHost(ctx.db, source.hostId);
      if (!host || host.destroyedAt !== null || host.enrollmentCapability !== 'execution') throw new Error();
      ctx.hostHub.ensureHostSessionReady(source.hostId);
      if (source.id !== 'original:' + projectId) await ctx.verifyCheckout(projectId, source.hostId, source.id);
      await ctx.projects.setDefaultSource(projectId, source.id, source.hostId, primary.id);
      ctx.hub.emit('projects:changed', ctx.toProjects());
      sendJson(res, 200, { projectId, defaultSourceId: source.id });
    } catch {
      sendJson(res, 409, { code: 'checkout-unavailable', error: 'Cannot verify this checkout. Reconnect or choose another location.' });
    }
    return true;
  }
  if (method === 'POST' && !sourceParam) {
    const body = await readJsonBody(req) as { hostId?: unknown; path?: unknown; reviewToken?: unknown };
    if (!body || typeof body.hostId !== 'string' || typeof body.path !== 'string' || !body.path.startsWith('/') ||
      body.path.length > 4096 || /[\x00-\x1f\x7f]/.test(body.path) ||
      (body.reviewToken !== undefined && (typeof body.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(body.reviewToken))) ||
      Object.keys(body).some(key => !['hostId', 'path', 'reviewToken'].includes(key))) {
      sendJson(res, 400, { error: 'Choose a machine and an absolute checkout path' }); return true;
    }
    machineId = body.hostId;
    const host = getHost(ctx.db, body.hostId);
    if (!host || host.destroyedAt !== null || host.enrollmentCapability !== 'execution' || !primary) {
      sendJson(res, 404, { error: 'Machine is not registered for execution' }); return true;
    }
    let checked;
    try {
      checked = await inspectRegistration(ctx, project, primary.id, host.id, body.path);
    } catch (error) {
      sendJson(res, 409, { code: error instanceof CheckoutError ? error.code : 'checkout-unavailable',
        error: error instanceof CheckoutError ? error.message : 'Could not verify checkouts. Check both machines and folders.' });
      return true;
    }
    if (checked.review && (body.reviewToken !== checked.review.token ||
      req.headers['x-zcc-caller-session-id'] !== undefined || req.headers['x-zcc-caller-credential'] !== undefined)) {
      sendJson(res, 409, { code: 'checkout-review', review: checked.review,
        message: 'The Git origins differ or are unavailable. Review both folders in Project settings.' });
      return true;
    }
    if (!checked.review && body.reviewToken) {
      sendJson(res, 409, { error: 'The checkout changed. Review it again.' }); return true;
    }
    try {
      await ctx.projects.addSource(projectId, { hostId: host.id, path: checked.path, binding: checked.binding,
        verification: checked.review ? 'reviewed' : 'matched' }, primary.id);
      const projects = ctx.toProjects();
      ctx.hub.emit('projects:changed', projects);
      const updated = projects.find(item => item.id === projectId)!;
      const source = projectSources(updated, primary.id).find(row => row.hostId === host.id);
      sendJson(res, 201, { project: updated, source });
    } catch (error) { sendJson(res, 409, { error: error instanceof Error ? error.message : 'Source could not be added' }); }
    return true;
  }
  if (method === 'DELETE' && sourceParam) {
    try {
      const sourceId = decodeURIComponent(sourceParam);
      const source = project.sources?.find(row => row.id === sourceId);
      if (!source && !sourceId.startsWith('original:')) { sendJson(res, 404, { error: 'Checkout is not registered on this Project' }); return true; }
      machineId = source?.hostId;
      await ctx.projects.removeSource(projectId, sourceId, hostId => {
        const busy = listEnvironmentsByProject(ctx.db, projectId, hostId).some(environment =>
          environment.status === 'provisioning' || countLiveThreadsForEnvironment(ctx.db, environment.id) > 0);
        if (busy || [...ctx.terminalSessions.values()].some(session =>
          session.projectId === projectId && session.hostId === hostId && session.status !== 'exited')) {
          throw new Error('Stop active threads and terminals and wait for setup before removing this checkout');
        }
      });
      // Release the path reservation without deleting any files. Keep managed
      // worktrees and historical Thread references tied to the old registration.
      if (source) ctx.db.sqlite.prepare(`UPDATE environments
        SET project_source_id = ?, status = CASE WHEN managed = 0 THEN 'destroyed' ELSE status END, updated_at = ?
        WHERE project_id = ? AND host_id = ? AND (project_source_id = ? OR project_source_id IS NULL)`)
        .run(source.id, Date.now(), projectId, source.hostId, source.id);
      const projects = ctx.toProjects();
      ctx.hub.emit('projects:changed', projects);
      const updated = projects.find(item => item.id === projectId);
      sendJson(res, 200, { project: updated });
    } catch (error) { sendJson(res, 409, { error: error instanceof Error ? error.message : 'Source could not be removed' }); }
    return true;
  }
  sendJson(res, 405, { error: 'Method not allowed' }); return true;
}
