import { z } from 'zod';
import type { EngineTool } from './engine.js';

// Only stable product operations. A new plugin, approval UI or workflow action
// must not become indirectly callable merely because someone installed it.
const groups = {
  library: ['library_read', 'library_write', 'library_remove'],
  scheduler: [
    'schedule_get',
    'schedule_update',
    'schedule_reload',
    'schedule_run_now',
    'schedule_set_enabled',
    'schedule_retry',
    'schedule_dismiss',
  ],
  projects: ['list_projects'],
  agents: ['register_agent', 'list_agents', 'find_agent', 'agent_send', 'agent_inbox'],
  goals: ['goal_create', 'goal_list'],
  inbox: ['inbox_push', 'suggest_action'],
};
const owners = new Map(
  Object.entries(groups).flatMap(([group, names]) => names.map((name) => [name, group] as const)),
);
const query = z.strictObject({
  group: z.string().max(48).optional(),
  name: z.string().max(128).optional(),
  offset: z.int().min(0).max(128).optional(),
});
const action = z.strictObject({ name: z.string().max(128), input: z.record(z.string(), z.unknown()) });
const deny = () => ({
  success: false,
  contentItems: [{ type: 'inputText', text: 'Unavailable action. Check zana_discover.' }],
});

export function discoverActions(tools: EngineTool[], pinned: Set<string>) {
  const selected = tools
    .filter((t) => owners.has(t.name) && !pinned.has(t.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const entries = new Map(selected.map((t) => [t.name, t]));
  if (entries.size < 3 || tools.some((t) => t.name === 'zana_discover' || t.name === 'zana_action'))
    return '';
  const discover: EngineTool = {
    name: 'zana_discover',
    description:
      'List direct actions by group. Pass name for the exact schema. Follow nextOffset. Discovery never executes an action.',
    inputSchema: z.toJSONSchema(query),
    async execute(raw, signal) {
      signal.throwIfAborted();
      const parsed = query.safeParse(raw);
      if (!parsed.success) return deny();
      const { group, name, offset = 0 } = parsed.data;
      if (name !== undefined) {
        const item = entries.get(name);
        if (!item || (group !== undefined && owners.get(name) !== group)) return deny();
        return {
          name,
          group: owners.get(name),
          description: item.description,
          inputSchema: item.inputSchema,
          example: { name, input: 'Supply the required fields from inputSchema' },
          result: 'Host response or an outputId for script_output',
        };
      }
      const matches = selected.filter((t) => group === undefined || owners.get(t.name) === group);
      const page = matches.slice(offset, offset + 8);
      return {
        actions: page.map((t) => ({
          name: t.name,
          group: owners.get(t.name),
          description: t.description.slice(0, 120),
        })),
        nextOffset: offset + page.length < matches.length ? offset + page.length : null,
      };
    },
  };
  const call: EngineTool = {
    name: 'zana_action',
    description:
      'Call one direct action by exact name and input from zana_discover. Normal permissions and approvals apply.',
    inputSchema: z.toJSONSchema(action),
    async execute(raw, signal, id) {
      signal.throwIfAborted();
      const parsed = action.safeParse(raw);
      if (!parsed.success) return deny();
      const item = entries.get(parsed.data.name);
      if (!item) return deny();
      return item.execute(parsed.data.input, signal, id);
    },
    displayName: (raw) =>
      typeof raw.name === 'string' && entries.has(raw.name) ? raw.name : 'zana_action',
  };
  tools.splice(0, tools.length, ...tools.filter((t) => !entries.has(t.name)), discover, call);
  return (
    'Use zana_discover to inspect direct actions, then zana_action with the exact name and input. Groups: ' +
    [...new Set(selected.map((t) => owners.get(t.name)))].sort().join(', ') +
    '.'
  );
}
