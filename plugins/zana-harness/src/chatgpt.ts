import { createServer } from 'node:http';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const scope = 'chatgpt.tokens.use.direct';
const random = () => randomBytes(32).toString('base64url');
const token = z.string().regex(/^[!-~]{8,16384}$/);
const client = z.string().regex(/^oaiapp_[A-Za-z0-9_-]{1,240}$/);
export const grant = z.strictObject({
  clientId: client,
  subject: z.string().min(1).max(512),
  refresh: token,
  expires: z.number().int().positive(),
  models: z.array(z.string().regex(/^[\w.-]{1,128}$/)).max(256),
});
export type Grant = z.infer<typeof grant>;
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), { timeoutDuration: 8000 });
export async function verifyIdentity(id: string, audience: string, nonce: string, jwks: Parameters<typeof jwtVerify>[1] = keys) {
  const { payload } = await jwtVerify(id, jwks, {
    issuer,
    audience,
    requiredClaims: ['exp', 'sub', 'nonce'],
    algorithms: ['RS256'],
  });
  if (payload.nonce !== nonce || !payload.sub) throw Error('Identity mismatch');
  return payload.sub;
}
async function request(url: string, signal: AbortSignal, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('Provider unavailable');
  }
  const reader = response.body.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > 1024 * 1024) throw Error('Response too large');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}
const response = z.object({
  access_token: token,
  refresh_token: token.optional(),
  expires_in: z.int().positive().max(31536000),
  scope: z.string().optional(),
  id_token: z.string().optional(),
});
async function exchange(fields: Record<string, string>, signal: AbortSignal) {
  const result = response.parse(
    await request(issuer + '/api/accounts/oauth/token', signal, {
      method: 'POST',
      body: new URLSearchParams({ ...fields, resource }),
    }),
  );
  if (
    (fields.grant_type === 'authorization_code' || result.scope !== undefined) &&
    !result.scope?.split(/\s+/).includes(scope)
  )
    throw Error('Plan access missing');
  return result;
}
export async function allowedModels(access: string, signal: AbortSignal) {
  const result = z
    .object({
      models: z.array(z.object({ slug: z.string(), visibility: z.string().optional() })).max(2000),
    })
    .parse(await request(resource + '/models', signal, { headers: { Authorization: 'Bearer ' + access } }));
  const models = result.models
    .filter((m) => m.visibility === 'list' && /^[\w.-]{1,128}$/.test(m.slug))
    .map((m) => m.slug)
    .slice(0, 256);
  if (!models.length) throw Error('No models authorized');
  return models;
}
export async function renew(previous: Grant, signal: AbortSignal) {
  const data = await exchange(
    { grant_type: 'refresh_token', client_id: previous.clientId, refresh_token: previous.refresh },
    signal,
  );
  // Persist the rotated refresh token before making any further requests.
  return {
    key: data.access_token,
    oauth: grant.parse({
      ...previous,
      refresh: data.refresh_token ?? previous.refresh,
      expires: Date.now() + data.expires_in * 1000,
    }),
  };
}
export async function revoke(previous: Grant) {
  const signal = AbortSignal.timeout(10000);
  const metadata = z
    .object({ issuer: z.literal(issuer), revocation_endpoint: z.string().url() })
    .parse(await request(issuer + '/.well-known/openid-configuration', signal));
  const url = new URL(metadata.revocation_endpoint);
  if (url.origin !== issuer || url.username || url.password) throw Error();
  const response = await fetch(url, {
    signal,
    method: 'POST',
    redirect: 'error',
    body: new URLSearchParams({
      client_id: previous.clientId,
      token: previous.refresh,
      token_type_hint: 'refresh_token',
    }),
  });
  await response.body?.cancel();
  if (response.status !== 200) throw Error();
}
export function signIns(
  save: (row: { key: string; oauth: Grant }, signal: AbortSignal, existing?: string) => Promise<void>,
  verify = verifyIdentity,
) {
  type Login = {
    id: string;
    controller: AbortController;
    status: 'pending' | 'complete' | 'failed' | 'cancelled';
    close: () => void;
  };
  let pending: Login | undefined;
  const cancel = () => {
    if (pending?.status === 'pending') {
      pending.status = 'cancelled';
      pending.controller.abort();
      pending.close();
    }
  };
  async function start(hostId: string, existing?: { id: string; oauth: Grant }) {
    if (pending?.status === 'pending') throw Error('Already signing in');
    const state = random(),
      nonce = random(),
      verifier = random();
    const controller = new AbortController();
    const { signal } = controller;
    const id = randomUUID();
    let used = false,
      redirect = '';
    const server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const url = new URL('http://127.0.0.1' + (req.url ?? ''));
      const get = (k: string) => (url.searchParams.getAll(k).length === 1 ? url.searchParams.get(k) : null);
      if (
        !redirect ||
        req.method !== 'GET' ||
        req.headers.host !== new URL(redirect).host ||
        url.pathname !== '/auth/callback' ||
        get('state') !== state ||
        used ||
        signal.aborted
      ) {
        res.writeHead(400).end('Invalid or expired sign-in.');
        return;
      }
      used = true;
      try {
        const code = get('code');
        if (url.searchParams.has('error') || !code || code.length > 4096) throw Error();
        const clientId = client.parse(get('client_id') ?? existing?.oauth.clientId);
        if (existing && existing.oauth.clientId !== clientId) throw Error();
        const result = await exchange(
          {
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
          },
          signal,
        );
        if (!result.id_token || !result.refresh_token) throw Error();
        const subject = await verify(result.id_token, clientId, nonce);
        if (existing && existing.oauth.subject !== subject) throw Error();
        const models = await allowedModels(result.access_token, signal);
        const oauth = grant.parse({
          clientId,
          subject,
          models,
          refresh: result.refresh_token,
          expires: Date.now() + result.expires_in * 1000,
        });
        signal.throwIfAborted();
        await save({ key: result.access_token, oauth }, signal, existing?.id);
        login.status = 'complete';
        res.end('Connected. Return to Zana.');
      } catch {
        if (!signal.aborted) login.status = 'failed';
        res.writeHead(400).end('Sign-in did not complete. Return to Zana and try again.');
      } finally {
        login.close();
      }
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.maxConnections = 8;
    const timer = setTimeout(cancel, 180000);
    timer.unref();
    const login: Login = {
      id,
      controller,
      status: 'pending',
      close() {
        clearTimeout(timer);
        server.close();
        if (signal.aborted) server.closeAllConnections();
      },
    };
    pending = login;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      signal.throwIfAborted();
      const address = server.address();
      if (!address || typeof address === 'string') throw Error();
      redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
      const url = new URL(issuer + '/api/accounts/authorize');
      url.search = new URLSearchParams({
        client_id: existing?.oauth.clientId ?? 'dynamic_agent_client',
        ...(!existing && { agent_name_hint: 'Zana Harness' }),
        ext_agent_host_id: 'urn:uuid:' + z.uuid().parse(hostId),
        response_type: 'code',
        redirect_uri: redirect,
        scope: 'openid profile email offline_access resource.invoke ' + scope,
        resource,
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString();
      return { id, url: url.href };
    } catch {
      login.close();
      login.status = 'failed';
      throw Error('Cannot open the local sign-in listener.');
    }
  }
  return {
    start,
    cancel,
    status(id: string, stop = false) {
      if (!pending || pending.id !== id) return 'unavailable';
      if (stop) cancel();
      return pending.status;
    },
  };
}
