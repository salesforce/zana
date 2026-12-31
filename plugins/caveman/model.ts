import type { PluginAgentConfigureContext, PluginSdkThreadEventRow } from '@zana-ai/zcc-plugin-sdk/server';

export const modes = ['off', 'concise', 'compact'] as const;
export type Mode = (typeof modes)[number];
export type ActiveMode = Exclude<Mode, 'off'>;
export const isMode = (value: unknown): value is Mode => modes.some((mode) => mode === value);
// Old pilot preferences must never grant new data handling on upgrade.
export function normalizeMode(value: unknown): Mode | undefined {
  if (value === 'light' || value === 'balanced') return 'concise';
  return isMode(value) ? value : undefined;
}
export const rulesVersion = 2;
export const rules = {
  concise: 'Answer concisely.',
  compact:
    'Answer concisely. For noisy non-sensitive commands use `set -o pipefail; cmd 2>&1 | zcc caveman compact tests --zcc-stdin` (or logs, search, diff). Recover omissions with `zcc caveman show ID` without rerunning the command.',
};

export function eligible({
  surface,
  thread,
  projectId,
  threadId,
  provider,
  origin,
}: PluginAgentConfigureContext) {
  return (
    !surface &&
    !!projectId &&
    !!threadId &&
    thread?.id === threadId &&
    thread.projectId === projectId &&
    thread.providerId === 'codex' &&
    provider?.id === 'codex' &&
    thread.status === 'starting' &&
    thread.visibility === 'visible' &&
    thread.originKind === null &&
    thread.originPluginId === null &&
    thread.parentThreadId === null &&
    !thread.archivedAt &&
    !origin?.pluginId &&
    !origin?.kind
  );
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export const counter = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export const usageType = 'thread/tokenUsage/updated';

export type Usage = { fresh: number; cached: number; output: number; reasoning: number | null };
export function usage(provider: string, row: PluginSdkThreadEventRow): Usage | null {
  if (row.type !== usageType || !counter(row.seq)) return null;
  const payload = record(row.payload);
  const event = record(payload.event ?? payload);
  const snapshot = record(event.tokenUsage);
  const total = record(snapshot.total);
  const {
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    reasoningOutputTokens: reasoning,
  } = total;
  if (!counter(input) || !counter(cached) || !counter(output)) return null;
  if (provider === 'claude-code') {
    // The Claude bridge combines cache writes and reads and synthesizes a reasoning zero.
    // An empty SDK usage object becomes a synthetic zero last step. The
    // preceding cumulative total alone cannot establish usage for that turn.
    const last = record(snapshot.last);
    if (last.totalTokens === 0 || input + cached + output === 0) return null;
    return { fresh: input, cached, output, reasoning: null };
  }
  if (provider !== 'codex' || cached > input || !counter(reasoning) || reasoning > output) return null;
  return { fresh: input - cached, cached, output, reasoning };
}

export type CompressionStats = {
  calls: number;
  compacted: number;
  inputBytes: number;
  outputBytes: number;
  recoveredBytes: number;
};
export type Summary = ToolCounts & {
  compression: CompressionStats;
  mode: Mode;
  measured: number;
  incomplete: number;
  fresh: number | null;
  cached: number | null;
  output: number | null;
  reasoning: number | null;
  groups: ToolGroup[];
};
export type Project = { id: string; name: string };

export function purgeBinding(project: Project) {
  return {
    action: 'usage.clear',
    target: project.id,
    targetLabel: project.name,
    subject: 'All Caveman usage records for this Project',
  };
}

export type ToolCategory = 'commands' | 'changes' | 'other' | 'legacy';
export interface ToolCounts {
  tools: number;
  sized: number;
  bytes: number | null;
  failed: number;
  cancelled: number;
  durationMs: number;
}
export type ToolGroup = ToolCounts & { category: ToolCategory };
export const toolLabels: Record<ToolCategory, string> = {
  commands: 'Commands',
  changes: 'File changes',
  other: 'Other tools',
  legacy: 'Earlier observations',
};

export function categoryFor(name: string): ToolCategory {
  switch (name) {
    case 'codex.command':
      return 'commands';
    case 'codex.file_change':
      return 'changes';
    default:
      return 'other';
  }
}

export function emptyCounts(): ToolCounts {
  return { tools: 0, sized: 0, bytes: null, failed: 0, cancelled: 0, durationMs: 0 };
}
