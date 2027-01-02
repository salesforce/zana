import { applyCatalog } from './remote-catalog.js';
import { poolProvider } from './pool.js';
import { routeProvider, type RouteAttempt } from './quota.js';
import { routes, qualify, accountModel, isEligible } from './routes.js';
import type { Api, Model, ModelThinkingLevel } from '@earendil-works/pi-ai';
import { createModels, getSupportedThinkingLevels, type Models } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import type { ModelRef } from '@earendil-works/pi-durable';
import type { AvailableModel } from '@zana-ai/zcc-plugin-sdk/provider-bridge';

export type OfferedModel = AvailableModel;
type Level = AvailableModel['defaultReasoningEffort'];
export interface ModelChoices {
  model?: string | null;
  reasoningLevel?: string;
}

export interface AgentSettings {
  model: ModelRef;
  thinkingLevel: ModelThinkingLevel;
}

export interface AgentModels {
  readonly models: Models;
  listCatalog(): { models: OfferedModel[]; selectedOnlyModels: OfferedModel[] };
  settingsFor(options: ModelChoices, current?: ModelRef): AgentSettings;
  contextWindowOf(ref: ModelRef): number | null;
  health(): { available: boolean; message?: string };
  redact(text: string): string;
}

const levels: Partial<Record<ModelThinkingLevel, Level>> = {
  off: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
};

const defaults = ['openai/gpt-5.4-mini', 'anthropic/claude-sonnet-4-6', 'google/gemini-3.5-flash'];
const setup =
  'On this machine, open Settings → Plugins → Zana Harness → Model accounts and add a key. You can also set OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or GOOGLE_API_KEY on the server.';
const invalidDefault = 'Choose a configured provider/model in ZANA_HARNESS_MODEL or clear that setting.';
const nameOf = (model: Model<Api>) => `${model.provider}/${model.id}`;

function describe(model: Model<Api>, selected: string | undefined): OfferedModel {
  const supportedReasoningEfforts = getSupportedThinkingLevels(model).flatMap((level) => {
    const reasoningEffort = levels[level];
    return reasoningEffort
      ? [
          {
            reasoningEffort,
            description: reasoningEffort === 'none' ? 'No extended thinking' : reasoningEffort,
          },
        ]
      : [];
  });
  const id = nameOf(model);
  return {
    id,
    model: id,
    displayName: model.name,
    routeProviderId: model.provider,
    supportsImageInput: model.input.includes('image'),
    description: `${model.provider} · ${model.contextWindow.toLocaleString('en-US')} token context`,
    supportedReasoningEfforts,
    defaultReasoningEffort:
      supportedReasoningEfforts.find((e) => e.reasoningEffort === 'medium')?.reasoningEffort ??
      supportedReasoningEfforts[0].reasoningEffort,
    isDefault: selected === id,
  };
}

// Called once by the trusted host bridge. Only the named keys are made available to
// Pi's credential resolver. Conversation options never select endpoints or credentials.
export function createAgentModels(
  env: Readonly<Record<string, string | undefined>> = process.env,
  route?: RouteAttempt,
): AgentModels {
  const keys = new Map<string, string>();
  function read(name: string): string | undefined {
    const value = Object.hasOwn(env, name) ? env[name]?.trim() : undefined;
    return value && !/[\u0000-\u001f\u007f]/u.test(value) ? value : undefined;
  }
  const models = createModels({
    authContext: { env: async (name) => keys.get(name), fileExists: async () => false },
  });
  for (const [key, provider] of [
    ['OPENAI_API_KEY', openaiProvider],
    ['ANTHROPIC_API_KEY', anthropicProvider],
    ['GEMINI_API_KEY', googleProvider],
  ] as const) {
    const credential = read(key) ?? (key === 'GEMINI_API_KEY' ? read('GOOGLE_API_KEY') : undefined);
    if (!credential) continue;
    keys.set(key, credential);
    const source = provider();
    applyCatalog(source, read('ZANA_CATALOG_MODEL'));
    if (route && !(source.id === 'openai' && env.ZANA_CHATGPT_MODEL)) {
      routeProvider(source, async (info, signal) => {
        const next = await route(info, signal);
        if (next) keys.set('fallback-redaction-' + key, next.key);
        return next;
      });
    }
    models.setProvider(source);
  }

  const pool = read('ZANA_POOL_MODEL');
  if (pool) {
    const token = read('ZANA_POOL_API_KEY');
    if (token) keys.set('pool-redaction', token);
    models.setProvider(poolProvider(pool, token));
  }
  const accounts = routes.parse(JSON.parse(read('ZANA_ACCOUNT_MODEL') ?? '[]'));
  const permitted = read('ZANA_CHATGPT_MODEL')?.split(',');
  const catalog = new Map(
    models
      .getModels()
      .filter((m) => m.provider !== 'openai' || !permitted || permitted.includes(m.id))
      .map((model) => [nameOf(model), model]),
  );
  const configured = env.ZANA_HARNESS_MODEL?.trim();
  const selected = configured || defaults.find((id) => catalog.has(id)) || catalog.keys().next().value;
  const problem = !catalog.size ? setup : !selected || !catalog.has(selected) ? invalidDefault : undefined;

  return {
    models,
    health: () => (problem ? { available: false, message: problem } : { available: true }),
    listCatalog() {
      const offered = [...catalog.values()].map((model) => describe(model, selected));
      for (const model of models.getModels()) {
        for (const a of accounts.filter((row) => isEligible(row, model.provider, model.id))) {
          const base = describe(model, undefined);
          const id = accountModel(base.id, a.id);
          offered.push({
            ...base,
            id,
            model: id,
            displayName: base.displayName + ' · ' + a.label,
            isDefault: false,
          });
        }
      }
      return {
        models: offered.sort((a, b) => Number(b.isDefault) - Number(a.isDefault)),
        selectedOnlyModels: [],
      };
    },
    settingsFor(options, current) {
      const requested = options.model;
      const id =
        requested === undefined || requested === null
          ? current
            ? `${current.provider}/${current.modelId}`
            : selected
          : requested === 'default'
            ? selected
            : requested;
      if (!catalog.size) throw new Error(setup);
      const choice = id?.includes('@') ? qualify(id) : undefined;
      if (
        choice &&
        !accounts.some(
          (a) => a.selected && choice.id === a.id && isEligible(a, choice.provider, choice.model),
        )
      )
        throw Error('Choose a valid account for this model.');
      const model = choice
        ? catalog.get(choice.provider + '/' + choice.model)
        : id
          ? catalog.get(id)
          : undefined;
      if (!model)
        throw new Error(
          id === selected ? invalidDefault : 'Choose a model from this machine’s Zana Harness catalog.',
        );
      const effort = options.reasoningLevel ?? describe(model, selected).defaultReasoningEffort;
      const thinkingLevel = getSupportedThinkingLevels(model).find((level) => levels[level] === effort);
      if (!thinkingLevel) throw new Error('Choose a reasoning level supported by this model.');
      return { model: { provider: model.provider, modelId: model.id }, thinkingLevel };
    },
    contextWindowOf(ref) {
      return catalog.get(`${ref.provider}/${ref.modelId}`)?.contextWindow ?? null;
    },
    redact(text) {
      for (const key of keys.values()) text = text.replaceAll(key, '[redacted]');
      return text;
    },
  };
}
