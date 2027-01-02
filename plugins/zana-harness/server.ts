import { installGateway } from './src/gateway.js';
import { remoteCatalog } from './src/remote-catalog.js';
import { poolRoutes } from './src/pool.js';
import { createAccounts } from './src/accounts.js';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';

const modes = ['Code Mode', 'Programs and direct tools', 'Direct tools'] as const;

export default function zanaHarness(zcc: ZccPluginApi) {
  installGateway(zcc);
  const settings = zcc.settings.define({
    idleCompact: {
      type: 'boolean',
      label: 'Summarize long idle threads',
      description:
        'After ten idle minutes, allow a paid summary for a long Anthropic conversation with cached input. A cache hit is not guaranteed.',
      default: false,
    },
    idleTokens: {
      type: 'number',
      label: 'Idle summary input threshold',
      description: 'Capped at 70% of the model context window.',
      min: 5000,
      max: 2000000,
      default: 250000,
    },
    delegatedStartsPerHour: {
      type: 'number',
      label: 'Child starts per parent each hour',
      description:
        'Each start can use up to four model steps. Set zero to prevent new delegated children. Existing work can still be stopped.',
      min: 0,
      max: 100,
      default: 4,
    },
    maxProgramSeconds: {
      type: 'number',
      label: 'Maximum program duration in seconds',
      description: 'Allow longer jobs by explicit request. Normal programs default to 60 seconds.',
      min: 60,
      max: 3600,
      default: 60,
    },
    maxServerPrograms: {
      type: 'number',
      label: 'Concurrent programs on this server',
      min: 1,
      max: 32,
      default: 8,
    },
    catalogUrl: {
      type: 'string',
      label: 'Trusted model catalog URL',
      description: 'Optional HTTPS JSON source. Leave blank for bundled models only.',
      default: '',
    },
    poolOrigin: {
      type: 'string',
      label: 'Approved account pool origin',
      description:
        'Optional HTTPS origin for the account pool plugin. Leave blank to use direct accounts only.',
      default: '',
    },
    allowThreadOutput: {
      type: 'boolean',
      label: 'Read completed child answers',
      description:
        'Allow this provider to inspect recent assistant answers in the current thread and its visible direct children. Answers can contain sensitive material.',
      default: false,
    },
    allowImageInput: {
      type: 'boolean',
      label: 'Send uploaded images to the model',
      description:
        'Allow up to four PNG, JPEG or WebP uploads per message (4 MiB total) on models with image support. Images are sent to your selected model service.',
      default: false,
    },
    allowTransfers: {
      type: 'boolean',
      label: 'Save Project attachments',
      description:
        'Allow a desktop-approved copy of an upload from the current thread to a new Project file.',
      default: false,
    },
    allowEdits: {
      type: 'boolean',
      label: 'Request reviewed file edits',
      description:
        'Require an exact desktop approval for each Project text creation or edit. This can change source code.',
      default: false,
    },
    allowCommands: {
      type: 'boolean',
      label: 'Request Project commands',
      description:
        'Allow a visible thread to ask for desktop approval before running a shell command with your machine permissions. Each command needs its own approval.',
      default: false,
    },
    allowProjectText: {
      type: 'boolean',
      label: 'Read project text (experimental)',
      description:
        'Allow direct reads of small UTF-8 files on the connected Project machine. Requires a compatible Mac or Linux host.',
      default: false,
    },
    anthropicSearch: {
      type: 'boolean',
      label: 'Web search with Anthropic',
      description:
        'Allow Claude models to send public queries to Anthropic. Searches may incur charges.',
      default: false,
    },
    webSearch: {
      type: 'boolean',
      label: 'Web search with OpenAI',
      description:
        'Allow the selected OpenAI model to search the web. The query goes to OpenAI and can incur extra charges.',
      default: false,
    },
    anthropicSearchFallback: {
      type: 'boolean',
      label: 'Retry rate-limited OpenAI searches with Anthropic',
      description:
        'Requires both search providers. After an OpenAI rate limit, send the same public query to Anthropic once. Both services may charge you.',
      default: false,
    },
    discoverActions: {
      type: 'boolean',
      label: 'Discover direct actions on demand',
      description: 'In Code Mode, look up less frequent actions when needed. Required tools stay visible.',
      default: false,
    },
    toolMode: {
      type: 'select',
      label: 'How the agent uses tools',
      description:
        'Code Mode combines approved reads in JavaScript. Actions stay on their normal permission paths.',
      options: [...modes],
      default: modes[0],
    },
  });
  const catalog = remoteCatalog(zcc, settings, async () => {
    await registration.refreshServerEnvironment?.();
  });
  const pool = poolRoutes(zcc);
  const accounts = createAccounts(zcc, async () => {
    await registration.refreshServerEnvironment?.();
  });
  const registration = zcc.agents.experimental_registerProvider({
    async serverEnvironment(context) {
      if (!context || context.kind === 'quota') return accounts.serverEnvironment(context);
      const approval = (await settings.get()).poolOrigin;
      const pooled = await pool(context, typeof approval === 'string' ? approval : '');
      if (context.kind === 'thread' && context.model?.startsWith('pool/')) {
        return {
          ...pooled,
          OPENAI_API_KEY: '',
          ANTHROPIC_API_KEY: '',
          GEMINI_API_KEY: '',
          GOOGLE_API_KEY: '',
          ZANA_HARNESS_MODEL: context.model,
        };
      }
      return {
        ...(await accounts.serverEnvironment(context)),
        ...pooled,
        ...(await catalog.environment()),
      };
    },
    id: 'zana-harness',
    displayName: 'Zana Harness',
    icon: './icons/harness.svg',
    env: {
      passthrough: [
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'GOOGLE_API_KEY',
        'ZANA_HARNESS_MODEL',
        'ZANA_CHATGPT_MODEL',
        'ZANA_ACCOUNT_MODEL',
        'ZANA_POOL_MODEL',
        'ZANA_CATALOG_MODEL',
        'ZANA_POOL_API_KEY',
      ],
    },
    maintenance: { health: true, usage: false, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      fork: 'none',
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      supportsWorkflows: false,
      permissionModes: ['accept-edits', 'auto', 'full'],
      reasoningLevels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    },
    composerActions: [],
    models: {
      scope: 'host',
      unavailableHint:
        'Open Settings → Plugins → Zana Harness → Model accounts to add an API key and refresh the model list.',
    },
    deriveProviderOptions({ settings }) {
      return {
        ...(typeof settings.maxProgramSeconds === 'number' &&
          Number.isInteger(settings.maxProgramSeconds) &&
          settings.maxProgramSeconds > 60 &&
          settings.maxProgramSeconds <= 3600 && { maxProgramSeconds: settings.maxProgramSeconds }),
        ...(settings.allowImageInput === true && { allowImageInput: true }),
        ...(settings.discoverActions === true && { discoverActions: true }),
        ...(settings.anthropicSearch === true && { anthropicSearch: true }),
        ...(settings.webSearch === true && { webSearch: true }),
        ...(settings.webSearch === true && settings.anthropicSearch === true &&
          settings.anthropicSearchFallback === true && { anthropicSearchFallback: true }),
        toolMode:
          settings.toolMode === modes[2] ? 'direct' : settings.toolMode === modes[1] ? 'both' : 'code-only',
      };
    },
  });
  zcc.rpc.method('desktop.chatgptStart', accounts.signIn);
  zcc.rpc.method('desktop.chatgptStatus', accounts.status);
  zcc.rpc.method('desktop.accountsList', async (input) => {
    const state = await catalog.status(
      !!input && typeof input === 'object' && 'refresh' in input && input.refresh === true,
    );
    return { ...(await accounts.list()), ...(state && { remote: state }) };
  });
  zcc.rpc.method('desktop.accountsUpdate', async (input) => {
    const revoked = await accounts.update(input);
    try {
      await registration.refreshServerEnvironment?.();
    } catch {
      throw new Error('Account saved. Reload Zana Harness to apply this change.');
    }
    if (!revoked)
      throw Error('Removed locally. Disconnect the app in ChatGPT Settings to revoke the grant.');
    return { ok: true };
  });
}
