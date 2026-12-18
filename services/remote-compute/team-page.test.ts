import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { Targets } from './contracts.js';
import { consoleServer } from './http.js';
import { RemoteWorker } from './worker.js';

it('only serves the team shell and script on exact private GETs, without granting access', async () => {
  const worker = new RemoteWorker(':memory:', new Targets());
  const server = consoleServer(worker, randomBytes(32).toString('hex'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const path of ['/team', '/team.js']) {
      const response = await fetch(base + path);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      const policy = response.headers.get('content-security-policy');
      for (const rule of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "form-action 'none'"]) {
        expect(policy).toContain(rule);
      }
      expect(response.headers.get('content-type')).toContain(path === '/team' ? 'text/html' : 'text/javascript');
      expect(await response.text()).toContain(path === '/team' ? 'src="/team.js"' : "fetch('/device/team'");
      expect((await fetch(base + path, { headers: { origin: 'https://other.invalid' } })).status).toBe(403);
      expect((await fetch(base + path, { method: 'POST' })).status).toBe(401);
      expect((await fetch(base + path + '?key=invalid')).status).toBe(401);
    }
    expect((await fetch(base + '/device/team', { method: 'POST' })).status).toBe(401);
    expect((await fetch(base + '/status')).status).toBe(401);
  } finally {
    server.close();
    server.closeAllConnections();
    worker.close();
  }
});
