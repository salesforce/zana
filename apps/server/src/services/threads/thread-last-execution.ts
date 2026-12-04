import { getThreadExecutionState, getThreadPermissionPolicy, listConversationThreadEventsWindow } from '@zana-ai/zcc-db';
import { isPlanExecutionMode, permissionModeSchema, reasoningLevelSchema, serviceTierSchema, type PermissionMode, type ReasoningLevel } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';

const LAST_EXECUTION_SCAN_CAP = 80;

export interface ThreadLastExecution {
  model: string | null;
  reasoningLevel: ReasoningLevel | null;
  acpMode: string | null;
  permissionMode: PermissionMode | null;
  serviceTier?: string;
}

export function preparedThreadEvent(ctx: Pick<ProductHttpContext, 'db'>, threadId: string) {
  return listConversationThreadEventsWindow(ctx.db, threadId, { limit: 1, type: 'thread/prepared' })[0];
}

export function readLastThreadExecution(
  ctx: Pick<ProductHttpContext, 'db'>,
  threadId: string,
  options: { eventsOnly?: boolean } = {}
): ThreadLastExecution {
  // Bound the turn requests, not the streaming events: a long first answer must
  // not push the user's settings out of the window.
  const rows = listConversationThreadEventsWindow(ctx.db, threadId, {
    limit: LAST_EXECUTION_SCAN_CAP,
    type: 'client/turn/requested'
  });
  if (!rows.length) {
    const prepared = preparedThreadEvent(ctx, threadId);
    if (prepared) rows.push(prepared);
  }
  // model/reasoning come from the NEWEST turn. acpMode comes from the newest turn
  // that actually RECORDED a role: a follow-up carrying no role (e.g. an agent
  // tell or plan resume) doesn't change the running mode, so it must not blank
  // the picker — the last explicitly-chosen role stays current.
  let newest: { model: string | null; reasoningLevel: ReasoningLevel | null } | null = null;
  let acpMode: string | null = null;
  let permissionMode: PermissionMode | null = null;
  let serviceTier: string | undefined;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const payload = rows[index]?.payload;
    if (!payload || typeof payload !== 'object' || !('type' in payload)) continue;
    if (payload.type !== 'client/turn/requested' && payload.type !== 'thread/prepared') continue;
    const execution = (payload as { execution?: unknown }).execution;
    if (!execution || typeof execution !== 'object') continue;
    if (!newest) {
      const model = (execution as { model?: unknown }).model;
      const reasoning = reasoningLevelSchema.safeParse((execution as { reasoningLevel?: unknown }).reasoningLevel);
      newest = {
        model: typeof model === 'string' && model.trim() ? model : null,
        reasoningLevel: reasoning.success ? reasoning.data : null
      };
    }
    if (acpMode === null) {
      const mode = (execution as { acpMode?: unknown }).acpMode;
      if (typeof mode === 'string' && mode.trim()) acpMode = mode;
    }
    if (permissionMode === null) {
      const parsed = permissionModeSchema.safeParse((execution as { permissionMode?: unknown }).permissionMode);
      if (parsed.success) permissionMode = parsed.data;
    }
    if (serviceTier === undefined) {
      const tier = (execution as { serviceTier?: unknown }).serviceTier;
      const parsed = serviceTierSchema.safeParse(tier);
      if (parsed.success) serviceTier = parsed.data;
    }
    if (newest && acpMode !== null && permissionMode !== null && serviceTier !== undefined) break;
  }
  // A confirmed Plan exit overrides the older native Plan selection. Otherwise
  // an omitted mode on the next send/resume would silently re-enter Plan.
  if (isPlanExecutionMode(acpMode)) {
    const requestedMode = getThreadExecutionState(ctx.db, threadId)?.requestedMode;
    if (requestedMode && !isPlanExecutionMode(requestedMode)) acpMode = null;
  }
  // The acknowledged applied policy outranks what an older turn recorded (zana#772); no row or
  // no acknowledged mode keeps the event-derived value. `eventsOnly` seeds a first policy row.
  if (!options.eventsOnly) {
    const applied = getThreadPermissionPolicy(ctx.db, threadId)?.appliedMode;
    if (applied) permissionMode = applied;
  }
  return { model: newest?.model ?? null, reasoningLevel: newest?.reasoningLevel ?? null, acpMode, permissionMode,
    ...(serviceTier ? { serviceTier } : {}) };
}
