import { openConnectDatabase } from './database.mjs';
import { createRegistry } from './registry.mjs';
import { createConnectGateway } from './gateway.mjs';
import { createConnectApi, json } from './http.mjs';
import { Readable } from 'node:stream';
import { createSlackService } from '../slack/service.mjs';
import { slackClient } from '../slack/api.mjs';
import { configureProjectFileStorage } from './project-file-storage.mjs';
import { createProjectFiles } from './project-files.mjs';
import { configureArtifactSharing } from './artifact-adapters.mjs';
import { BOT_WEBHOOK_PATH, createBotWebhooks } from './bot-webhooks.mjs';

function sizeInBytes(setting, value) {
  if (!value) return undefined;
  const bytes = Number(value) * 1024 * 1024;
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(bytes)) throw new Error(`Invalid ${setting}`);
  return bytes;
}

async function sharedFiles(db, env) {
  try {
    const storage = await configureProjectFileStorage(env);
    if (storage) return createProjectFiles({ db, storage,
      maxFileBytes: sizeInBytes('PROJECT_FILES_MAX_FILE_MIB', env.PROJECT_FILES_MAX_FILE_MIB),
      maxProjectBytes: sizeInBytes('PROJECT_FILES_MAX_PROJECT_MIB', env.PROJECT_FILES_MAX_PROJECT_MIB),
    });
  } catch {
    console.error('Large Project files are unavailable. Check PROJECT_FILES_S3 settings and upload limits.');
  }
  return createProjectFiles({ db });
}

function startProjectFileCleanup(projectFiles) {
  let maintenance, timer;
  if (projectFiles.limits().directUpload) {
    const sweep = () => {
      maintenance ??= projectFiles.cleanupUploads().then(({ failed }) => {
        if (failed) console.error('Some Project file deletions will be retried.');
      }).catch(() => console.error('Project file cleanup will be retried.')).finally(() => { maintenance = undefined; });
    };
    sweep();
    timer = setInterval(sweep, 5 * 60_000);
    timer.unref();
  }
  return async () => {
    clearInterval(timer);
    await maintenance;
  };
}

async function dependencies(env) {
  if (!env.CONNECT_DOMAIN || !env.PUBLIC_BASE_URL || !env.SESSION_SECRET) throw new Error('Set CONNECT_DOMAIN, PUBLIC_BASE_URL and SESSION_SECRET for Zana Connect');
  const db = await openConnectDatabase(env.DATABASE_URL, { production: env.NODE_ENV === 'production' });
  try {
    await db.migrate();
    const registry = createRegistry(db, { domain: env.CONNECT_DOMAIN, browserDomain: env.CONNECT_BROWSER_DOMAIN || env.CONNECT_DOMAIN, accountUrl: env.PUBLIC_BASE_URL, allowLocal: env.NODE_ENV !== 'production' });
    const artifacts = await configureArtifactSharing(db, env).catch(() => {
      console.error('Connect Artifacts is unavailable. Check storage and mail configuration.');
      return undefined;
    });
    const projectFiles = await sharedFiles(db, env);
    return { db, registry, artifacts, projectFiles, stopFileCleanup: startProjectFileCleanup(projectFiles), sessionSecret: env.SESSION_SECRET, allowLocal: env.NODE_ENV !== 'production' };
  } catch (error) { await db.close(); throw error; }
}

// Isolated integration fixtures can exercise the relay. The front door uses
// the disabled default, with no environment or account setting to reopen it.
export async function createHostedConnect(env, { relayEnabledForTests = false } = {}) {
  if (!env.CONNECT_DOMAIN) return null;
  const deps = await dependencies(env);
  const gateway = createConnectGateway({ ...deps, relayEnabled: relayEnabledForTests });
  const botWebhooks = createBotWebhooks({ ...deps, dispatchPlugin: gateway.dispatchPlugin, pluginId: 'bots' });
  let slack;
  const account = new URL(deps.registry.accountUrl);
  const slackPath = req => req.headers.host === account.host && /^\/(?:api\/slack\/(?:(?:events|mcp)(?:\/?(?:\?|$))|tasks\/)|api\/connect\/slack\/)/.test(req.url ?? '');
  const botWebhookPath = req => req.headers.host === account.host && (req.url ?? '').startsWith(`${BOT_WEBHOOK_PATH}/`);
  try {
    // Registration owns the concrete plugin id; the tunnel remains generic.
    if (env.SLACK_BOT_TOKEN && env.SLACK_SIGNING_SECRET && env.SLACK_APP_ID && env.SLACK_TEAM_ID) {
      const call = slackClient(env.SLACK_BOT_TOKEN);
      const auth = await call('auth.test');
      if (!auth.ok || auth.team_id !== env.SLACK_TEAM_ID || !auth.bot_id || !/^[UW][A-Z0-9]{5,30}$/.test(auth.user_id)) throw new Error('Slack bot installation does not match configured workspace');
      slack = await createSlackService({ ...deps, connect: deps.registry, dispatchPlugin: gateway.dispatchPlugin, pluginId: 'slack-bridge-2ff2', signingSecret: env.SLACK_SIGNING_SECRET, identity: { app: env.SLACK_APP_ID, team: auth.team_id, bot: auth.user_id, teamName: auth.team }, call });
    }
  } catch {
    // A Slack outage must not prevent the account service from starting.
    console.error('Slack integration unavailable. Check its configuration and restart the service.');
  }
  return {
    ...gateway,
    matches: req => slackPath(req) || gateway.matches(req),
    async handleHttp(req, res) {
      const webhook = botWebhookPath(req);
      if (!webhook && !slackPath(req)) return gateway.handleHttp(req, res);
      const service = webhook ? botWebhooks : slack;
      let response;
      try {
        if (!deps.allowLocal && req.headers['x-forwarded-proto'] !== 'https') response = json({ error: 'https_required' }, 403);
        else if (!service) response = json({ error: 'slack_not_configured' }, 503);
        else {
          const request = new Request(`${account.origin}${req.url}`, { method: req.method, headers: req.headers, ...(!['GET', 'HEAD'].includes(req.method) ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
          response = await service.dispatch(request, String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',').at(-1).trim().slice(0, 100));
        }
      } catch { response = json({ error: webhook ? 'webhook_unavailable' : 'slack_unavailable' }, 503); }
      if (!res.destroyed) { res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer())); }
    },
    async close() {
      await deps.stopFileCleanup();
      await slack?.close();
      await Promise.all([botWebhooks.close(), gateway.close()]);
      await deps.db.close();
    }
  };
}

// Next dev can serve the account UI/API without the front door; tunnel traffic
// still requires the front door. Production routes are handled by that process.
let api;
export async function handleConnectApi(request) {
  if (!process.env.CONNECT_DOMAIN) return json({ error: 'connect_not_configured' }, 503);
  try {
    api ??= dependencies(process.env).then(deps => createConnectApi(deps)).catch(error => { api = undefined; throw error; });
    return (await api).dispatch(request);
  } catch { return json({ error: 'connect_unavailable' }, 503); }
}
