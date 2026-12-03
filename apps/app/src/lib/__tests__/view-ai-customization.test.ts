import { expect, it } from 'vitest';
import { viewAiContextSchema } from '@zana-ai/zcc-domain/view-customization';
import { buildViewAiContext, parseViewAiProposal, reviewViewEditorProposal, viewAiDraftKey, type ViewAiDraft, type ViewAiOptions } from '../view-ai-customization.js';
import type { ProfileBot } from '../profile-bots.js';
import type { ProfileDestination } from '../profile-destinations.js';

const provider = 'secret-extension/private-mode';
const row = (id: string, label: string, visible = true): ProfileDestination =>
  ({ id, label, visible, available: true, icon: 'private-icon', href: '/private-project/secret-connection' });
const bot = (id: string, name: string): ProfileBot =>
  ({ id, name, contributorId: 'secret-contributor', projectId: 'secret-project', templateKey: 'secret-template' });
const ref = (botId: string) => ({ contributorId: 'secret-contributor', botId });
const initial: ViewAiDraft = {
  name: 'Sales',
  home: 'private-today',
  rows: [
    row('private-today', 'Today'),
    row('private-pipeline', 'Pipeline', false),
    row('private-scheduler', 'Scheduler'),
    { ...row('private-missing', 'Unavailable secret label'), available: false },
    { ...row('collection:projects', 'Projects'), href: undefined, fixedVisible: true },
  ],
  pins: undefined,
  context: true,
};
const options: ViewAiOptions = { provider, supportsRecordContext: true, directory: {
  loading: false, errors: [], providers: [], refresh() {},
  bots: [{ ...bot('secret-bot-1', 'Research'), suggestedProfiles: [provider] }, bot('secret-bot-2', 'Meeting prep')],
} };
const patch = (value: unknown, draft = initial, opts = options) => parseViewAiProposal(JSON.stringify(value), draft, opts);
const review = (value: unknown, draft = initial, opts = options) =>
  reviewViewEditorProposal(JSON.stringify(value), { draft: initial, options }, { draft, options: opts });

it('keeps Basic shortcut selections when an AI suggestion changes Advanced visibility', () => {
  const draft = { ...initial, rows: initial.rows.map(item => ({ ...item, basic: item.id === 'private-scheduler' })) };
  const proposal = patch({ hide: ['d2'], show: ['d1'] }, draft);
  expect(proposal.draft.rows.find(item => item.id === 'private-scheduler')).toMatchObject({ visible: false, basic: true });
  expect(proposal.draft.rows.find(item => item.id === 'private-pipeline')).toMatchObject({ visible: true, basic: false });
});

it('reviews against the live draft without losing asynchronously added destinations', () => {
  const newRow = row('new-tool', 'New tool', false);
  const draft = { ...initial, rows: [...initial.rows, newRow] };
  const refreshed = { ...options, directory: { ...options.directory, loading: true } };
  expect(review({ name: 'Renewal desk' }, draft, refreshed).draft).toEqual({ ...draft, name: 'Renewal desk' });
  const relocated = review({ home: 'd1' }, draft, refreshed).draft;
  expect(relocated.home).toBe('private-pipeline');
  expect(relocated.rows.at(-1)).toEqual(newRow);
});

it('rejects changed alias bindings and conflicting edits to the same part of the draft', () => {
  const changedRows = { ...initial, rows: initial.rows.map((item, index) => index === 1 ? { ...item, available: false } : item) };
  expect(() => review({ home: 'd1' }, changedRows)).toThrow('draft changed');
  const changedMetadata = { ...options, directory: { ...options.directory,
    bots: [options.directory.bots[0]!, bot('new-instance', 'Meeting prep')] } };
  expect(() => review({ pin: ['b1'] }, initial, changedMetadata)).toThrow('draft changed');
  expect(() => review({ pin: ['b1'] }, { ...initial, pins: [] })).toThrow('draft changed');
  expect(() => review({ showContext: false }, { ...initial, contextProvider: 'other-provider' })).toThrow('draft changed');
  expect(() => review({ createPage: 'New page' })).toThrow('Build or edit a plugin page');
  expect(review({ pin: ['b1'] }).draft.pins).toContainEqual(ref('secret-bot-2'));
});

it('projects only editable display data and aliases into the entire outbound context', () => {
  const draft = { ...initial, source: { catalog: 'secret-catalog' }, connectionId: 'secret-connection', extraRecord: 'secret-account' };
  const safe = buildViewAiContext(draft, options);
  expect(viewAiContextSchema.safeParse(JSON.parse(safe)).success).toBe(true);
  expect(safe).not.toMatch(/secret|private|collection:projects|unavailable/i);
  expect(JSON.parse(safe)).toEqual({
    name: 'Sales', home: 'd0',
    destinations: [
      { id: 'd0', label: 'Today', visible: true, canBeHome: true, fixedVisible: false },
      { id: 'd1', label: 'Pipeline', visible: false, canBeHome: true, fixedVisible: false },
      { id: 'd2', label: 'Scheduler', visible: true, canBeHome: true, fixedVisible: false },
      { id: 'd3', label: 'Projects', visible: true, canBeHome: false, fixedVisible: true },
    ],
    bots: [{ id: 'b0', label: 'Research', pinned: true }, { id: 'b1', label: 'Meeting prep', pinned: false }],
    canEditBots: true, showContext: true,
  });
  const missingHome = { ...initial, home: 'private-missing' };
  expect(JSON.parse(buildViewAiContext(missingHome, options)).home).toBeNull();
  expect(patch({ home: 'd1' }, missingHome).changes).toContain('Set home to Pipeline');
});

it('routes original build and edit requests to review without changing the view or sending local identities', () => {
  const opts = { ...options, editablePages: [{ id: 'private-extension-id', name: 'Renewal Desk' }] };
  const context = buildViewAiContext(initial, opts);
  expect(JSON.parse(context).editablePages).toEqual([{ id: 'p0', label: 'Renewal Desk' }]);
  expect(context).not.toContain('private-extension-id');
  expect(viewAiContextSchema.safeParse(JSON.parse(context)).success).toBe(true);
  expect(patch({ createPage: '  Sales review  ' }, initial, { ...opts, editablePages: [] })).toEqual({
    draft: initial, changes: ['Build “Sales review”'], page: { kind: 'create', name: 'Sales review' },
  });
  expect(patch({ editPage: 'p0' }, initial, opts)).toEqual({
    draft: initial, changes: ['Edit “Renewal Desk”'], page: { kind: 'edit', id: 'private-extension-id', name: 'Renewal Desk' },
  });
  expect(patch({ home: 'd1' }, initial, opts).page).toBeUndefined();
  const replacement = { ...opts, editablePages: [{ id: 'new-binding', name: 'Renewal Desk' }] };
  expect(buildViewAiContext(initial, replacement)).toBe(context);
  expect(viewAiDraftKey(initial, replacement)).not.toBe(viewAiDraftKey(initial, opts));
  expect(viewAiDraftKey(initial, { ...opts, editablePages: [] })).not.toBe(viewAiDraftKey(initial, options));
});

it('rejects combined actions, model-supplied instructions, unavailable page ids and ambiguous page names', () => {
  const opts = { ...options, editablePages: [{ id: 'one', name: 'Sales' }, { id: 'two', name: 'sales ' }] };
  expect(JSON.parse(buildViewAiContext(initial, opts)).editablePages).toEqual([]);
  for (const result of [{ editPage: 'p0' }, { editPage: 'd0' }, { editPage: 'one' }, { createPage: 'X', home: 'd1' },
    { createPage: 'X', editPage: 'p0' }, { createPage: 'X', prompt: 'do something else' }, { createPage: 'X', path: '/tmp' },
    { createPage: ' ' }, { createPage: 'x'.repeat(61) }, { createPage: 'one\ntwo' }]) {
    expect(() => patch(result, initial, opts)).toThrow();
  }
  expect(() => parseViewAiProposal('{"createPage":"A","createPage":"B"}', initial, opts)).toThrow('repeats');
  expect(() => patch({ createPage: 'Desk' })).toThrow('authoring is unavailable');
  expect(() => patch({ editPage: 'p0' })).toThrow('authoring is unavailable');
});

it('can identify a named authored page beyond the inventory cap', () => {
  const editablePages = Array.from({ length: 139 }, (_, i) => ({ id: 'private-' + i, name: 'Page ' + i }));
  const opts = { ...options, request: 'Change the columns on Page 138', editablePages };
  const context = viewAiContextSchema.parse(JSON.parse(buildViewAiContext(initial, opts)));
  expect(context.editablePages).toHaveLength(128);
  const alias = context.editablePages?.find(page => page.label === 'Page 138')?.id;
  expect(patch({ editPage: alias }, initial, opts).page).toEqual({ kind: 'edit', id: 'private-138', name: 'Page 138' });
  const focused = { ...opts, selectedPageId: 'private-137', request: 'Group it by account.' };
  const preview = viewAiContextSchema.parse(JSON.parse(buildViewAiContext(initial, focused)));
  expect(preview.editablePages?.find(item => item.id === preview.selectedPage)?.label).toBe('Page 137');
  expect(patch({ editPage: preview.selectedPage }, initial, focused).page).toMatchObject({ id: 'private-137' });
  expect(viewAiDraftKey(initial, focused)).not.toBe(viewAiDraftKey(initial, {...focused, selectedPageId: 'private-138'}));
  expect(buildViewAiContext(initial, focused)).not.toContain('private-137');
});

it('can address a preview with a duplicate display name and excludes lost or unnamed preview targets', () => {
  const pages = [{ id: 'first', name: 'Sales' }, { id: 'second', name: 'Sales' }, { id: 'third', name: ' ' }];
  const opts = { ...options, editablePages: pages, selectedPageId: 'second' };
  const inventory = JSON.parse(buildViewAiContext(initial, opts));
  expect(inventory).toMatchObject({ editablePages: [{ id: 'p0', label: 'Sales' }], selectedPage: 'p0' });
  expect(patch({ editPage: inventory.selectedPage }, initial, opts).page).toEqual({ kind: 'edit', id: 'second', name: 'Sales' });
  expect(JSON.parse(buildViewAiContext(initial, { ...opts, selectedPageId: 'removed' })).selectedPage).toBeUndefined();
  expect(JSON.parse(buildViewAiContext(initial, { ...opts, selectedPageId: 'third' })).editablePages).toEqual([]);
  expect(viewAiContextSchema.safeParse({ ...inventory, selectedPage: 'p1' }).success).toBe(false);
});

it('applies a compound proposal to an editor draft while preserving the original and all unmentioned rows', () => {
  const draft = { ...initial, pins: [ref('unavailable-pin'), ref('secret-bot-1')] };
  const before = structuredClone(draft);
  const result = patch({
    name: '  Deal review  ', home: 'd1', hide: ['d0'], order: ['d1', 'd2'],
    pin: ['b1'], unpin: ['b0'], showContext: false,
  }, draft);
  expect(draft).toEqual(before);
  expect(result.draft).toEqual({
    ...draft, name: 'Deal review', home: 'private-pipeline', context: false,
    rows: [{ ...draft.rows[1], visible: true }, draft.rows[2], { ...draft.rows[0], visible: false }, ...draft.rows.slice(3)],
    pins: [ref('unavailable-pin'), ref('secret-bot-2')],
  });
  expect(result.changes).toEqual([
    'Rename “Sales” to “Deal review”', 'Change home from Today to Pipeline', 'Hide Today', 'Show Pipeline',
    'Move Pipeline, Scheduler to the top of the sidebar', 'Unpin Research', 'Pin Meeting prep', 'Hide record context',
  ]);
});

it('lets an optional project tree be hidden, restored and reordered while keeping it out of Home', () => {
  const draft = { ...initial, rows: initial.rows.map(row => ({ ...row, fixedVisible: false })) };
  expect(JSON.parse(buildViewAiContext(draft, options)).destinations[3]).toMatchObject({ canBeHome: false, fixedVisible: false });
  const hidden = patch({ hide: ['d3'] }, draft).draft;
  expect(patch({ name: 'Customer delivery' }, hidden).draft.rows.at(-1)?.visible).toBe(false);
  expect(patch({ show: ['d3'], order: ['d3'] }, hidden).draft.rows[0]).toMatchObject({ id: 'collection:projects', visible: true });
  expect(() => patch({ home: 'd3' }, draft)).toThrow(/home page/);
});

it('preserves suggested pins unless an effective bot edit is made', () => {
  expect(patch({ show: ['d1'], hide: ['d2'], pin: ['b0'], unpin: ['b1'] }).draft.pins).toBeUndefined();
  expect(patch({ pin: ['b1'] }).draft.pins).toEqual([ref('secret-bot-1'), ref('secret-bot-2')]);
  expect(patch({ unpin: ['b0'] }).draft.pins).toEqual([]);
  expect(patch({ showContext: true }, { ...initial, context: false }).changes).toEqual(['Show record context']);
});

it('treats an unsaved manually selected home as visible throughout review', () => {
  const draft = { ...initial, home: initial.rows[1]!.id };
  expect(JSON.parse(buildViewAiContext(draft, options)).destinations[1].visible).toBe(true);
  expect(patch({ name: 'Weekly' }, draft).changes).toEqual(['Rename “Sales” to “Weekly”']);
  expect(patch({ home: 'd0' }, draft).draft.rows[1]!.visible).toBe(true);
  expect(() => patch({ show: ['d1'] }, draft)).toThrow('No changes to suggest');
});

it.each([
  ['invalid shape', { name: false }], ['null', null], ['array', []], ['plugin setup', { plugin: 'install' }],
  ['connection', { name: 'Good', connectionId: 'bad' }], ['blank', { name: '   ' }], ['long name', { name: 'x'.repeat(81) }],
  ['control', { name: 'A\nB' }], ['invalid flag', { showContext: 0 }], ['invalid list', { show: 'd0' }],
  ['bad alias format', { home: 'd01' }], ['unknown', { order: ['d90'] }], ['unknown bot', { pin: ['b34'] }],
  ['raw destination id', { home: initial.rows[0]!.id }], ['raw bot id', { pin: ['secret-bot-2'] }],
  ['mixed alias types', { hide: ['b0'] }], ['duplicate destinations', { order: ['d1', 'd1'] }],
  ['duplicate pins', { pin: ['b1', 'b1'] }], ['overlapping visibility', { show: ['d2'], hide: ['d2'] }],
  ['overlapping pins', { pin: ['b1'], unpin: ['b1'] }], ['hiding current home', { hide: ['d0'] }],
  ['hiding next home', { home: 'd1', hide: ['d1'] }], ['hiding projects', { hide: ['d3'] }],
  ['non-routable home', { home: 'd3' }], ['long order', { order: Array.from({ length: 129 }, (_, i) => 'd' + i) }],
])('rejects %s atomically', (_case, value) => {
  const original = structuredClone(initial);
  expect(() => patch(value)).toThrow();
  expect(initial).toEqual(original);
});

it('rejects malformed or oversized responses and empty or idempotent patches', () => {
  expect(() => parseViewAiProposal('not json', initial, options)).toThrow('unreadable');
  expect(() => parseViewAiProposal(' '.repeat(17_000), initial, options)).toThrow('response limit');
  for (const value of [{}, { name: initial.name }, { order: ['d0'] }, { home: 'd0' }, { pin: ['b0'] }]) {
    expect(() => patch(value)).toThrow('No changes to suggest. Try naming a home page, sidebar item, or bot.');
  }
});

it('keeps incomplete bot inventories out of the prompt without blocking unrelated edits', () => {
  for (const availability of [{ loading: true }, { errors: ['secret-service'], loading: false }]) {
    const opts = { ...options, directory: { ...options.directory, ...availability } };
    const serialized = buildViewAiContext(initial, opts);
    expect(serialized).not.toContain('secret-service');
    expect(JSON.parse(serialized)).toMatchObject({ bots: [], canEditBots: false });
    expect(() => patch({ name: 'Valid', pin: ['b1'] }, initial, opts)).toThrow('bot list is unavailable');
    expect(patch({ name: 'Valid' }, initial, opts).draft.pins).toBeUndefined();
  }
});

it('suppresses ambiguous or unnamed choices, bounds labels, and caps inventories', () => {
  const bots = Array.from({ length: 135 }, (_, i) => bot('id' + i, 'Bot ' + i));
  const opts = { ...options, directory: { ...options.directory, bots: [
    bot('other', 'Prep'), bot('ambiguous', ' prep '), bot('unnamed', ''), ...bots,
  ] } };
  const rows = [row('one', 'Queue'), row('two', 'QUEUE'), row('long', 'x'.repeat(250))];
  const draft = { ...initial, rows, pins: [ref('id134')] };
  const inventory = JSON.parse(buildViewAiContext(draft, opts));
  expect(inventory.destinations).toEqual([{ id: 'd0', label: 'x'.repeat(80), visible: true, canBeHome: true, fixedVisible: false }]);
  expect(inventory.bots).toHaveLength(128);
  expect(inventory.bots[0]).toEqual({ id: 'b0', label: 'Bot 134', pinned: true });
  expect(inventory.bots.some((item: { label: string }) => item.label.toLowerCase().includes('prep'))).toBe(false);
});

it('checks context eligibility and the actual final pin list, including unavailable pins', () => {
  const engineering = { ...options, provider: 'engineering', supportsRecordContext: false };
  expect(JSON.parse(buildViewAiContext(initial, engineering)).showContext).toBeNull();
  expect(() => patch({ showContext: false }, initial, engineering)).toThrow('unavailable');
  const pins = Array.from({ length: 12 }, (_, i) => ref('missing-' + i));
  expect(() => patch({ pin: ['b1'] }, { ...initial, pins })).toThrow('up to 12');
  const opts = { ...options, directory: { ...options.directory, bots: [bot('invalid id', 'Bot')] } };
  expect(() => patch({ pin: ['b0'] }, { ...initial, pins: [] }, opts)).toThrow('cannot be pinned');
});

it('invalidates local proposals when names or aliases change, even if the public context matches', () => {
  const key = viewAiDraftKey(initial, options);
  expect(viewAiDraftKey(structuredClone(initial), { ...options })).toBe(key);
  expect(viewAiDraftKey({ ...initial, name: 'Next' }, options)).not.toBe(key);
  const opts = { ...options, directory: { ...options.directory, bots: options.directory.bots.map(bot => ({ ...bot, id: 'other-' + bot.id })) } };
  expect(buildViewAiContext(initial, opts)).toBe(buildViewAiContext(initial, options));
  expect(viewAiDraftKey(initial, opts)).not.toBe(key);
});

it('rejects contradictory duplicate JSON members without mistaking a colon in a name for a member', () => {
  expect(() => parseViewAiProposal('{"home":"d0","h\\u006fme":"d1"}', initial, options)).toThrow('repeats');
  expect(patch({ name: 'Review "Q1": daily' }).draft.name).toBe('Review "Q1": daily');
});

it('bounds the serialized outbound context even for heavily escaped display names', () => {
  const label = (i: number) => (String(i) + '"'.repeat(80)).slice(0, 80);
  const rows = Array.from({ length: 140 }, (_, i) => row('id' + i, label(i)));
  const bots = Array.from({ length: 140 }, (_, i) => bot('id' + i, label(i)));
  const opts = { ...options, directory: { ...options.directory, bots } };
  expect(() => buildViewAiContext({ ...initial, rows }, opts)).toThrow('too many choices');
});

it('distinguishes equally named pages from different contributors without sharing their IDs or connections', () => {
  const rows = [{ ...row('private-one', 'Recent'), group: 'Sales' }, { ...row('private-two', 'Recent', false), group: 'Support' }];
  const draft = { ...initial, rows, home: 'private-one' };
  const context = buildViewAiContext(draft, options);
  expect(context).not.toMatch(/private|secret/i);
  expect(JSON.parse(context).destinations.map((item: { label: string }) => item.label)).toEqual(['Recent (Sales)', 'Recent (Support)']);
  expect(patch({ show: ['d1'] }, draft).changes).toEqual(['Show Recent (Support)']);
});

it('can suggest a named hidden page past the model inventory limit', () => {
  const rows = [...Array.from({ length: 150 }, (_, i) => row('page-' + i, 'Page ' + i, false)),
    row('private-forecast', 'Renewal forecast', false)];
  const draft = { ...initial, rows, home: rows[0]!.id };
  const opts = { ...options, request: 'Add Renewal forecast to this view' };
  const inventory = viewAiContextSchema.parse(JSON.parse(buildViewAiContext(draft, opts)));
  const choice = inventory.destinations.find(item => item.label === 'Renewal forecast');
  expect(inventory.destinations).toHaveLength(128);
  expect(choice).toBeDefined();
  expect(patch({ show: [choice!.id] }, draft, opts).draft.rows.at(-1)?.visible).toBe(true);
});
