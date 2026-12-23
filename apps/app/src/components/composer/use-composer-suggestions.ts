import { useEffect, useMemo, useState } from 'react';
import { product } from '../../lib/product-client.js';
import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { useThreads } from '../../thread-store.js';
import { mentionProviderMatchesTrigger } from './composer-mention-triggers.js';
import { buildCommandSuggestions, buildMentionSuggestions, rankSuggestions, visibleSuggestions } from './filter-composer-suggestions.js';
import { typeaheadMenuOpen } from './typeahead-keyboard.js';
import { COMPOSER_SUGGESTION_LIMIT, type ActiveTrigger, type PathEntryKind, type TypeaheadSuggestion } from './types.js';

interface PathRow {
  path: string;
  name: string;
  entryKind: PathEntryKind;
}

export interface MentionProviderRow {
  pluginId: string;
  id: string;
  label?: string;
  trigger?: string;
  triggers?: string[];
}

const SEARCH_DELAY_MS = 100;
type ThreadMatch = { id: string; projectId: string; title: string | null };

function threadMatches(rows: unknown[]): ThreadMatch[] {
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object') return [];
    const record = row as Partial<ThreadMatch>;
    if (typeof record.id !== 'string' || typeof record.projectId !== 'string') return [];
    return [{
      id: record.id,
      projectId: record.projectId,
      title: typeof record.title === 'string' ? record.title : null
    }];
  });
}

export function useComposerSuggestions(args: {
  trigger: ActiveTrigger | null;
  projectId: string;
  hostId?: string;
  threadId?: string;
  projects: ReadonlyArray<{ id: string; name: string }>;
  commands: ReadonlyArray<{ name: string; description: string }>;
  commandsLoaded: boolean;
  mentionProviders: readonly MentionProviderRow[];
  selectedKey?: string;
}): { suggestions: TypeaheadSuggestion[]; menuOpen: boolean } {
  const threads = useThreads((state) => state.threads);
  const loadThreads = useThreads((state) => state.load);
  const { projectId, hostId, threadId, mentionProviders: providers } = args;
  const char = args.trigger?.kind === 'mention' ? args.trigger.char : undefined;
  const query = char ? args.trigger?.query : undefined;
  const pathScope = useMemo(() => ({ projectId, hostId, char }), [projectId, hostId, char]);
  const search = useMemo(() => ({ pathScope, threadId, providers, query }), [pathScope, threadId, providers, query]);
  const [files, setFiles] = useState<{ scope: typeof pathScope; rows: PathRow[] }>();
  const [results, setResults] = useState<{
    scope: typeof search;
    threads: ThreadMatch[];
    plugins: TypeaheadSuggestion[][];
  }>();

  useEffect(() => {
    if (char !== '@' || !projectId) return;
    let active = true;
    void loadThreads();
    void product.projects.paths(projectId, { limit: 200, hostId }).then(body => {
      if (!active) return;
      const rows = body.paths.map(row => ({ path: row.path, name: row.name, entryKind: row.kind }));
      setFiles({ scope: pathScope, rows });
    }).catch(() => {});
    return () => { active = false; };
  }, [pathScope, projectId, hostId, char, loadThreads]);

  useEffect(() => {
    if (!char || query === undefined) return;
    const matching = providers.filter(provider => mentionProviderMatchesTrigger(provider, char));
    if (!matching.length && char !== '@') return;
    const controller = new AbortController();
    const { signal } = controller;
    const plugins: TypeaheadSuggestion[][] = [];
    let threads: ThreadMatch[] = [];
    const publish = () => {
      if (!signal.aborted) setResults({ scope: search, threads, plugins: plugins.slice() });
    };

    // Local rows are usable on the first keystroke. Only search remotely once
    // typing settles. Keep provider order stable even on out-of-order replies.
    const timer = setTimeout(() => {
      if (char === '@') {
        void product.threads.search(query, projectId || undefined, { signal })
          .then(body => {
            if (signal.aborted || !Array.isArray(body.threads)) return;
            threads = threadMatches(body.threads);
            publish();
          }).catch(() => {});
      }
      matching.forEach((provider, index) => {
        void apiJson<{ items?: Array<{ id: string; label: string; insertText?: string }> }>(
          `/plugins/${encodeURIComponent(provider.pluginId)}/http/mentions/${encodeURIComponent(provider.id)}/search`,
          {
            method: 'POST',
            signal,
            body: JSON.stringify({
              query,
              trigger: char,
              ...(projectId ? { projectId } : {}),
              ...(threadId ? { threadId } : {})
            })
          }
        ).then(result => {
          if (signal.aborted || !result.items?.length) return;
          plugins[index] = result.items.map(item => ({
            kind: 'plugin',
            pluginId: provider.pluginId,
            providerId: provider.id,
            id: item.id,
            label: item.label,
            insertText: item.insertText
          }));
          publish();
        }).catch(() => {});
      });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, providers, projectId, threadId, char, query]);

  const suggestions = useMemo(() => {
    if (!args.trigger) return [];
    if (args.trigger.kind === 'command') {
      return buildCommandSuggestions(args.commands, args.trigger.query);
    }
    const rows = results?.scope === search ? results : undefined;
    const plugin = rankSuggestions(rows?.plugins.flat() ?? [], args.trigger.query, 4, args.selectedKey);
    if (args.trigger.char !== '@') return plugin;
    const projectNames = new Map(args.projects.map((project) => [project.id, project.name]));
    const threadIndex = new Map<string, { id: string; projectId: string; title: string | null; projectName?: string | null }>();
    for (const thread of [...threads, ...(rows?.threads ?? [])]) {
      threadIndex.set(thread.id, {
        id: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        projectName: projectNames.get(thread.projectId) ?? null
      });
    }
    const host = buildMentionSuggestions({
      paths: files?.scope === pathScope ? files.rows : [],
      threads: [...threadIndex.values()],
      projects: args.projects,
      query: args.trigger.query,
      selectedKey: args.selectedKey
    });
    return visibleSuggestions([...plugin, ...host], COMPOSER_SUGGESTION_LIMIT, args.selectedKey);
  }, [args.commands, args.projects, args.trigger, args.selectedKey, results, search, pathScope, files, threads]);

  return {
    suggestions,
    menuOpen: typeaheadMenuOpen(args.trigger?.kind ?? null, suggestions.length, args.commandsLoaded)
  };
}
