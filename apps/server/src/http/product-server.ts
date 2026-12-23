import { prepareThreadReads } from '../services/threads/thread-reads.js';
import { resolveZccDataDir } from '@zana-ai/zcc-host-daemon/host-config';
import { protectPreviewServer } from '../../../../services/mobile-relay/protected-ports.mjs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import type { WebSocketServer } from 'ws';
import { handleProductHttp } from './product-api.js';
import { createProductHttpContext, type ProductHttpContext, type CreateProductHttpContextOptions } from './product-context.js';
import { registerBoundLocalPeerApp } from './local-peer-app.js';
import { createHttpRequestDrain } from './http-request-drain.js';
import { createProductWebSocketServer, handleProductUpgrade } from './product-ws.js';
import { createHostDaemonWebSocketServer, handleHostInternalHttp, handleHostInternalUpgrade } from './host-internal.js';
import { handleInstallHttp } from './install-http.js';
import { startPairingForwarder, type PairingForwarder } from './pairing-forwarder.js';
import type { LocalAppOriginArgs } from './local-app-origins.js';
import { tryServePluginAsset } from './plugin-assets.js';
import { pluginAssetRootFromService } from './product-plugins.js';
import { handleMainSquadRuntimeHttp } from '../services/threads/squad-member-runtime.js';

export interface ProductServer {
  readonly url: string;
  readonly port: number;
  readonly ctx: ProductHttpContext;
  close(): Promise<void>;
}

export interface StartProductServerOptions {
  /** Headless supervisors can require authentication even for non-browser loopback clients. */
  privateToken?: string;
  host?: string;
  port?: number;
  dataDir?: string;
  origins: LocalAppOriginArgs;
  enrollToken?: string;
  /** Boot-only secret shared with trusted Electron main, never exposed by HTTP. */
  uiSendSecret?: string;
  peerKeyProvider?: CreateProductHttpContextOptions['peerKeyProvider'];
  enrolledPeerBridge?: CreateProductHttpContextOptions['enrolledPeerBridge'];
  /** Test/E2E seams for invitation-founded peer links (Connect fetch, daemon connector); never set by production hosts. */
  peerInvitationSeams?: Pick<CreateProductHttpContextOptions, 'peerInstallerConnector' | 'peerLinkConnect'>;
  /**
   * Optional extra handler used when this listener also serves renderer
   * assets. Return true when the request was fully handled.
   */
  fallback?: (request: IncomingMessage, response: ServerResponse) => Promise<boolean> | boolean;
}

function authorizedClient(req: IncomingMessage, token?: string) {
  if (token === undefined) return true;
  const header = req.headers['x-zcc-private-token'];
  delete req.headers['x-zcc-private-token'];
  return typeof header === 'string' && /^[0-9a-f]{64}$/.test(header) && timingSafeEqual(Buffer.from(header), Buffer.from(token));
}

export async function startProductServer(options: StartProductServerOptions): Promise<ProductServer> {
  const { privateToken } = options;
  if (privateToken !== undefined && !/^[0-9a-f]{64}$/.test(privateToken)) throw new Error('Invalid private product credential.');
  const hostName = options.host ?? '127.0.0.1';
  if (hostName !== '127.0.0.1') {
    throw new Error('product HTTP is restricted to a loopback host');
  }

  await prepareThreadReads(options.dataDir ?? resolveZccDataDir());
  const ctx = createProductHttpContext({
    dataDir: options.dataDir,
    requireProviderProbe: privateToken !== undefined,
    origins: { ...options.origins, serverPort: options.port ?? options.origins.serverPort },
    enrollToken: options.enrollToken,
    uiSendSecret: options.uiSendSecret,
    peerKeyProvider: options.peerKeyProvider,
    enrolledPeerBridge: options.enrolledPeerBridge,
    ...options.peerInvitationSeams
  });
  const wss = createProductWebSocketServer(ctx);
  const hostWss = createHostDaemonWebSocketServer();

  const requests = createHttpRequestDrain(async (request, response) => {
    if (await handleHostInternalHttp(request, response, ctx)) return;
    if (!authorizedClient(request, privateToken)) {
      // The local daemon probes readiness before authenticated enrollment.
      if (request.method === 'GET' && request.url === '/api/v1/health') {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      } else response.writeHead(403).end();
      return;
    }
    if (await handleMainSquadRuntimeHttp(request, response, ctx)) return;
    if (await handleInstallHttp(request, response, ctx)) return;
    if (await handleProductHttp(request, response, ctx)) return;
    if (await tryServePluginAsset(request, response, (pluginId, assetPath) => pluginAssetRootFromService(ctx.plugins, pluginId, assetPath))) {
      return;
    }
    if (options.fallback && (await options.fallback(request, response))) return;
    response.writeHead(404).end();
  });
  const server = createServer(requests.handle);

  attachProductUpgrade(server, ctx, wss, hostWss, privateToken);

  let unregister: (() => Promise<void>) | undefined;
  let pairingForwarder: PairingForwarder | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    requests.dispose();
    if (pairingForwarder && ctx.origins.pairingPort === pairingForwarder.port) delete ctx.origins.pairingPort;
    const forwarderClosed = pairingForwarder?.close();
    const contextStopped = ctx.dispose();
    ctx.hostHub.close();
    for (const socket of hostWss.clients) socket.terminate();
    for (const socket of wss.clients) socket.terminate();
    hostWss.close();
    wss.close();
    const stopped = new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections();
    });
    try { await Promise.all([unregister?.(), forwarderClosed]); }
    finally {
      try { await stopped; await requests.whenIdle(); await contextStopped; await ctx.whenIdle(); }
      finally { ctx.db.close(); }
    }
  })();

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(options.port ?? 0, hostName, () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });

    protectPreviewServer(server);
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Product HTTP did not bind a TCP address');
    }

    const boundPort = address.port;
    ctx.origins.serverPort = boundPort;
    // Peers are optional: a failed endpoint registration leaves peer forwarding off, never the core server.
    try {
      if (!privateToken) unregister = await registerBoundLocalPeerApp(server, ctx.dataDir, ctx.productInstanceId);
    } catch (error) {
      console.warn(`[zcc] local peer app registration failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // SSH reverse tunnels target this allowlist-only port. Without it, tunnel
    // installs and reopens fail closed; they never expose serverPort.
    try {
      if (!privateToken) {
        pairingForwarder = await startPairingForwarder(boundPort, { productHost: hostName });
        ctx.origins.pairingPort = pairingForwarder.port;
      }
    } catch (error) {
      console.warn(`[zcc] pairing forwarder failed to start: ${error instanceof Error ? error.message : String(error)}`);
    }

    return {
      url: `http://${hostName}:${boundPort}/`,
      port: boundPort,
      ctx,
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export function attachProductUpgrade(
  server: Server,
  ctx: ProductHttpContext,
  wss: WebSocketServer,
  hostWss?: WebSocketServer,
  privateToken?: string
): void {
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (hostWss && handleHostInternalUpgrade(request, socket, head, ctx, hostWss)) return;
    if (!authorizedClient(request, privateToken)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (handleProductUpgrade(request, socket, head, ctx, wss)) return;
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
  });
}
