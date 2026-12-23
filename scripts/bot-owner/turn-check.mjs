import { once } from 'node:events';
import { createServer } from 'node:http';
import { authorizeProject } from '../../plugins/bots/src/owner-transport.ts';

// This endpoint intentionally has no data response, forwarding or control
// method. It is a last, fail-closed check before a disconnected scheduled turn.
export async function listenTurnCheck(config, authority, api) {
  let grants;
  let url;
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 4000, headersTimeout: 4000 }, async (req, res) => {
    const signal = AbortSignal.timeout(4000);
    const respond = (code) => {
      if (!res.writableEnded && !res.destroyed) res.writeHead(code, { Connection: 'close' }).end();
    };
    const timeout = () => {
      respond(403);
      req.socket.destroySoon();
    };
    signal.addEventListener('abort', timeout, { once: true });
    try {
      if (
        !grants ||
        req.method !== 'POST' ||
        req.url !== '/turn' ||
        'http://' + req.headers.host + '/turn' !== url ||
        Number(req.headers['content-length']) > 1024
      )
        return respond(403);
      const parts = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if ((size += chunk.length) > 1024) return respond(403);
        parts.push(chunk);
      }
      const request = JSON.parse(Buffer.concat(parts).toString('utf8'));
      const current = grants;
      if (
        !current ||
        request.authority !== authority ||
        request.hostId !== current.hostId ||
        typeof request.projectId !== 'string' ||
        Object.keys(request).length !== 3
      )
        return respond(403);
      const root = current.byId.get(request.projectId);
      if (!root) return respond(403);
      const [catalog, hosts] = await Promise.all([api('projects', undefined, signal), api('hosts', undefined, signal)]);
      if (
        !hosts.some((h) => h.id === current.hostId && h.isPrimary && h.status === 'connected') ||
        !catalog.projects.some(
          (p) =>
            p.id === request.projectId && p.path === root && !p.remote && (!p.hostId || p.hostId === current.hostId)
        )
      )
        return respond(403);
      await authorizeProject(config, root);
      respond(!signal.aborted && grants === current ? 204 : 403);
    } catch {
      respond(403);
    } finally {
      signal.removeEventListener('abort', timeout);
    }
  });
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(4000, (socket) => socket.destroy());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/turn';
  return {
    url,
    ready(registered, hostId) {
      grants = { hostId, byId: new Map(Array.from(registered, ([path, id]) => [id, path])) };
    },
    async close() {
      grants = undefined;
      const stopped = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await stopped;
    }
  };
}
