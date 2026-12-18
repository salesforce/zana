import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { managedSettings } from './adapters/managed.js';
import { modalBackend } from './adapters/modal.js';
import { loadModalSdk, validImage } from './adapters/modal-transport.js';
import { binding, name } from './contracts.js';
import { privatePath } from './private-path.js';

const imageId = z.string().regex(validImage);
const catalog = z.strictObject({
  version: z.literal(1),
  images: z.array(z.union([
    z.strictObject({ name, imageId }),
    z.strictObject({ name, modalName: z.string().regex(/^(?!im-)[a-zA-Z0-9][\w.-]{0,63}:[a-zA-Z0-9][\w.-]{0,63}$/) }),
    z.strictObject({ name, dockerfile: z.string().regex(/^Dockerfile(?:\.[a-zA-Z0-9_-]{1,64})?$/) })
  ])).min(1).max(64).refine(rows => new Set(rows.map(row => row.name)).size === rows.length)
});
const token = z.string().regex(/^[!-~]{1,512}$/);
const credentials = z.strictObject({ tokenId: token, tokenSecret: token });
const usage = 'Usage: images.ts ROOT TARGET IMAGE SIZE [--resolve-modal | --confirm-paid-modal SHA256]';

type Built = { imageId: string };
interface Layer {
  dockerfileCommands(commands: string[], options: { forceBuild: false }): Layer;
  build(app: object): Promise<Built>;
}
export interface ImageClient {
  apps: { fromName(app: string, options: { createIfMissing: false }): Promise<object> };
  images: { fromName(name: string): Promise<Built>; fromRegistry(base: string): Layer };
  close(): void;
}
type Connect = (account: z.infer<typeof credentials>, signal: AbortSignal) => ImageClient;

const baseImage = /^FROM ([a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64})$/;
const apt = /^RUN apt-get update && apt-get install -y --no-install-recommends(?: [a-z0-9][a-z0-9.+-]*)+$/;
const npm = /^RUN npm install -g (?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+$/;

export function parseDockerfile(bytes: Buffer) {
  const text = bytes.toString('utf8').replaceAll('\r\n', '\n');
  if (bytes.length > 32768 || /[^\x20-\x7e\n]/.test(text)) throw new Error('Expected a small ASCII Dockerfile');
  const [first, ...commands] = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const base = baseImage.exec(first)?.[1];
  if (!base || base.length > 320 || commands.length > 24 ||
    commands.some(line => line.length > 2048 || !(apt.test(line) || npm.test(line)))) {
    throw new Error('Unsupported Dockerfile; use a digest-pinned FROM and approved install lines');
  }
  return { base, commands, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function plan(root: string, targetId: string, preset: string, size: string) {
  const read = (file: string) => JSON.parse(readFileSync(privatePath(join(root, file)), 'utf8'));
  privatePath(root, true);
  const { targets } = z.object({ targets: z.array(binding).min(1).max(64) }).parse(read('config.json'));
  const matches = targets.filter(target => target.id === targetId);
  const target = matches[0];
  const source = catalog.parse(read('images.json')).images.find(row => row.name === preset);
  if (matches.length !== 1 || target.provider !== modalBackend.id || !source) throw new Error('Unknown target or image');
  const { image, agent, relayHost, sourceAccount } = managedSettings.parse(target.settings);
  if (sourceAccount === target.account) throw new Error('Separate source credential required');
  const settings = Object.fromEntries(Object.entries(target.settings).filter(([key]) => !Object.hasOwn(managedSettings.shape, key)));
  const offline = modalBackend.configure({
    image, agent, relayHost, settings: { ...settings, size },
    credential: () => JSON.stringify({ tokenId: 'offline:id', tokenSecret: 'offline:secret' })
  });
  offline.transport.close?.();
  const summary = { target: target.id, preset, size, capacity: { ...offline.capacity } };
  return { summary, source, appName: settings.appName, account: () => credentials.parse(read(`account-${target.account}.key`)) };
}

async function resolveModal(connect: Connect, account: z.infer<typeof credentials>, appName: string,
  source: string | ReturnType<typeof parseDockerfile>) {
  const controller = new AbortController();
  const client = connect(account, controller.signal);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Modal deadline exceeded')), 10 * 60_000);
  });
  try {
    if (typeof source === 'string') return await Promise.race([client.images.fromName(source), deadline]);
    let layer = client.images.fromRegistry(source.base);
    for (const command of source.commands) layer = layer.dockerfileCommands([command], { forceBuild: false });
    const app = await Promise.race([client.apps.fromName(appName, { createIfMissing: false }), deadline]);
    return await Promise.race([layer.build(app), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    client.close();
  }
}

export async function prepareImage(argv: string[], connect?: Connect) {
  const [root, target, preset, size, ...flags] = argv;
  if (!size) throw new Error(usage);
  let prepared;
  try { prepared = plan(root, target, preset, size); }
  catch { throw new Error('Check private config.json, Modal target, images.json and size preset'); }
  const { summary, source, appName, account } = prepared;
  const resolved = (image: string) => ({ ...summary, status: 'resolved' as const, settings: { image, size } });
  if ('imageId' in source) {
    if (flags.length) throw new Error(usage);
    return resolved(source.imageId);
  }
  let request;
  if ('modalName' in source) {
    if (!flags.length) return { ...summary, status: 'planned' as const, modalName: source.modalName };
    if (flags.length !== 1 || flags[0] !== '--resolve-modal') throw new Error(usage);
    request = source.modalName;
  } else {
    let bytes;
    try { bytes = readFileSync(privatePath(join(root, source.dockerfile))); }
    catch { throw new Error('Check the private Dockerfile'); }
    const recipe = parseDockerfile(bytes);
    if (!flags.length) return { ...summary, status: 'planned' as const, sha256: recipe.sha256, layers: recipe.commands.length + 1 };
    if (flags.length !== 2 || flags[0] !== '--confirm-paid-modal' || flags[1] !== recipe.sha256) {
      throw new Error('Review the Dockerfile and confirm its exact SHA256 before a paid build');
    }
    request = recipe;
  }
  if (!connect || process.env.ZCC_SESSION_ID || process.env.ZCC_THREAD_ID) throw new Error('Use an independent operator terminal');
  try {
    const result = await resolveModal(connect, account(), appName, request);
    return resolved(imageId.parse(result.imageId));
  } catch {
    throw new Error('Modal preparation failed; check the account, pinned SDK and provider inventory before retrying');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const connect: Connect = (account, signal) => {
    for (const key of Object.keys(process.env)) if (key.startsWith('MODAL_')) delete process.env[key];
    process.env.MODAL_CONFIG_PATH = '/dev/null';
    process.env.MODAL_SERVER_URL = 'https://api.modal.com:443';
    process.env.MODAL_LOGLEVEL = 'error';
    const { ModalClient } = loadModalSdk();
    return new ModalClient({ ...account, maxThrottleWaitSecs: 0, grpcMiddleware: [async function* (call, options) {
      signal.throwIfAborted();
      const scoped = options.signal instanceof AbortSignal ? AbortSignal.any([signal, options.signal]) : signal;
      return yield* call.next(call.request, { ...options, signal: scoped });
    }] }) as unknown as ImageClient;
  };
  try { console.log(JSON.stringify(await prepareImage(process.argv.slice(2), connect))); }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Image preparation failed');
    process.exitCode = 1;
  }
}
