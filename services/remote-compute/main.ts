import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { privatePath } from './private-path.js';
import { z } from 'zod';
import { accountLimits, binding, name, Targets } from './contracts.js';
import { RemoteWorker } from './worker.js';
import { teamConfig } from './team-contract.js';
import { consoleServer } from './http.js';
import { providers, type ControllerProviders } from './providers.js';
import { planner, summarize } from './adapters/planner.js';
import { slack } from './adapters/notifications.js';

export function configure(directory: string, extensions?: ControllerProviders) {
  const root = privatePath(directory, true);
  const read = (file: string) => readFileSync(privatePath(join(root, file)), 'utf8').trim();
  const config = z.strictObject({
    port: z.number().int().min(1024).max(65535), capacity: z.number().int().min(1).max(32),
    dailyLimit: z.number().int().min(1).max(1000).default(24),
    accountLimits: accountLimits.optional(),
    team: teamConfig.optional(),
    slackAccount: name.optional(),
    targets: z.array(binding).min(1).max(64), planner: z.strictObject({ account: name, model: name }).optional()
  }).parse(JSON.parse(read('config.json')));
  const targets = new Targets();
  const key = read('operator.key');
  const credential = (account: string) => {
    const secret = read(`account-${account}.key`);
    if (!secret || secret === key) throw new Error('Invalid provider credential');
    return secret;
  };
  const central = config.planner && planner(credential(config.planner.account), config.planner.model);
  const compare = config.planner && summarize(credential(config.planner.account), config.planner.model);
  const notify = config.slackAccount && slack(credential(config.slackAccount));
  const file = join(root, 'worker.db');
  if (existsSync(file)) {
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error('Unsafe database');
  }
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid operator key');
  let worker: RemoteWorker;
  const registry = providers(credential, () => worker.machineStore(), extensions);
  try {
    for (const target of config.targets) {
      const provider = registry.create(target);
      try { targets.add(target, provider); } catch (error) {
        provider.close?.();
        throw error;
      }
    }
    worker = new RemoteWorker(file, targets, config.capacity, config.dailyLimit, notify || undefined, config.accountLimits, config.team);
  } catch (error) {
    targets.close();
    throw error;
  }
  return { server: consoleServer(worker, key, central, compare), worker, port: config.port };
}

export function start(directory: string, extensions?: ControllerProviders) {
  if (process.env.ZCC_SESSION_ID || process.env.ZCC_THREAD_ID) throw new Error('Use the service account');
  process.umask(0o077);
  const { server, worker, port } = configure(directory, extensions);
  let current: Promise<void> | undefined;
  const tick = () => {
    if (!current) current = worker.tick().catch(() => {
      console.error('Remote work tick failed; inspect private storage and provider status');
    }).finally(() => { current = undefined; });
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  server.listen(port, '127.0.0.1', () => {
    console.log(`Remote work listening on loopback:${port}`);
    timer = setInterval(tick, 15_000);
    tick();
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await current;
    worker.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { start(process.argv[2]); } catch {
    console.error('Remote work startup refused. Check ownership, configuration, provider dependencies and database lock.');
    process.exitCode = 1;
  }
}
