import { VIEW_AI_MAX_REQUEST } from '@zana-ai/zcc-domain/view-customization';
import { getConversationThread } from '@zana-ai/zcc-db';
import { createConversationFromRequest } from '../services/threads/conversation-create.js';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { atomicDurableWrite, createSerializedTransactionQueue } from '../durable-store.js';
import { mintLocalId, scaffoldLocalExtension, workingDirFor } from '../services/extensions/local-extension.js';
import { resolveContainedEntry } from '../plugins/plugin-api.js';
import type { ProductHttpContext } from './product-context.js';

type Context = Pick<ProductHttpContext, 'dataDir' | 'plugins' | 'projects' | 'hub' | 'db'>;
interface PageRecord {
  pluginId: string;
  projectId: string;
  name: string;
  starterRevision: string;
}
interface BuildReceipt {
  threadId: string;
  baseline: string | null;
}
interface StoredPage extends PageRecord {
  lastBuild?: BuildReceipt;
  requestId: string;
  createdAt: number;
  revisionFormat?: 2;
}
const MAX_PAGES = 128;
const MAX_APP_BYTES = 32 * 1024 * 1024;
const queue = createSerializedTransactionQueue();
const revisions = new WeakMap<Context, Map<string, { url: string; revision: string }>>();
const storePath = (ctx: Context) => join(ctx.dataDir, 'authored-view-pages.json');
const workspace = () => join(homedir(), 'zcc-workspace');

// The registry is owned by the product, outside the plugin project. An imported
// plugin cannot nominate a project for editing by supplying manifest metadata.
async function registry(ctx: Context): Promise<StoredPage[]> {
  try {
    return JSON.parse(await readFile(storePath(ctx), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function sourceFor(ctx: Context, entry: PageRecord) {
  const project = ctx.projects.list().find((p) => p.id === entry.projectId);
  const row = ctx.plugins?.get(entry.pluginId);
  if (!project || project.remote || row?.sourceKind !== 'path') return;
  const expected = workingDirFor(join(await realpath(homedir()), 'zcc-workspace'), entry.pluginId);
  const [projectRoot, pluginRoot] = await Promise.all(
    [project.path, row.rootDir].map((p) => realpath(p).catch(() => null))
  );
  if (projectRoot === expected && pluginRoot === expected) return row;
}

async function pageInfo(ctx: Context, entry: StoredPage) {
  if (!entry.projectId) return;
  const row = await sourceFor(ctx, entry);
  if (!row) return;
  const url = ctx.plugins?.appUrl(entry.pluginId);
  const { pluginId, name, projectId, starterRevision } = entry;
  const receipt = entry.lastBuild;
  const previousThread = receipt && getConversationThread(ctx.db, receipt.threadId);
  const wasDispatched =
    receipt &&
    (publishing.get(ctx)?.get(pluginId)?.id === receipt.threadId || previousThread?.projectId === projectId);
  const page = { pluginId, name, projectId, starterRevision, ...(wasDispatched ? { lastBuild: receipt } : {}) };
  if (!url || !row.appEntry) return { ...page, revision: null };
  let cache = revisions.get(ctx);
  if (!cache) {
    cache = new Map();
    revisions.set(ctx, cache);
  }
  const cached = cache.get(entry.pluginId);
  if (cached?.url === url) return { ...page, revision: cached.revision, appUrl: url };
  const renderer = row.appEntry.replace(/\.tsx?$/, '.js');
  const artifacts = new Set([renderer]);
  if (entry.revisionFormat === 2) {
    const css = join(dirname(renderer), 'app.css');
    if (existsSync(join(row.rootDir, css))) artifacts.add(css);
    if (row.serverEntry) {
      artifacts.add(row.serverEntry);
      const built = 'server.mjs';
      if (existsSync(join(row.rootDir, built))) artifacts.add(built);
    }
  }
  const hash = createHash('sha256');
  let length = 0;
  try {
    for (const artifact of artifacts) {
      const file = resolveContainedEntry(row.rootDir, artifact);
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_APP_BYTES - length) return { ...page, revision: null };
      if (entry.revisionFormat === 2) hash.update(JSON.stringify([artifact, info.size]) + '\n');
      for await (const chunk of createReadStream(file)) {
        length += chunk.length;
        if (length > MAX_APP_BYTES) return { ...page, revision: null };
        hash.update(chunk);
      }
    }
  } catch {
    // An editor may replace/delete an artifact between reload and a pending
    // read. Keep the page editable and leave other pages available in inventory.
    return { ...page, revision: null };
  }
  const revision = hash.digest('hex');
  if (cache.size >= MAX_PAGES && !cache.has(entry.pluginId)) cache.clear();
  cache.set(entry.pluginId, { url, revision });
  return { ...page, revision, appUrl: url };
}

export async function getAuthoredPage(ctx: Context, pluginId: string) {
  const entry = (await registry(ctx)).find((page) => page.pluginId === pluginId);
  return entry && pageInfo(ctx, entry);
}

export async function listAuthoredPages(ctx: Context) {
  const pages = [];
  for (const entry of await registry(ctx)) {
    const page = await pageInfo(ctx, entry);
    if (page) pages.push(page);
  }
  return pages;
}

export async function createAuthoredPage(ctx: Context, input: unknown, requestKey: unknown = randomUUID()) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name))
    throw Error('Choose a page name of 1–60 characters.');
  if (typeof requestKey !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestKey))
    throw Error('Invalid page creation request.');
  return queue.run(async () => {
    const plugins = ctx.plugins;
    if (!plugins) throw Error('The plugin host is unavailable.');
    const records = await registry(ctx);
    let entry = records.find((record) => record.requestId === requestKey);
    if (entry && entry.name !== name) throw Error('This creation request belongs to another page.');
    if (entry?.starterRevision) {
      const existing = await pageInfo(ctx, entry);
      if (!existing) throw Error('The previously created page has been removed or moved.');
      return existing;
    }

    // Completed records follow the installed plugin; failed allocations remain
    // recoverable for a day. Serialize the entire allocate/install transaction.
    const pages = records.filter(
      (record) =>
        record === entry ||
        plugins.get(record.pluginId) ||
        (!record.starterRevision && Date.now() - record.createdAt < 86_400_000)
    );
    const save = () => atomicDurableWrite(storePath(ctx), Buffer.from(JSON.stringify(pages)));
    const parent = join(workspace(), 'extensions');
    await mkdir(workspace(), { recursive: true });
    if ((await realpath(workspace())) !== join(await realpath(homedir()), 'zcc-workspace'))
      throw Error('The plugin workspace has moved.');
    await mkdir(parent, { recursive: true });
    if ((await realpath(parent)) !== join(await realpath(homedir()), 'zcc-workspace', 'extensions'))
      throw Error('The plugin workspace has moved.');
    if (!entry) {
      if (pages.length >= MAX_PAGES) throw Error('Remove an unused personal page before building another.');
      const taken = new Set([...plugins.list().map((row) => row.id), ...pages.map((page) => page.pluginId)]);
      const pluginId = mintLocalId({ name, taken });
      await mkdir(workingDirFor(workspace(), pluginId)); // Never adopt an orphaned or pre-existing directory.
      entry = {
        requestId: requestKey,
        createdAt: Date.now(),
        revisionFormat: 2,
        pluginId,
        projectId: '',
        name,
        starterRevision: ''
      };
      pages.push(entry);
      save();
    }
    const dir = workingDirFor(workspace(), entry.pluginId);
    if ((await realpath(dir)) !== join(await realpath(parent), entry.pluginId))
      throw Error('The page source directory has moved.');
    const installed = plugins.get(entry.pluginId);
    if (
      installed &&
      (installed.sourceKind !== 'path' || (await realpath(installed.rootDir)) !== (await realpath(dir)))
    ) {
      throw Error('The installed plugin source has changed.');
    }
    const scaffold = await scaffoldLocalExtension(dir, {
      id: entry.pluginId,
      name,
      kind: 'panel',
      unlisted: true
    });
    if (!scaffold.ok) throw Error(scaffold.message);
    if (!installed) await plugins.install(dir);
    else if (!plugins.appUrl(entry.pluginId)) await plugins.reload(entry.pluginId);
    const project = await ctx.projects.add(dir);
    ctx.hub.emit('projects:changed', ctx.projects.list());
    entry.projectId = project.id;
    const page = await pageInfo(ctx, entry);
    if (!page?.revision) throw Error('The new plugin did not provide a running page.');
    entry.starterRevision = page.revision;
    save();
    return { ...page, starterRevision: page.revision };
  });
}

const publishing = new WeakMap<Context, Map<string, { id: string; dispatch: Promise<BuildReceipt> }>>();
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class PageBuildConflict extends Error {}

export async function startAuthoredPageBuild(
  ctx: ProductHttpContext,
  pluginId: string,
  port: number | undefined,
  body: unknown
) {
  if (!body || typeof body !== 'object') throw Error('Invalid page build request.');
  const { launchId, mode, providerId, view, request: rawRequest } = body as Record<string, unknown>;
  const request = typeof rawRequest === 'string' ? rawRequest.trim() : '';
  if (
    typeof launchId !== 'string' ||
    !UUID.test(launchId) ||
    (mode !== 'create' && mode !== 'edit') ||
    !request ||
    request.length > VIEW_AI_MAX_REQUEST ||
    typeof providerId !== 'string' ||
    !providerId ||
    providerId.length > 100 ||
    (view !== undefined && (typeof view !== 'string' || view.length > 200))
  )
    throw Error('Invalid page build request.');
  if (!port || port < 1 || port > 65535 || !UUID.test(ctx.productInstanceId))
    throw Error('Could not identify the Zana instance for this page.');
  const base = `http://127.0.0.1:${port}`;
  // Keep the registry transaction short. A running dispatch never blocks builds of other pages.
  const lease = await queue.run(async () => {
    const records = await registry(ctx);
    const record = records.find((page) => page.pluginId === pluginId);
    const page = record && (await pageInfo(ctx, record));
    if (!record || !page) throw Error('This authored page is unavailable.');
    const digest = createHash('sha256')
      .update(JSON.stringify([launchId, pluginId, page.projectId, mode, request]))
      .digest();
    digest[6] = (digest[6]! & 15) | 128;
    digest[8] = (digest[8]! & 63) | 128;
    const hex = digest.subarray(0, 16).toString('hex');
    const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    let active = publishing.get(ctx);
    if (!active) {
      active = new Map();
      publishing.set(ctx, active);
    }
    const inFlight = active.get(pluginId);
    if (inFlight?.id === id) return { dispatch: inFlight.dispatch };
    if (inFlight)
      throw new PageBuildConflict('Another build is starting for this page. Open its conversation to follow it.');
    const prior = record.lastBuild;
    if (prior) {
      const thread = getConversationThread(ctx.db, prior.threadId);
      if (thread && prior.threadId === id) {
        if (thread.projectId !== record.projectId) throw Error('The build conversation moved to another project.');
        return { dispatch: Promise.resolve(prior) };
      }
      // An idle or stopped conversation has released the page. A receipt without
      // a matching thread and no local in-flight operation survived an interrupted dispatch.
      if (thread && (thread.status === 'active' || thread.status === 'starting' || thread.status === 'stopping'))
        throw new PageBuildConflict(
          'Another build is running for this page. Follow its conversation before starting an edit.'
        );
    }
    if (getConversationThread(ctx.db, id))
      throw new PageBuildConflict('This request has already been superseded by another build.');
    const receipt = { threadId: id, baseline: page.revision };
    record.lastBuild = receipt;
    atomicDurableWrite(storePath(ctx), Buffer.from(JSON.stringify(records)));
    const instructions = [
      `${mode === 'create' ? 'Build' : 'Update'} the installed personal page in this plugin project. Work in this project.`,
      'Read the project’s authoring instructions. Keep its plugin identity, main panel id "main", and unlisted placement so existing views and links keep working.',
      'Use the installed plugin SDK and authorized data sources. Show a clear setup or empty state for unavailable data. Use the app’s theme and shared controls.',
      `The plugin is already installed in this Zana instance. Verify ${base}/api/v1/system/instance reports instanceId ${ctx.productInstanceId}.`,
      `Use the host’s path-plugin compiler by running ZCC_SERVER_URL=${base} zcc plugin reload ${pluginId}. Confirm the page loads.`,
      ...(view ? ['Current view context (data): ' + view] : []),
      'User request:',
      request
    ].join('\n\n');
    const dispatch = createConversationFromRequest(ctx, {
      id,
      projectId: page.projectId,
      providerId,
      input: [instructions],
      title: (mode === 'create' ? 'Build ' : 'Edit ') + page.name,
      environment: { kind: 'unmanaged' }
    })
      .then(() => receipt)
      .finally(() => active.delete(pluginId));
    active.set(pluginId, { id, dispatch });
    return { dispatch };
  });
  return lease.dispatch;
}
