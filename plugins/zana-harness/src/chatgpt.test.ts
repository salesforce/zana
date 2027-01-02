import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { createAccounts } from './accounts.js';
import { createAgentModels } from './models.js';
import { signIns, renew, revoke, allowedModels } from './chatgpt.js';

const realFetch = globalThis.fetch;
const model = 'gpt-5.4-mini';
const plan = {
  key: 'test-access-001',
  oauth: {
    clientId: 'oaiapp_test',
    subject: 'fixture',
    refresh: 'test-refresh',
    expires: Date.now() + 600000,
    models: [model],
  },
};
const reply = {
  access_token: plan.key,
  refresh_token: plan.oauth.refresh,
  scope: 'chatgpt.tokens.use.direct',
  id_token: 'test-id-token',
  expires_in: 1800,
};
const hosts: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of hosts.splice(0)) await cleanup();
});
function host() {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness' });
  hosts.push(async () => {
    await harness.dispose();
  });
  return { zcc, accounts: createAccounts(zcc) };
}
function fake() {
  const f = vi.fn(async (url: string) =>
    url.endsWith('/models')
      ? Response.json({
          models: [
            { visibility: 'list', slug: model },
            { visibility: 'hidden', slug: 'private' },
          ],
        })
      : url.includes('configuration')
        ? Response.json({
            issuer: 'https://auth.openai.com',
            revocation_endpoint: 'https://auth.openai.com/revoke',
          })
        : url.endsWith('revoke')
          ? new Response()
          : Response.json(reply),
  );
  vi.stubGlobal('fetch', f);
  return f;
}
async function begin(
  login: ReturnType<typeof signIns>,
  existing?: { id: string; oauth: typeof plan.oauth },
) {
  const flow = await login.start(randomUUID(), existing);
  const url = new URL(flow.url);
  const callback = new URL(url.searchParams.get('redirect_uri')!);
  callback.searchParams.set('client_id', 'oaiapp_test');
  callback.searchParams.set('code', 'test-code');
  callback.searchParams.set('state', url.searchParams.get('state')!);
  return { flow, url, callback };
}
it('accepts one bound callback and persists only a sealed account with a filtered model list', async () => {
  const { zcc, accounts } = host();
  const api = fake();
  const verify = vi.fn(async () => plan.oauth.subject);
  const login = signIns(accounts.savePlan, verify);
  try {
    const { flow, url, callback } = await begin(login);
    expect(url.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('code_verifier')).toBe(false);
    expect(login.status('another', true)).toBe('unavailable');
    await expect(login.start(randomUUID())).rejects.toThrow();
    const wrong = new URL(callback);
    wrong.searchParams.set('state', 'invalid');
    expect((await realFetch(wrong)).status).toBe(400);
    expect((await realFetch(callback, { method: 'POST' })).status).toBe(400);
    expect(api).not.toHaveBeenCalled();
    expect((await realFetch(callback)).status).toBe(200);
    expect(verify).toHaveBeenCalledWith(reply.id_token, plan.oauth.clientId, url.searchParams.get('nonce'));
    expect(login.status(flow.id)).toBe('complete');
    expect(
      await realFetch(callback).then(
        (r) => r.ok,
        () => false,
      ),
    ).toBe(false);
    const restored = createAccounts(zcc);
    const env = await restored.serverEnvironment();
    expect(env).toEqual({ OPENAI_API_KEY: plan.key, ZANA_CHATGPT_MODEL: model });
    expect(
      createAgentModels(env)
        .listCatalog()
        .models.map((m) => m.id),
    ).toEqual(['openai/' + model]);
    const summary = await restored.list();
    expect(summary.accounts[0]).toMatchObject({ subscription: true, selected: true });
    for (const secret of [plan.key, plan.oauth.refresh, reply.id_token])
      expect(JSON.stringify([summary, await zcc.storage.kv.get('model-accounts.v1')])).not.toContain(
        secret,
      );
    await expect(restored.savePlan(plan, new AbortController().signal)).rejects.toThrow();
    const reconnect = await restored.signIn({ id: summary.accounts[0]!.id });
    expect(new URL(reconnect.url).searchParams.get('client_id')).toBe(plan.oauth.clientId);
    expect(restored.status({ id: reconnect.id, cancel: true })).toEqual({ status: 'cancelled' });
    await restored.update({ action: 'remove', revision: summary.revision, id: summary.accounts[0]!.id });
    expect(await restored.serverEnvironment()).toEqual({});
  } finally {
    login.cancel();
  }
});
it('rejects consent failure, account substitution and foreign issuers without saving', async () => {
  const api = fake();
  const save = vi.fn();
  const login = signIns(save, async () => 'someone-else');
  try {
    for (const failure of ['declined', 'scope', 'identity', 'client']) {
      const { callback, flow } = await begin(login, { id: randomUUID(), oauth: plan.oauth });
      if (failure === 'declined') callback.searchParams.set('error', 'access_denied');
      if (failure === 'scope') api.mockResolvedValueOnce(Response.json({ ...reply, scope: 'openid' }));
      if (failure === 'client') callback.searchParams.set('client_id', 'oaiapp_other');
      expect((await realFetch(callback)).status).toBe(400);
      expect(login.status(flow.id)).toBe('failed');
    }
    expect(save).not.toHaveBeenCalled();
    api.mockResolvedValueOnce(
      Response.json({
        issuer: 'https://auth.openai.com',
        revocation_endpoint: 'https://example.invalid/revoke',
      }),
    );
    await expect(revoke(plan.oauth)).rejects.toThrow();
    api.mockResolvedValueOnce(Response.json({ models: [] }));
    await expect(allowedModels(plan.key, new AbortController().signal)).rejects.toThrow();
    api.mockResolvedValueOnce(new Response('failed', { status: 500 }));
    await expect(renew(plan.oauth, new AbortController().signal)).rejects.toThrow();
  } finally {
    login.cancel();
  }
});
it('serializes token rotation and a late response cannot restore a removed account', async () => {
  const { accounts } = host();
  const api = fake();
  const expired = { ...plan, oauth: { ...plan.oauth, expires: 1 } };
  await accounts.savePlan(expired, new AbortController().signal);
  await Promise.all([accounts.serverEnvironment(), accounts.serverEnvironment()]);
  expect(api).toHaveBeenCalledTimes(1);
  const view = await accounts.list();
  const id = view.accounts[0]!.id;
  await accounts.savePlan(expired, new AbortController().signal, id);
  let release!: (value: Response) => void;
  api.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const wait = accounts.serverEnvironment();
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  await accounts.update({ action: 'remove', revision: (await accounts.list()).revision, id });
  release(Response.json(reply));
  await wait;
  expect(await accounts.serverEnvironment()).toEqual({});
});

it('checks the signed identity, granted audience, expiry and nonce against a local test issuer', async () => {
  const { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } = await import('jose');
  const { verifyIdentity } = await import('./chatgpt.js');
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const sign = (expires: number) =>
    new SignJWT({ nonce: 'bound' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('https://auth.openai.com')
      .setSubject('owner')
      .setAudience('test-app')
      .setExpirationTime(expires)
      .sign(privateKey);
  const valid = await sign(Math.floor(Date.now() / 1000) + 300);
  expect(await verifyIdentity(valid, 'test-app', 'bound', jwks)).toBe('owner');
  await expect(verifyIdentity(valid, 'test-app', 'another', jwks)).rejects.toThrow();
  await expect(verifyIdentity(valid, 'foreign', 'bound', jwks)).rejects.toThrow();
  await expect(verifyIdentity(await sign(1), 'test-app', 'bound', jwks)).rejects.toThrow();
});
it('expires the local callback and refuses additional exchanges', async () => {
  const api = fake();
  const login = signIns(vi.fn());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { flow, callback } = await begin(login);
    vi.advanceTimersByTime(180001);
    expect(login.status(flow.id)).toBe('cancelled');
    vi.useRealTimers();
    expect(
      await realFetch(callback).then(
        (r) => r.ok,
        () => false,
      ),
    ).toBe(false);
    expect(api).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    login.cancel();
  }
});
