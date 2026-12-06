import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { toolInstructions } from '../instructions.js';
import { BotValidationError } from '../model.js';
import { errorMessage, type BotService } from '../service.js';
import { HelperCatalog } from './catalog-refresh.js';
import { browseGuides, guideMarkdown, HELPER_GUIDES_CHANGED } from './catalog.js';

export async function registerHelper(zcc: ZccPluginApi, service: BotService): Promise<() => Promise<void>> {
  const catalog = new HelperCatalog(
    zcc.storage.kv,
    fetch,
    () => zcc.realtime.publish(HELPER_GUIDES_CHANGED, {}),
    message => zcc.log.debug(message)
  );
  await configureRefresh(zcc, catalog);
  zcc.rpc.method('helperGuides', () => catalog.entries());
  zcc.agents.registerTool({
    name: 'bot_search_zana_guides',
    description: toolInstructions.bot_search_zana_guides,
    parameters: {
      type: 'object', properties: { query: { type: 'string', description: 'A Zana feature name or question.' } },
      required: ['query'], additionalProperties: false
    },
    presentation: { label: { pending: 'Searching Zana guides', completed: 'Searched Zana guides' }, icon: { glyph: 'Search' } },
    execute: async (raw, ctx) => {
      const role = service.roleOf(ctx.threadId);
      if ((role.kind !== 'main' && role.kind !== 'topic') || !role.bot.isHelper) {
        throw new BotValidationError('Open Zana Helper chat to search Zana guides.');
      }
      const value = (raw as { query?: unknown } | null)?.query;
      const query = typeof value === 'string' ? value.trim() : '';
      if (!query) throw new BotValidationError('query is required');
      if (query.length > 2_000) throw new BotValidationError('Use a search query of up to 2,000 characters.');
      return browseGuides(await catalog.entries(), query).slice(0, 4)
        .map(({ title, text, url }) => ({ title, text: guideMarkdown(text, url).slice(0, 6_000), url }));
    }
  });
  return () => service.store.provisionHelper(async () => {
    const projects = await zcc.sdk.projects.list();
    return projects.find(row => row.quickAgent)?.id;
  }).catch((error: unknown) => zcc.log.warn(`could not provision Zana Helper: ${errorMessage(error)}`));
}

async function configureRefresh(zcc: ZccPluginApi, catalog: HelperCatalog): Promise<void> {
  const settings = zcc.settings.define({
    downloadGuideUpdates: {
      type: 'boolean',
      label: 'Download Zana guide updates',
      description: 'Check raw.githubusercontent.com for updates to the guides. Bundled and previously downloaded guides are available offline.',
      default: true
    }
  });
  let refreshSettingChanged = false;
  settings.onChange(values => {
    refreshSettingChanged = true;
    catalog.setRefreshEnabled(values.downloadGuideUpdates === true);
  });
  zcc.onDispose(() => catalog.setRefreshEnabled(false));
  const initialSettings = await settings.get().catch((error: unknown) => {
    zcc.log.warn(`could not load Bots settings: ${errorMessage(error)}`);
    return undefined;
  });
  if (!refreshSettingChanged) catalog.setRefreshEnabled(initialSettings?.downloadGuideUpdates === true);
}
