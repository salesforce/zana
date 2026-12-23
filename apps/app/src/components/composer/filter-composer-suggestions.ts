import { fuzzyScore } from '../../lib/fuzzy.js';
import {
  COMPOSER_SUGGESTION_LIMIT,
  suggestionKey,
  type PathEntryKind,
  type TypeaheadSuggestion
} from './types.js';

// A later batch must not change what Enter applies after keyboard navigation.
// Retain a selected row only while it is still in the current ranked results.
export function visibleSuggestions(
  ranked: readonly TypeaheadSuggestion[], limit: number, selectedKey?: string
): TypeaheadSuggestion[] {
  const rows = ranked.slice(0, limit);
  if (selectedKey && limit > 0 && ranked.length > limit) {
    const selected = ranked.findIndex(item => suggestionKey(item) === selectedKey);
    if (selected >= limit) rows[limit - 1] = ranked[selected]!;
  }
  return rows;
}

export function rankSuggestions(
  items: readonly TypeaheadSuggestion[],
  query: string,
  limit = COMPOSER_SUGGESTION_LIMIT,
  selectedKey?: string
): TypeaheadSuggestion[] {
  const q = query.trim();
  if (!q) return visibleSuggestions(items, limit, selectedKey);
  const ranked = items
    .map((item) => {
      const primary = item.kind === 'path'
        ? item.path
        : item.kind === 'thread'
          ? item.title
          : item.kind === 'project'
            ? item.name
            : item.kind === 'plugin'
              ? item.label
              : item.name;
      const extra = item.kind === 'command'
        ? item.description
        : item.kind === 'thread'
          ? (item.projectName ?? '')
          : item.kind === 'plugin'
            ? item.pluginId
            : '';
      const primaryScore = fuzzyScore(primary, q);
      const extraScore = extra ? fuzzyScore(extra, q) : null;
      const score = Math.max(primaryScore?.score ?? -1, extraScore?.score ?? -1);
      return score >= 0 ? { item, score } : null;
    })
    .filter((row): row is { item: TypeaheadSuggestion; score: number } => row !== null)
    .sort((left, right) => right.score - left.score)
    .map((row) => row.item);
  return visibleSuggestions(ranked, limit, selectedKey);
}

export function mentionOrder(items: readonly TypeaheadSuggestion[]): TypeaheadSuggestion[] {
  const rank = (item: TypeaheadSuggestion) => {
    if (item.kind === 'thread') return 0;
    if (item.kind === 'project') return 1;
    if (item.kind === 'plugin') return 2;
    return 3;
  };
  return [...items].sort((left, right) => rank(left) - rank(right));
}

export function buildMentionSuggestions(input: {
  paths: ReadonlyArray<{ path: string; name: string; entryKind: PathEntryKind }>;
  threads: ReadonlyArray<{
    id: string;
    projectId: string;
    title: string | null;
    projectName?: string | null;
  }>;
  projects: ReadonlyArray<{ id: string; name: string }>;
  pluginItems?: ReadonlyArray<{
    pluginId: string;
    providerId: string;
    id: string;
    label: string;
    insertText?: string;
  }>;
  query: string;
  selectedKey?: string;
}): TypeaheadSuggestion[] {
  const threads = rankSuggestions(
    input.threads.map((thread) => ({
      kind: 'thread' as const,
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title?.trim() || 'Untitled agent',
      projectName: thread.projectName?.trim() || null
    })),
    input.query,
    4,
    input.selectedKey
  );
  const projects = rankSuggestions(
    input.projects.map((project) => ({
      kind: 'project' as const,
      projectId: project.id,
      name: project.name
    })),
    input.query,
    3
  );
  const paths = rankSuggestions(
    input.paths.map((row) => ({
      kind: 'path' as const,
      path: row.path,
      name: row.name,
      entryKind: row.entryKind
    })),
    input.query,
    COMPOSER_SUGGESTION_LIMIT
  );
  const plugins = rankSuggestions(
    (input.pluginItems ?? []).map((row) => ({
      kind: 'plugin' as const,
      pluginId: row.pluginId,
      providerId: row.providerId,
      id: row.id,
      label: row.label,
      insertText: row.insertText
    })),
    input.query,
    4
  );
  return visibleSuggestions(mentionOrder([...threads, ...projects, ...plugins, ...paths]),
    COMPOSER_SUGGESTION_LIMIT, input.selectedKey);
}

export function commandName(name: string): string {
  return name.startsWith('/') ? name : `/${name}`;
}

export type ComposerCommandRow = {
  name: string;
  description: string;
  source?: 'command' | 'skill';
};

export function commandsFromComposerActions(
  actions: readonly string[],
  displayName?: string
): ComposerCommandRow[] {
  return actions.map((action) => {
    const name = commandName(action);
    const label = action.replace(/^\//, '');
    return {
      name,
      description: displayName ? `${displayName} ${label}` : label,
      source: 'command' as const
    };
  });
}

export function commandsFromPluginSkills(
  plugins: ReadonlyArray<{
    name: string;
    enabled?: boolean;
    skillNames?: readonly string[];
  }>
): ComposerCommandRow[] {
  return plugins.flatMap((plugin) => {
    if (plugin.enabled === false) return [];
    return (plugin.skillNames ?? []).map((skillName) => ({
      name: commandName(skillName),
      description: plugin.name,
      source: 'skill' as const
    }));
  });
}

export function mergeCommandCatalogs(
  groups: ReadonlyArray<ReadonlyArray<ComposerCommandRow>>
): ComposerCommandRow[] {
  const merged = new Map<string, ComposerCommandRow>();
  for (const group of groups) {
    for (const row of group) {
      const name = commandName(row.name);
      if (!merged.has(name)) {
        merged.set(name, {
          name,
          description: row.description,
          ...(row.source ? { source: row.source } : {})
        });
      }
    }
  }
  return [...merged.values()];
}

const THREAD_WORK_MODE_COMMANDS = new Set(['/plan', '/goal']);

/** Thread Agent/Plan/Goal prefixes — never offer these on the CLI Agent catalog. */
export function isThreadWorkModeCommand(name: string): boolean {
  return THREAD_WORK_MODE_COMMANDS.has(commandName(name).toLowerCase());
}

export function filterCliComposerCommands(
  commands: ReadonlyArray<ComposerCommandRow>
): ComposerCommandRow[] {
  return commands.filter((row) => !isThreadWorkModeCommand(row.name));
}

export function buildCommandSuggestions(
  commands: ReadonlyArray<ComposerCommandRow>,
  query: string
): TypeaheadSuggestion[] {
  const items: TypeaheadSuggestion[] = commands.map((command) => ({
    kind: 'command' as const,
    name: commandName(command.name),
    description: command.description,
    ...(command.source ? { source: command.source } : {})
  }));
  // Rank within the catalog, then Commands before Skills so keyboard order
  // matches the sectioned menu.
  return rankSuggestions(items, query.replace(/^\//, ''), items.length)
    .slice()
    .sort((left, right) => {
      if (left.kind !== 'command' || right.kind !== 'command') return 0;
      const leftSkill = left.source === 'skill' ? 1 : 0;
      const rightSkill = right.source === 'skill' ? 1 : 0;
      return leftSkill - rightSkill;
    });
}
