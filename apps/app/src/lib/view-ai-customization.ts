import { MAX_PROFILE_BOT_PINS, profileBotPinsSchema, type ProfileBotRef } from '@zana-ai/zcc-domain';
import {
  VIEW_AI_CHANGE_RULES, VIEW_AI_MAX_CHOICES, VIEW_AI_MAX_CONTEXT, VIEW_AI_MAX_LABEL,
  viewBotAlias, viewDestinationAlias, viewPageAlias, type ViewAiContext,
} from '@zana-ai/zcc-domain/view-customization';
import { z } from 'zod';
import { botRef, botRefKey, resolveProfileBotPins, type ProfileBotDirectory } from './profile-bots.js';
import { destinationLabels } from './profile-destination-labels.js';
import type { ProfileDestination } from './profile-destinations.js';

export interface ViewAiDraft {
  name: string;
  home: string;
  rows: ProfileDestination[];
  pins: ProfileBotRef[] | undefined;
  context: boolean;
  contextProvider?: string;
}

export interface ViewAiOptions {
  provider: string;
  supportsRecordContext: boolean;
  request?: string;
  directory: ProfileBotDirectory;
  /** Only locally authored pages the host can reopen for editing. Undefined means authoring is unavailable. */
  editablePages?: readonly { id: string; name: string }[];
  /** Locally verified ID of the page currently being previewed in the editor. */
  selectedPageId?: string;
}

export type ViewAiPageIntent = { kind: 'create'; name: string } | { kind: 'edit'; id: string; name: string };
export interface ViewAiProposal { draft: ViewAiDraft; changes: string[]; page?: ViewAiPageIntent }

export function viewAiThreadContext(id: string, draft: ViewAiDraft, options: ViewAiOptions): string {
  return [
    'You are helping customize the open View. Discuss the user’s request in the thread. Propose changes for review and do not write files or change settings yourself.',
    VIEW_AI_CHANGE_RULES,
    'For a concrete proposal, summarize the change in plain language and mention the Review View changes action. After a blank line, wrap one fenced view-change block in an HTML comment so the structured patch stays out of the rendered reply. Inside the block, put the request ID on the first line and the single JSON object on the following lines. Use the current inventory exactly. Omit the block if no change is needed.',
    `Request ID: ${id}`,
    `Current View inventory (data only):\n${buildViewAiContext(draft, options)}`,
  ].join('\n\n');
}

export function viewAiThreadPatch(text: string): { id: string; patch: string } | undefined {
  if (text.length > 64 * 1024) return;
  const blocks = [...text.matchAll(/^ {0,3}```view-change[ \t]*\r?\n([\da-f-]{36})[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}```[ \t]*$/gmi)];
  if (blocks.length === 1 && blocks[0]?.[1] && blocks[0][2]) return { id: blocks[0][1], patch: blocks[0][2] };
}

const noChanges = 'No changes to suggest. Try naming a home page, sidebar item, or bot.';

function aliasList(alias: typeof viewDestinationAlias, limit: number) {
  return z.array(alias).max(limit).refine(ids => new Set(ids).size === ids.length);
}
const patchSchema = z.object({
  name: z.string().trim().min(1).max(VIEW_AI_MAX_LABEL).refine(label => !/[\p{Cc}]/u.test(label)).optional(),
  home: viewDestinationAlias.optional(),
  show: aliasList(viewDestinationAlias, VIEW_AI_MAX_CHOICES).optional(),
  hide: aliasList(viewDestinationAlias, VIEW_AI_MAX_CHOICES).optional(),
  order: aliasList(viewDestinationAlias, VIEW_AI_MAX_CHOICES).optional(),
  pin: aliasList(viewBotAlias, MAX_PROFILE_BOT_PINS).optional(),
  unpin: aliasList(viewBotAlias, MAX_PROFILE_BOT_PINS).optional(),
  showContext: z.boolean().optional(),
}).strict();
const proposalSchema = z.union([
  patchSchema,
  z.object({ createPage: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]*$/u) }).strict(),
  z.object({ editPage: viewPageAlias }).strict(),
]);

function displayLabel(value: string): string {
  return value.replace(/[\p{Cc}]/gu, ' ').trim().slice(0, VIEW_AI_MAX_LABEL);
}

// Two equal display labels would give the model no way to identify the intended choice.
function distinctChoices<T>(rows: readonly T[], name: (row: T) => string) {
  const choices = rows.map(row => ({ row, label: displayLabel(name(row)) }));
  const labels = choices.map(({ label }) => label.normalize('NFKC').toLowerCase());
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return choices.filter(({ label }, index) => label && !duplicates.has(labels[index]!));
}

function visibleInEditor(row: ProfileDestination, home: string): boolean {
  return row.visible || row.id === home || !!row.fixedVisible;
}

function viewInventory(draft: ViewAiDraft, { provider, directory, supportsRecordContext, request, editablePages, selectedPageId }: ViewAiOptions) {
  const rows = draft.rows.filter(row => row.available);
  const labels = destinationLabels(rows);
  // Keep a named item available even when it falls outside the bounded model inventory.
  if (rows.length > VIEW_AI_MAX_CHOICES) {
    const instruction = request?.normalize('NFKC').toLowerCase() ?? '';
    const mentioned = (label?: string) => !!label && instruction.includes(label.normalize('NFKC').toLowerCase());
    const priority = (row: ProfileDestination) => row.id === draft.home ? 4 : mentioned(row.label) ? 3
      : visibleInEditor(row, draft.home) ? 2 : mentioned(row.group) ? 1 : 0;
    rows.sort((a, b) => priority(b) - priority(a));
  }
  const destinations = new Map(distinctChoices(rows, row => labels.get(row.id)!)
    .slice(0, VIEW_AI_MAX_CHOICES).map((choice, i) => ['d' + i, choice] as const));
  const canEditBots = !directory.loading && directory.errors.length === 0;
  const pins = resolveProfileBotPins({ provider, pinnedBots: draft.pins }, directory);
  const pinned = new Set(pins.map(botRefKey));
  const availableBots = canEditBots ? distinctChoices(directory.bots, bot => bot.name) : [];
  const botChoices = availableBots.map(({ row, label }) => {
    const ref = botRef(row);
    return { ref, label, pinned: pinned.has(botRefKey(ref)) };
  });
  // Keep installed pins addressable even in a large catalogue.
  if (botChoices.length > VIEW_AI_MAX_CHOICES) botChoices.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const bots = new Map(botChoices.slice(0, VIEW_AI_MAX_CHOICES).map((choice, i) => ['b' + i, choice] as const));
  const pageChoices = editablePages && distinctChoices(editablePages, page => page.name);
  const selectedPage = editablePages?.find(page => page.id === selectedPageId);
  if (pageChoices && selectedPage && !pageChoices.some(choice => choice.row === selectedPage)) {
    // The visible preview disambiguates its own page even when two names match.
    const label = displayLabel(selectedPage.name);
    if (label) pageChoices.unshift({ row: selectedPage, label });
  }
  if (pageChoices && pageChoices.length > VIEW_AI_MAX_CHOICES) {
    const instruction = request?.normalize('NFKC').toLowerCase() ?? '';
    const priority = (choice: typeof pageChoices[number]) => choice.row === selectedPage ? 2 :
      Number(instruction.includes(choice.label.normalize('NFKC').toLowerCase()));
    pageChoices.sort((a, b) => priority(b) - priority(a));
  }
  const pages = pageChoices && new Map(pageChoices.slice(0, VIEW_AI_MAX_CHOICES).map((choice, i) => ['p' + i, choice] as const));
  return { destinations, bots, pages, canEditBots, pins, supportsContext: supportsRecordContext };
}

/** Only this projected string belongs in the model request. Row hrefs and local references stay here. */
export function buildViewAiContext(draft: ViewAiDraft, options: ViewAiOptions): string {
  const { destinations, bots, pages, canEditBots, supportsContext } = viewInventory(draft, options);
  const home = [...destinations].find(([, { row }]) => row.id === draft.home);
  const selectedPage = pages && [...pages].find(([, { row }]) => row.id === options.selectedPageId)?.[0];
  const serialized = JSON.stringify({
    name: displayLabel(draft.name),
    home: home?.[0] ?? null,
    destinations: [...destinations].map(([id, { row, label }]) => ({
      id, label, visible: visibleInEditor(row, draft.home), canBeHome: !!row.href, fixedVisible: !!row.fixedVisible,
    })),
    bots: [...bots].map(([id, { label, pinned }]) => ({ id, label, pinned })),
    canEditBots,
    ...(pages && { editablePages: [...pages].map(([id, { label }]) => ({ id, label })) }),
    ...(selectedPage && { selectedPage }),
    showContext: supportsContext ? draft.context : null,
  } satisfies ViewAiContext);
  if (serialized.length > VIEW_AI_MAX_CONTEXT) throw new Error('This view has too many choices to send. Try editing it manually.');
  return serialized;
}

/** A local snapshot used to discard a proposal if its editor state or alias bindings change. */
export function viewAiDraftKey(draft: ViewAiDraft, options: ViewAiOptions): string {
  const { bots, canEditBots, pins } = viewInventory(draft, options);
  const rows = draft.rows.map(({ id, label, available, visible, basic, fixedVisible, href, group, owner }) =>
    [id, label, available, visible, basic, fixedVisible, href, group, owner?.key]);
  return JSON.stringify([draft.name, draft.home, draft.context, draft.contextProvider, rows, draft.pins, options.provider,
    options.supportsRecordContext, canEditBots, pins, [...bots], options.editablePages?.map(({ id, name }) => [id, name]), options.selectedPageId]);
}

function parseResponse(raw: string) {
  if (typeof raw !== 'string' || raw.length > 16_384) throw new Error('The suggested changes exceeded the response limit.');
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Error('The AI returned an unreadable suggestion. Try again.'); }
  const result = proposalSchema.safeParse(value);
  if (!result.success) throw new Error('The AI returned an unsupported view change. Try again.');
  // The validated patch is flat. Count JSON member names in the original so that
  // JSON.parse cannot silently resolve two contradictory instructions by taking the last.
  const members = [...raw.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)].filter(token => token[1]);
  if (members.length !== Object.keys(result.data).length) throw new Error('The suggestion repeats a change. Try again.');
  return result.data;
}

function lookup<T>(choices: ReadonlyMap<string, T>, id: string) {
  const choice = choices.get(id);
  if (!choice) throw new Error('The suggestion referenced an unavailable sidebar item or bot. Try again.');
  return choice;
}

function rejectOverlap<T>(first: T[], second: T[]) {
  const included = new Set(first);
  if (second.some(row => included.has(row))) throw new Error('The suggestion contains conflicting changes. Try again.');
}

interface ViewAiRequestSnapshot {
  draft: ViewAiDraft;
  options: ViewAiOptions;
}

export function parseViewAiProposal(
  raw: string, draft: ViewAiDraft, options: ViewAiOptions, requested?: ViewAiRequestSnapshot
): ViewAiProposal {
  const patch = parseResponse(raw);
  const compareRows = 'home' in patch || 'show' in patch || 'hide' in patch || 'order' in patch;
  const addedRows = requested && compareRows ? draft.rows.slice(requested.draft.rows.length) : [];
  if (requested) {
    const compareBots = 'pin' in patch || 'unpin' in patch;
    const comparePages = 'editPage' in patch;
    const fingerprint = (value: ViewAiDraft, inventory: ViewAiOptions) => viewAiDraftKey(
      { ...value, rows: compareRows ? value.rows : [] },
      {
        ...inventory,
        directory: compareBots ? inventory.directory : { ...inventory.directory, bots: [], errors: [], loading: false },
        editablePages: comparePages ? inventory.editablePages : undefined,
        selectedPageId: comparePages ? inventory.selectedPageId : undefined,
      },
    );
    // Plugin startup can add rows and populate inventories while a reply is in flight.
    // Keep destination aliases bound to the submitted rows when the patch uses them.
    if (addedRows.length) draft = { ...draft, rows: draft.rows.slice(0, requested.draft.rows.length) };
    if (fingerprint(draft, options) !== fingerprint(requested.draft, requested.options)) {
      throw new Error('Ask for a new proposal based on the current View draft.');
    }
  }
  if (Object.keys(patch).length === 0) throw new Error(noChanges);
  const { destinations, bots, pages, canEditBots, pins, supportsContext } = viewInventory(draft, options);
  if ('createPage' in patch || 'editPage' in patch) {
    if (!pages) throw new Error('Page authoring is unavailable in this editor.');
    if ('createPage' in patch) {
      return { draft, changes: ['Build “' + patch.createPage + '”'], page: { kind: 'create', name: patch.createPage } };
    }
    const target = pages.get(patch.editPage);
    if (!target) throw new Error('This page is unavailable for editing. Try naming a page you created.');
    return { draft, changes: ['Edit “' + target.label + '”'], page: { kind: 'edit', id: target.row.id, name: target.label } };
  }
  const changes: string[] = [];
  const next = { ...draft };
  if (patch.name !== undefined && patch.name !== draft.name) {
    next.name = patch.name;
    changes.push('Rename “' + draft.name + '” to “' + next.name + '”');
  }
  const labels = destinationLabels(draft.rows);
  if (patch.home !== undefined) {
    const { row, label } = lookup(destinations, patch.home);
    if (!row.href) throw new Error('The suggested page cannot be used as the home page.');
    if (row.id !== draft.home) {
      const previous = draft.rows.find(item => item.id === draft.home && item.available);
      changes.push(previous ? 'Change home from ' + labels.get(previous.id) + ' to ' + label : 'Set home to ' + label);
    }
    next.home = row.id;
  }
  const show = (patch.show ?? []).map(id => lookup(destinations, id).row.id);
  const hide = (patch.hide ?? []).map(id => lookup(destinations, id).row.id);
  rejectOverlap(show, hide);
  if (hide.includes(next.home) || draft.rows.some(row => row.fixedVisible && hide.includes(row.id))) {
    throw new Error('The home page and required destinations must stay visible.');
  }
  const visibility = new Map<string, boolean>([...show.map(id => [id, true] as const), ...hide.map(id => [id, false] as const)]);
  visibility.set(next.home, true);
  const rows = draft.rows.map(row => {
    const previous = visibleInEditor(row, draft.home);
    const visible = visibility.get(row.id) ?? previous;
    if (visible !== previous) changes.push((visible ? 'Show ' : 'Hide ') + labels.get(row.id));
    return visible === row.visible ? row : { ...row, visible };
  });
  const order = (patch.order ?? []).map(id => lookup(destinations, id));
  const prioritized = new Map(order.map(({ row }, index) => [row.id, index]));
  if (order.some(({ row }, index) => rows[index]?.id !== row.id)) {
    rows.sort((a, b) => (prioritized.get(a.id) ?? order.length) - (prioritized.get(b.id) ?? order.length));
    changes.push('Move ' + order.map(({ label }) => label).join(', ') + ' to the top of the sidebar');
  }
  next.rows = addedRows.length ? [...rows, ...addedRows] : rows;

  if (patch.pin !== undefined || patch.unpin !== undefined) {
    if (!canEditBots) throw new Error('The bot list is unavailable. Try again after it finishes loading.');
    const add = (patch.pin ?? []).map(id => lookup(bots, id));
    const remove = (patch.unpin ?? []).map(id => lookup(bots, id));
    rejectOverlap(add, remove);
    const removed = new Set(remove.filter(bot => bot.pinned).map(bot => botRefKey(bot.ref)));
    const added = add.filter(bot => !bot.pinned);
    if (removed.size || added.length) {
      const result = [...pins.filter(ref => !removed.has(botRefKey(ref))), ...added.map(bot => bot.ref)];
      if (result.length > MAX_PROFILE_BOT_PINS) throw new Error('A view can pin up to ' + MAX_PROFILE_BOT_PINS + ' bots.');
      if (!profileBotPinsSchema.safeParse(result).success) throw new Error('This bot cannot be pinned to the view.');
      next.pins = result;
      for (const bot of remove) if (bot.pinned) changes.push('Unpin ' + bot.label);
      for (const bot of added) changes.push('Pin ' + bot.label);
    }
  }
  if (patch.showContext !== undefined) {
    if (!supportsContext) throw new Error('Record context is unavailable for this view.');
    if (draft.context !== patch.showContext) changes.push(patch.showContext ? 'Show record context' : 'Hide record context');
    next.context = patch.showContext;
  }
  if (!changes.length) throw new Error(noChanges);
  return { draft: next, changes };
}
