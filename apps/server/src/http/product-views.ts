import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DEFAULT_VIEW_ID, defaultViewLayout, isPersonalViewId, savedViewProfileSchema, startupViewId,
  viewCatalogueInputSchema, viewCommandInputSchema, type SavedViewProfile, type ViewProfilePreferences, type ViewSummary,
} from '@zana-ai/zcc-domain';
import { viewProfileRevision } from '../services/config/view-profile-revision.js';
import { readJsonBody, sendJson } from './json.js';
import { setProductConfig } from './product-config.js';
import type { ProductHttpContext } from './product-context.js';

const liveCatalogues = new WeakMap<ProductHttpContext, Map<string, SavedViewProfile>>();

class ViewOperationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function inventory(ctx: ProductHttpContext, preferences?: ViewProfilePreferences) {
  const views = new Map([...(liveCatalogues.get(ctx) ?? [])].filter(([id]) => !isPersonalViewId(id) || preferences?.entries[id]));
  if (!views.has(DEFAULT_VIEW_ID)) views.set(DEFAULT_VIEW_ID, defaultViewLayout);
  for (const [id, saved] of Object.entries(preferences?.entries ?? {})) {
    if (saved) {
      // Live rows contribute available options. Persisted row values and order win.
      const configured = new Set(saved.destinations.map(row => row.id));
      const extra = views.get(id)?.destinations.filter(row => !configured.has(row.id)) ?? [];
      const destinations = [...saved.destinations, ...extra.slice(0, 128 - saved.destinations.length)];
      views.set(id, { ...saved, destinations });
    }
  }
  return views;
}

function summarize(id: string, layout: SavedViewProfile, preferences?: ViewProfilePreferences): ViewSummary {
  return {
    id, name: layout.name, provider: layout.provider,
    source: id === DEFAULT_VIEW_ID ? 'built-in' : isPersonalViewId(id) ? 'personal' : 'plugin',
    hidden: preferences?.hidden?.[id] === true, startup: startupViewId(preferences) === id,
  };
}

export async function runViewOperation(ctx: ProductHttpContext, input: unknown) {
  const parsed = viewCommandInputSchema.safeParse(input);
  if (!parsed.success) throw new ViewOperationError(400, 'Invalid View request.');
  const { action, id, patch, name, revision, confirmDelete } = parsed.data;
  const preferences = ctx.config.getConfig().viewProfilePreferences;
  const views = inventory(ctx, preferences);
  if (action === 'list') return { views: [...views].map(([id, layout]) => summarize(id, layout, preferences)) };
  if (!id) throw new ViewOperationError(400, 'Specify the exact View ID from the list.');
  const layout = views.get(id);
  if (!layout) throw new ViewOperationError(404, 'View not found. List Views again.');
  const saved = preferences?.entries[id];
  const currentRevision = viewProfileRevision(saved);
  if (action === 'get') return { view: summarize(id, layout, preferences), layout, revision: currentRevision };
  if (revision && revision !== currentRevision) throw new ViewOperationError(409, 'This View changed. Read it again before saving.');

  const delta: ViewProfilePreferences = { version: 2, entries: {}, ifMatch: { id, revision: currentRevision } };
  let resultId = id;
  let resultLayout = layout;
  switch (action) {
    case 'update': {
      if (!patch) throw new ViewOperationError(400, 'Supply a layout patch.');
      if (id === DEFAULT_VIEW_ID && patch.name && patch.name !== defaultViewLayout.name) {
        throw new ViewOperationError(400, 'Default cannot be renamed. Duplicate it to give the copy a name.');
      }
      const next = savedViewProfileSchema.safeParse({ ...layout, ...patch,
        basicHome: patch.basicHome === null ? undefined : patch.basicHome ?? layout.basicHome,
        connectionId: patch.connectionId === null ? undefined : patch.connectionId ?? layout.connectionId,
      });
      if (!next.success) throw new ViewOperationError(422, 'Invalid layout. Keep Home in the visible destinations, and Basic home in the visible Basic shortcuts.');
      delta.entries[id] = resultLayout = next.data;
      break;
    }
    case 'duplicate': {
      const requested = name ?? layout.name.slice(0, 70) + ' copy';
      const existing = new Set([...views.values()].map(view => view.name.toLowerCase()));
      let copyName = requested;
      for (let n = 2; existing.has(copyName.toLowerCase()); n++) copyName = requested.slice(0, 74) + ' (' + n + ')';
      resultId = 'local-' + randomUUID();
      resultLayout = { ...layout, name: copyName, source: undefined };
      delta.entries[resultId] = resultLayout;
      break;
    }
    case 'show':
    case 'hide':
      if (id === DEFAULT_VIEW_ID) throw new ViewOperationError(400, 'Default is always visible.');
      delta.hidden = { [id]: action === 'hide' };
      break;
    case 'startup':
      delta.defaultId = id;
      break;
    case 'delete':
      if (!isPersonalViewId(id)) throw new ViewOperationError(400, 'Only personal Views can be deleted.');
      if (!confirmDelete) throw new ViewOperationError(400, 'Confirm deletion of the personal View.');
      delta.entries[id] = null;
      break;
  }
  const config = await setProductConfig(ctx, { viewProfilePreferences: delta });
  ctx.hub.emit('config:changed', config);
  if (action === 'delete') return { deleted: id, startupId: startupViewId(config.viewProfilePreferences) };
  return { view: summarize(resultId, resultLayout, config.viewProfilePreferences),
    revision: viewProfileRevision(config.viewProfilePreferences?.entries[resultId]) };
}

export async function handleProductViewsApi(request: IncomingMessage, response: ServerResponse, ctx: ProductHttpContext, path: string, method: string): Promise<boolean> {
  if (path !== '/api/v1/views' && path !== '/api/v1/views/catalogue') return false;
  if (method !== 'POST') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }
  try {
    const input = await readJsonBody(request, path.endsWith('/catalogue') ? 1_000_000 : 192_000);
    if (path.endsWith('/catalogue')) {
      const parsed = viewCatalogueInputSchema.safeParse(input);
      if (!parsed.success) throw new ViewOperationError(400, 'Invalid View catalogue.');
      liveCatalogues.set(ctx, new Map(parsed.data.views.map(({ id, layout }) => [id, layout])));
      sendJson(response, 200, { ok: true });
    } else {
      sendJson(response, 200, await runViewOperation(ctx, input));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'View operation failed.';
    const status = error instanceof ViewOperationError ? error.status
      : message === 'request body too large' ? 413 : message.startsWith('This View changed.') ? 409 : 400;
    sendJson(response, status, { error: message });
  }
  return true;
}
