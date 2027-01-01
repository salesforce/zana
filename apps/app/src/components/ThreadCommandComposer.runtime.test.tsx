// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useEffect, type ReactNode } from 'react';
import type { Project } from '@zana-ai/zcc-domain/product';
import { contextReferencePrompt } from '@zana-ai/zcc-domain/context-reference';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { ThreadCommandComposer, type ThreadCommandComposerProps } from './ThreadCommandComposer.js';
import { bootstrapOutcome, composerBootstrapErrorMessage } from './composer-host-status.js';
import { consumeVoiceDraft, voiceDraft } from './thread/voice/voice-drafts.js';
import { composerSession, resetComposerSessions } from './composer/composer-session.js';
import { ComposerDraftProvider } from './composer/ComposerDraft.js';
import { Schema } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { PluginAssistantPageContext } from '../plugins/plugin-assistant-context.js';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import { getBasicUiMode, setBasicUiMode } from '../lib/basic-ui.js';

const h = vi.hoisted(() => {
  const provider = { id: 'codex', displayName: 'Codex', permissionModes: ['full'], composerActions: ['plan'] };
  return {
    compact: false, nativeDiscovery: false, setPermission: vi.fn(),
    foreignLocation: false,
    locationProps: null as any,
    basicProjectProps: null as any,
    extraProjects: [] as Project[],
    project: { id: 'p1', name: 'Project', path: '/tmp/project' } as Project,
    text: 'Draft', setDraft: vi.fn(), focusDraft: vi.fn(),
    references: undefined as undefined | Array<{start: number; end: number; reference: {version: 1; label: string; text: string}}>,
    promptHistory: vi.fn(async (): Promise<{entries: Array<{input: unknown}>}> => ({entries: []})),
    restoreText: vi.fn(),
    images: [] as Array<{ id: string; name: string }>,
    attachments: [] as PromptInput[],
    typeaheadOpen: false,
    editor: { isDestroyed: false, view: {
      state: undefined as unknown as EditorState, composing: false,
      hasFocus: vi.fn(() => true), endOfTextblock: vi.fn(() => true)
    } },
    fieldArgs: null as null | { onSubmit: (options?: { modifierEnter?: boolean }) => void; interceptKeyDown: (event: KeyboardEvent) => boolean; projectId?: string; projectRoot?: string; slashCatalog?: { composerActions?: string[] } },
    reloadCommands: vi.fn(),
    optionsArgs: null as null | { projectId?: string; hostId?: string; scopePending?: boolean },
    voiceArgs: null as null | { onTranscript: (text: string) => void; ownerKey?: string },
    frozenSend: null as null | ((text: string) => Promise<void>),
    voice: { state: 'idle', stream: null, canRetry: false, isSupported: true, available: true, canStart: true,
      stop: vi.fn(), retry: vi.fn(), start: vi.fn(), cancel: vi.fn() },
    options: {
      providerId: 'codex', provider: provider as typeof provider | undefined, providers: [provider], registeredProviderIds: ['codex'],
      providerOptions: [], model: 'model-a', reasoningLevel: 'high', acpMode: undefined as string | undefined,
      selectionError: undefined as string | undefined, catalogSettled: true,
      rosterReady: true, serviceTierOptions: undefined as undefined | Array<{ id: string; label: string }>,
      acpModeOptions: [], modelOptions: [], moreModelOptions: [], reasoningOptions: [], modelIsLoading: false,
      setProviderId: vi.fn(), setModel: vi.fn(), setReasoningLevel: vi.fn(), setAcpMode: vi.fn(),
      refreshAcpModeOptions: vi.fn(), refreshModels: vi.fn(),
      resetForNewThread: vi.fn(), useDefaultProvider: vi.fn(), providerSelectionSource: 'default'
    },
    permissionPolicy: null as null | Record<string, unknown>, permissionError: undefined as string | undefined, rememberSendMode: vi.fn(), nativeDiscovery: false, setPermission: vi.fn(),
    clear: vi.fn(), insertText: vi.fn(), removeAttachment: vi.fn(),
    send: vi.fn(async () => undefined),
    create: vi.fn(async (): Promise<{ ok: boolean; value: { id: string }; message?: string }> => ({ ok: true, value: { id: 'created' } })),
    upsert: vi.fn(), persistImages: vi.fn(async () => ['/tmp/uploaded.png']),
    loadProjects: vi.fn(), navigateOnCreate: false, hostBlocked: false, cliBlocked: false,
    threads: [] as Array<{ id: string; hostId: string; projectId: string; environmentId?: string }>,
    hostAction: { kind: 'ready' } as Record<string, unknown>,
    hosts: [] as Array<{ id: string; name?: string }>,
    drawer: vi.fn(), appendLogs: vi.fn(), setDrawerOpen: vi.fn(),
    bootstrap: vi.fn(async () => []), repair: vi.fn(async () => []),
    updateSsh: vi.fn(async () => undefined)
  };
});

vi.mock('../store.js', () => ({
  useData: (select: (state: unknown) => unknown) => select({ projects: [h.project, ...h.extraProjects], lastProjectId: 'p1',
    loadProjects: h.loadProjects, defaultHarness: 'codex', defaultThreadProviderId: 'codex', composerSendMode: 'queue-if-active',
    setComposerSendMode: h.rememberSendMode, nativeAgentDiscoveryEnabled: h.nativeDiscovery }),
  useUi: Object.assign((select: (state: unknown) => unknown) => select({ selectedProjectId: 'p1' }),
    { getState: () => ({ appendHostInstallLogs: h.appendLogs, setHostInstallDrawerOpen: h.setDrawerOpen }) })
}));
vi.mock('../lib/host-install-run.js', () => ({ runHostInstallWithDrawer: h.drawer }));
vi.mock('../thread-store.js', () => ({ useThreads: (select: (state: unknown) => unknown) => select({ threads: h.threads, upsert: h.upsert }) }));
vi.mock('../lib/product-client.js', () => ({ product: {
  hosts: { bootstrap: h.bootstrap, repair: h.repair, updateSshIdentity: h.updateSsh },
  threads: { send: h.send, create: h.create, promptHistory: h.promptHistory, compact: vi.fn(), stop: vi.fn() }
} }));
vi.mock('../hooks/useHosts.js', () => ({ defaultHostId: (_hosts: unknown, project?: Project) => project?.hostId ?? 'host1', useHosts: () => h.hosts }));
vi.mock('../hooks/useRouteState.js', () => ({ useRouteState: () => ({ isProjectFocused: false }) }));
vi.mock('../hooks/usePublicAppUrl.js', () => ({ usePublicAppUrl: () => null }));
vi.mock('../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => h.compact }));
vi.mock('../lib/use-boolean-preference.js', () => ({ useBooleanPreference: () => [h.navigateOnCreate] }));
vi.mock('../lib/prompt-attachments.js', () => ({ persistComposerImages: h.persistImages }));
vi.mock('./composer-host-status.js', () => ({
  composerHostsForProject: () => [], resolveComposerHostAction: () => h.hostAction,
  shouldBlockComposerSend: () => h.hostBlocked, shouldShowHostPicker: () => false,
  composerRemoteHostBadge: () => null, isForeignExecutionHost: () => h.foreignLocation,
  bootstrapOutcome: vi.fn(), composerBootstrapErrorMessage: vi.fn()
}));
vi.mock('./thread/pickers/useThreadComposerOptions.js', () => ({ useThreadComposerOptions: (args: typeof h.optionsArgs) => { h.optionsArgs = args; return h.options; } }));
vi.mock('./thread/pickers/useThreadPermissionMode.js', () => ({ useThreadPermissionMode: () => ({ permissionMode: 'full', sendPermissionMode: 'full', policy: h.permissionPolicy, setPermissionMode: h.setPermission, selectionError: h.permissionError }) }));
vi.mock('./composer/use-composer-provider-cli.js', () => ({ useComposerProviderCli: () => ({ blocked: h.cliBlocked }) }));
vi.mock('./composer/useMobileComposerExpansion.js', () => ({ useMobileComposerExpansion: () => undefined }));
vi.mock('./composer/use-composer-prompt-field.js', () => ({
  useComposerPromptField: (args: typeof h.fieldArgs) => {
    useEffect(() => { h.reloadCommands(); }, [args?.slashCatalog?.composerActions]);
    h.fieldArgs = args;
    return { editor: h.editor, text: h.text, images: h.images, restoredAttachments: h.attachments,
      serialize: () => ({ text: h.text, mentions: [], references: h.references }), clear: h.clear, insertText: h.insertText,
      captureRevision: () => JSON.stringify([h.text, h.images, h.attachments]),
      clearIfRevision: (revision: string) => {
        if (revision !== JSON.stringify([h.text, h.images, h.attachments])) return false;
        h.clear();
        return true;
      },
      restoreText: h.restoreText, removeRestoredAttachment: h.removeAttachment, setText: h.setDraft, replacePrompt: vi.fn(), focus: h.focusDraft,
      markRestoreFocus: vi.fn(), handleChromeKeyDown: vi.fn(), dropHandlers: {},
      suggestions: [], menuOpen: h.typeaheadOpen, typeaheadOpen: h.typeaheadOpen, canAttach: false };
  }
}));
vi.mock('./thread/voice/useVoiceInput.js', () => ({ useVoiceInput: (args: typeof h.voiceArgs) => { h.voiceArgs = args; return h.voice; } }));
vi.mock('./thread/voice/waveform.js', () => ({ startWaveform: () => () => undefined }));
vi.mock('../plugins/PluginComposerChrome.js', () => ({ PluginComposerChrome: ({ children, allowCreatePlugin }: { children: ReactNode; allowCreatePlugin?: boolean }) =>
  <div data-testid="plugin-chrome" data-create-plugin={String(allowCreatePlugin ?? true)}>{children}</div> }));
vi.mock('../plugins/PluginComposerSlots.js', () => ({ PluginComposerAdvanced: () => null, PluginComposerMeta: () => null }));
vi.mock('./composer/ComposerPromptField.js', () => ({ ComposerPromptField: () =>
  <div className="thread-command-editor-slot"><div tabIndex={0} className="thread-command-editor" /></div> }));
vi.mock('./EnvironmentPicker.js', () => ({ EnvironmentPicker: () => null, defaultWorkspaceChoice: () => ({ kind: 'unmanaged' }) }));
vi.mock('./HostMachinePicker.js', () => ({ HostMachinePicker: () => null }));
vi.mock('./HostSshIdentityDialog.js', () => ({ HostSshIdentityDialog: ({ onSubmit, onClose }: { onSubmit: (i: unknown) => Promise<void>; onClose: () => void }) =>
  <><button onClick={() => void onSubmit({ host: 'x' })}>Bind SSH</button><button onClick={onClose}>Close SSH</button></> }));
vi.mock('./ComposerHostActionChip.js', () => ({ ComposerHostActionChip: ({ onAction, onCopyPairing, pairingCommand, busyLabel }: any) =>
  <><button data-testid="host-action" onClick={onAction}>{busyLabel ?? 'act'}</button>
    {pairingCommand ? <span data-testid="pairing">{pairingCommand}</span> : null}
    {onCopyPairing ? <button onClick={onCopyPairing}>copy</button> : null}</> }));
vi.mock('./ComposerRemoteHostBadge.js', () => ({ ComposerRemoteHostBadge: () => null }));
vi.mock('./ComposerProjectPicker.js', () => ({ ComposerProjectPicker: (props: any) => { h.locationProps = props; return null; } }));
vi.mock('./basic/BasicProjectPicker.js', () => ({ BasicProjectPicker: (props: any) => {
  h.basicProjectProps = props;
  return <button aria-label="Project">{props.pinned?.name ?? props.projects.find((project: Project) => project.id === props.value)?.name}</button>;
} }));
vi.mock('./thread/ThreadContextMeter.js', () => ({ ThreadContextMeter: () => null }));
vi.mock('./ui/PopoverPicklist.js', () => ({
  PopoverPicklist: ({ ariaLabel, value, onChange }: { ariaLabel: string; value: string; onChange: (value: string) => void }) =>
    ariaLabel === 'Speed' ? <button aria-label="Speed" onClick={() => onChange('fast')}>{value}</button> : null
}));
vi.mock('./thread/pickers/ComposerModePicker.js', () => ({ ComposerModePicker: ({ onChange, value }: { onChange: (mode: string) => void; value: string }) =>
  <button data-mode={value} onClick={() => onChange('plan')}>Plan mode</button> }));
vi.mock('./thread/pickers/ModelReasoningPicker.js', () => ({ ModelReasoningPicker: ({ onReloadModels, onUseDefaultProvider }: { onReloadModels: () => void; onUseDefaultProvider?: () => void }) =>
  <><button onClick={onReloadModels}>Reload models</button>{onUseDefaultProvider && <button onClick={onUseDefaultProvider}>Use default harness</button>}</> }));
vi.mock('./thread/pickers/ReasoningEffortPicker.js', () => ({ ReasoningEffortPicker: () => null }));
// Desktop renders mode and send mode inside the settings pill; expose the
// same controls the compact pickers provide so both layouts share assertions.
vi.mock('./composer/ComposerSettingsPill.js', () => ({ ComposerSettingsPill: ({ groups }: { groups: Array<{ id: string; value: string; onChange: (v: string) => void }> }) => {
  const mode = groups.find((g) => g.id === 'mode')!;
  const send = groups.find((g) => g.id === 'send-mode')!;
  const rest = (groups as Array<{ id: string; label: string; value: string; hint?: string; choices: Array<{ value: string; label: string }>; onChange: (v: string) => void; action?: { label: string; onClick: () => void } }>)
    .filter((g) => g.id === 'reasoning' || g.id === 'permission' || (g.id === 'speed' && g.choices.length > 1));
  return <>
    <button data-mode={mode.value} onClick={() => mode.onChange('plan')}>Plan mode</button>
    <button data-send-mode={send.value} data-hint={(send as { hint?: string }).hint} onClick={() => send.onChange('steer')}>Send mode</button>
    {rest.map((g) => <button key={g.id} data-value={g.value} data-locked={String((g as { locked?: boolean }).locked ?? false)} data-status={(g as { status?: { label: string } | null }).status?.label ?? ''} data-choices={g.choices.map((c) => `${c.value}:${c.label}`).join(',')}
      onClick={() => g.onChange(g.choices.at(-1)?.value ?? '')}>{g.label}</button>)}
    {(mode as { action?: { label: string; onClick: () => void } }).action
      ? <button onClick={(mode as { action: { onClick: () => void } }).action.onClick}>{(mode as { action: { label: string } }).action.label}</button> : null}
  </>;
} }));
vi.mock('./thread/pickers/ComposerSendModePicker.js', () => ({ ComposerSendModePicker: ({ onChange, value }: { onChange: (mode: string) => void; value: string }) =>
  <button data-send-mode={value} onClick={() => onChange('steer')}>Send mode</button> }));

beforeEach(() => {
  resetComposerSessions();
  setBasicUiMode('advanced');
  vi.clearAllMocks();
  h.compact = false; h.nativeDiscovery = false;
  h.options.reasoningLevel = 'high'; (h.options as { reasoningOptions: unknown[] }).reasoningOptions = [];
  h.extraProjects = []; h.locationProps = null; h.basicProjectProps = null; h.foreignLocation = false;
  h.references = undefined; h.promptHistory.mockResolvedValue({entries: []});
  h.text = 'Draft'; h.images = []; h.attachments = []; h.editor.isDestroyed = false;
  const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } });
  h.editor.view.state = EditorState.create({ doc: schema.node('doc', null, [schema.node('paragraph', null, schema.text('Draft'))]) });
  h.editor.view.composing = false;
  h.editor.view.hasFocus.mockReturnValue(true);
  h.editor.view.endOfTextblock.mockReturnValue(true);
  h.typeaheadOpen = false;
  h.voice.state = 'idle'; h.voice.canRetry = false; h.frozenSend = null;
  h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['full'], composerActions: ['plan'] };
  h.options.providerId = 'codex';
  h.options.providerSelectionSource = 'default';
  h.options.providers = [h.options.provider];
  h.permissionPolicy = null; h.permissionError = undefined; h.options.selectionError = undefined; h.options.catalogSettled = true;
  h.options.rosterReady = true; h.options.serviceTierOptions = undefined; h.options.registeredProviderIds = ['codex'];
  h.navigateOnCreate = false; h.hostBlocked = false; h.cliBlocked = false;
  h.threads = [{ id: 't1', hostId: 'host1', projectId: 'p1' }];
  h.hostAction = { kind: 'ready' }; h.hosts = []; h.project = { id: 'p1', name: 'Project', path: '/tmp/project' } as Project;
  h.voice.stop.mockImplementation((send?: (text: string) => Promise<void>) => { h.frozenSend = send ?? null; });
  for (const id of ['t1', 't2', null]) {
    const owner = JSON.stringify([id, 'p1', 'host1']);
    consumeVoiceDraft(owner, voiceDraft(owner));
  }
});
afterEach(cleanup);
function composer(props: Partial<ThreadCommandComposerProps> = {}) {
  return <MemoryRouter><ThreadCommandComposer project={h.project} threadId="t1" {...props} /></MemoryRouter>;
}
async function transcribeAndSend(text = 'Spoken words') {
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
  expect(h.frozenSend).not.toBeNull();
  await act(async () => { await h.frozenSend!(text); });
}

describe('thread catalogue scope while switching threads', () => {
  it('holds saved-model validation until the switched-to thread is in the store', () => {
    h.threads = [];
    const view = render(composer({ threadId: 't2' }));
    expect(h.optionsArgs?.scopePending).toBe(true);
    h.threads = [{ id: 't2', hostId: 'host2', projectId: 'p2' }];
    view.rerender(composer({ threadId: 't2' }));
    expect(h.optionsArgs).toMatchObject({ scopePending: false, projectId: 'p2', hostId: 'host2' });
  });
  it('takes the provider from the thread row before the detail view supplies one', () => {
    h.threads = [{ id: 't3', hostId: 'host3', projectId: 'p3', providerId: 'pi' }];
    const view = render(composer({ threadId: 't3' }));
    expect(h.optionsArgs?.lockedProviderId).toBe('pi');
    view.rerender(composer({ threadId: 't3', providerId: 'codex' }));
    expect(h.optionsArgs?.lockedProviderId).toBe('codex');
  });
  it('does not hold validation for a new thread', () => {
    render(composer({ threadId: undefined }));
    expect(h.optionsArgs?.scopePending).toBe(false);
  });
});

describe('Modern composer submission contracts', () => {
  it('creates a server conversation without a machine, working directory or install actions', async () => {
    h.hosts = [];
    h.threads = [];
    h.hostBlocked = true;
    h.cliBlocked = true;
    h.hostAction = {kind:'install', reason:'No connected machine'};
    h.options.provider = {...h.options.provider!, placement:'server'} as typeof h.options.provider;
    render(composer({ threadId: undefined }));
    expect(screen.queryByTestId('host-action')).toBeNull();
    expect(screen.queryByText('Working folder')).toBeNull();
    expect(screen.queryByRole('button', {name:'Attach files'})).toBeNull();
    expect(h.fieldArgs).toMatchObject({textOnly:true, projectRoot:undefined, hostId:undefined});
    fireEvent.click(screen.getByRole('button', {name:'Send'}));
    await waitFor(()=>expect(h.create).toHaveBeenCalledOnce());
    const sent = h.create.mock.calls[0]![0];
    expect(sent).toMatchObject({projectId:'p1',providerId:'codex'});
    for (const field of ['hostId','cwd','environment']) expect(sent).not.toHaveProperty(field);
  });

  it('enables uploads for an opted-in server model and leaves machine selection out of the create request',async()=>{
    h.threads = [];
    h.images = [{id:'img',name:'chart.png'}];
    h.options.provider = {...h.options.provider!,placement:'server'} as typeof h.options.provider;
    Object.assign(h.options,{supportsImageInput:true});
    try{
      render(composer({threadId:undefined}));
      expect(screen.getByRole('button',{name:'Attach files'})).toBeTruthy();
      expect(h.fieldArgs).toMatchObject({textOnly:false,hostId:undefined});
      fireEvent.click(screen.getByRole('button',{name:'Send'}));
      await waitFor(()=>expect(h.create).toHaveBeenCalledOnce());
      const sent=h.create.mock.calls[0]![0];
      expect(sent).toMatchObject({input:[{type:'text'},{type:'localImage'}]});
      expect(sent).not.toHaveProperty('hostId');
    } finally { Reflect.deleteProperty(h.options,'supportsImageInput'); }
  });

  it('blocks existing attachments when a draft switches to a text-only provider', async () => {
    h.images = [{id:'img',name:'diagram.png'}];
    h.options.provider = {...h.options.provider!, placement:'server'} as typeof h.options.provider;
    render(composer({ threadId: undefined }));
    await act(async () => { h.fieldArgs!.onSubmit(); });
    expect(h.create).not.toHaveBeenCalled();
    expect(screen.getByText(/accepts text only/)).toBeTruthy();
  });

  it.each(['basic', 'advanced'] as const)('starts a separate topic for each Bot Home send in %s', async mode => {
    setBasicUiMode(mode);
    const prepare = vi.fn(async (_requestId: string, text: string) => ({ threadId: text === 'Draft' ? 'topic' : 'next' }));
    const onSent = vi.fn();
    h.images = [{ id: 'image', name: 'build.png' }];
    render(composer({ threadedSend: { prepare, onSent } }));
    expect(screen.queryByRole('checkbox', { name: 'Reply in thread' })).toBeNull();
    expect(h.fieldArgs).toMatchObject({ placeholder: 'Start a new thread…' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('topic', 'Draft'));
    expect(prepare).toHaveBeenCalledWith(expect.any(String), 'Draft', ['/tmp/uploaded.png'], { providerId: 'codex', model: 'model-a' });
    expect(h.send).toHaveBeenCalledWith('topic', [
      expect.objectContaining({ type: 'text', text: 'Draft' }), { type: 'localImage', path: '/tmp/uploaded.png' }
    ], 'start', expect.objectContaining({ model: 'model-a', permissionMode: 'full' }));
    expect(h.clear).toHaveBeenCalledTimes(1);
    h.text = 'Next';
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('next', 'Next'));
    expect(prepare.mock.calls[1][0]).not.toBe(prepare.mock.calls[0][0]);
    expect(h.send.mock.calls.map(call => call[0])).toEqual(['topic', 'next']);
  });

  it('lets Bot Home pick the harness of each new topic, starting from the bot default', async () => {
    const prepare = vi.fn(async () => ({ threadId: 'topic', providerId: 'codex' }));
    render(composer({ providerId: 'claude-code', threadedSend: { prepare, onSent: vi.fn(), defaultProviderId: 'codex' } }));
    expect(h.optionsArgs).toMatchObject({ threadId: undefined, lockedProviderId: undefined, preferredProviderId: 'codex' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledOnce());
    expect(prepare).toHaveBeenCalledWith(expect.any(String), 'Draft', [], { providerId: 'codex', model: 'model-a' });
    expect(h.send).toHaveBeenCalledWith('topic', expect.any(Array), 'start',
      expect.objectContaining({ model: 'model-a', reasoningLevel: 'high', permissionMode: 'full' }));
  });

  it('sends only the permission mode when a reply lands in a topic on another harness', async () => {
    const prepare = vi.fn(async () => ({ threadId: 'reply-topic', providerId: 'claude-code' }));
    const replyTo = { sourceSeq: 42, title: 'Team meeting', cancel: vi.fn() };
    render(composer({ threadedSend: { prepare, onSent: vi.fn(), replyTo } }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledOnce());
    const sent = (h.send.mock.calls[0] as unknown[])[3] as Record<string, unknown>;
    expect(sent).toMatchObject({ permissionMode: 'full' });
    expect(sent).not.toHaveProperty('model');
    expect(sent).not.toHaveProperty('reasoningLevel');
  });

  it('keeps an ordinary thread composer locked to its harness', () => {
    render(composer({ providerId: 'claude-code' }));
    expect(h.optionsArgs).toMatchObject({ threadId: 't1', lockedProviderId: 'claude-code', preferredProviderId: undefined });
  });

  it('uses a removable reply target with a separate voice draft and the normal attachment path', async () => {
    const prepare = vi.fn(async () => ({ threadId: 'reply-topic' }));
    const onSent = vi.fn();
    const replyTo = { sourceSeq: 42, title: 'Team meeting', cancel: vi.fn() };
    const view = render(composer({ threadedSend: { prepare, onSent } }));
    const homeVoice = h.voiceArgs!.ownerKey;
    h.images = [{ id: 'image', name: 'agenda.png' }];
    view.rerender(composer({ threadedSend: { prepare, onSent, replyTo } }));
    expect(h.voiceArgs!.ownerKey).not.toBe(homeVoice);
    expect(h.fieldArgs).toMatchObject({ ariaLabel: 'Reply in thread', placeholder: 'Reply in thread' });
    expect(screen.getByText('Replying to Team meeting')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }));
    expect(replyTo.cancel).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
    h.voice.state = 'recording';
    view.rerender(composer({ threadedSend: { prepare, onSent, replyTo } }));
    expect(screen.getByRole('button', { name: 'Cancel reply' }).hasAttribute('disabled')).toBe(true);
    await transcribeAndSend();
    expect(h.send).toHaveBeenCalledWith('reply-topic', [
      expect.objectContaining({ type: 'text', text: 'Draft\nSpoken words' }), { type: 'localImage', path: '/tmp/uploaded.png' }
    ], 'start', expect.anything());
    expect(onSent).toHaveBeenCalledWith('reply-topic', 'Draft\nSpoken words');
  });

  it('routes a Basic voice message to a new topic rather than Bot Home', async () => {
    const prepare = vi.fn(async () => ({ threadId: 'topic' }));
    const onSent = vi.fn();
    setBasicUiMode('basic');
    h.voice.state = 'recording';
    render(composer({ threadedSend: { prepare, onSent } }));
    await transcribeAndSend();
    expect(onSent).toHaveBeenCalledWith('topic', 'Draft\nSpoken words');
    expect(h.send).toHaveBeenLastCalledWith('topic', expect.any(Array), 'start', expect.any(Object));
  });

  it('keeps the draft on failure and reuses its topic for a retry', async () => {
    const prepare = vi.fn(async (): Promise<{ threadId: string; submitted?: boolean }> => ({ threadId: 'topic' }));
    prepare.mockRejectedValueOnce(new Error('Machine disconnected'));
    prepare.mockResolvedValueOnce({ threadId: 'topic', submitted: true });
    const onSent = vi.fn();
    render(composer({ threadedSend: { prepare, onSent } }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await screen.findByText('Machine disconnected');
    expect(h.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('topic', 'Draft'));
    expect(prepare.mock.calls[1]).toEqual(prepare.mock.calls[0]);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('keeps an unavailable custom provider catalogue stable until discovery recovers', () => {
    h.options.providerId = 'acp-custom';
    h.options.provider = undefined;
    h.options.providers = [];
    const view = render(composer());
    expect(h.reloadCommands).toHaveBeenCalledOnce();
    view.rerender(composer({ status: 'running' }));
    view.rerender(composer({ status: 'idle' }));
    expect(h.reloadCommands).toHaveBeenCalledOnce();
    h.options.provider = { id: 'acp-custom', displayName: 'Custom', permissionModes: ['full'], composerActions: ['plan'] };
    view.rerender(composer());
    expect(h.reloadCommands).toHaveBeenCalledTimes(2);
    h.options.providerId = 'another-custom'; h.options.provider = undefined;
    view.rerender(composer());
    expect(h.reloadCommands).toHaveBeenCalledTimes(3);
  });
  it('keeps a failed submission intact and reports its error', async () => {
    h.send.mockRejectedValueOnce(new Error('Send rejected'));
    render(composer());
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('thread-command-error').textContent).toBe('Send rejected'));
    expect(h.clear).not.toHaveBeenCalled();
    expect(h.text).toBe('Draft');
  });
  it('prepares a reply target on send and retries a failed reply with its attachments', async () => {
    const prepare = vi.fn(async () => 'topic');
    const onCreated = vi.fn();
    h.images = [{ id: 'image', name: 'pasted.png' }];
    h.send.mockRejectedValueOnce(new Error('Offline'));
    render(composer({ threadId: undefined, draftReply: { sourceThreadId: 't1', sourceSeq: 31, prepare }, onCreated }));
    expect(prepare).not.toHaveBeenCalled();
    expect(h.optionsArgs).toMatchObject({ hostId: 'host1', projectId: 'p1' });
    const send = screen.getByRole('button', { name: 'Send to thread' });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByTestId('thread-command-error').textContent).toBe('Offline'));
    expect(h.clear).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(send);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('topic'));
    expect(h.clear).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenLastCalledWith('topic', [
      { type: 'text', text: 'Draft', mentions: [] },
      { type: 'localImage', path: '/tmp/uploaded.png' }
    ], 'queue-if-active', expect.objectContaining({ permissionMode: 'full' }));
  });
  it('sends a transcribed first reply to the prepared topic', async () => {
    h.voice.state = 'recording';
    const prepare = vi.fn(async () => 'topic');
    const onCreated = vi.fn();
    render(composer({ threadId: undefined, draftReply: { sourceThreadId: 't1', sourceSeq: 31, prepare }, onCreated }));
    await transcribeAndSend('What happened next?');
    expect(h.send).toHaveBeenCalledWith('topic', [
      { type: 'text', text: 'Draft\nWhat happened next?', mentions: [] }
    ], 'queue-if-active', expect.anything());
    expect(onCreated).toHaveBeenCalledWith('topic');
    expect(h.create).not.toHaveBeenCalled();
  });
  it('announces why a keyboard send is blocked by an open question, and clears it once answered', async () => {
    const view = render(composer({ sendBlocked: true, sendBlockedHint: 'Answer the question above first' }));
    const status = screen.getByTestId('thread-command-blocked-status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    await act(async () => { h.fieldArgs!.onSubmit({ modifierEnter: true }); });
    expect(status.textContent).toBe('Answer the question above first');
    expect(h.send).not.toHaveBeenCalled();
    expect(h.clear).not.toHaveBeenCalled();
    view.rerender(composer({ sendBlocked: false }));
    expect(screen.queryByTestId('thread-command-blocked-status')).toBeNull();
    view.rerender(composer({ sendBlocked: true }));
    expect(screen.getByTestId('thread-command-blocked-status').textContent).toBe('');
    await act(async () => { h.fieldArgs!.onSubmit(); });
    expect(screen.getByTestId('thread-command-blocked-status').textContent).toBe('Respond to the request above first');
  });
  it('lets a compact composer choose Fast without carrying it across threads', async () => {
    h.compact = true;
    h.options.serviceTierOptions = [{ id: 'default', label: 'Default' }, { id: 'fast', label: 'Fast' }];
    const view = render(composer());
    const speed = () => screen.getByRole('button', { name: 'Speed' });
    fireEvent.click(speed());
    expect(speed().textContent).toBe('fast');
    view.rerender(composer({ threadId: 't2' }));
    expect(speed().textContent).toBe('default');
    view.rerender(composer());
    expect(speed().textContent).toBe('fast');
  });

  it('sends Fast on a new thread without enabling it on the next draft', async () => {
    h.options.serviceTierOptions = [{ id: 'default', label: 'Default' }, { id: 'fast', label: 'Fast' }];
    render(composer({ threadId: undefined }));
    const speed = screen.getByText('Speed');
    expect(speed.dataset.choices).toBe('default:Standard,fast:Fast');
    expect(speed.dataset.value).toBe('default');
    fireEvent.click(speed);
    expect(speed.dataset.value).toBe('fast');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ serviceTier: 'fast', reasoningLevel: 'high' })));
    await waitFor(() => expect(speed.dataset.value).toBe('default'));
  });

  it('keeps a Fast selection through late thread defaults and drops it if disabled', async () => {
    h.options.serviceTierOptions = [{ id: 'default', label: 'Default' }, { id: 'fast', label: 'Fast' }];
    const view = render(composer({}));
    fireEvent.click(screen.getByText('Speed'));
    view.rerender(composer({ serviceTier: 'default' }));
    expect(screen.getByText('Speed').dataset.value).toBe('fast');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', expect.anything(), 'queue-if-active', expect.objectContaining({ serviceTier: 'fast' })));
    h.options.serviceTierOptions = [];
    view.rerender(composer({ serviceTier: 'fast' }));
    expect(screen.queryByText('Speed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.send).toHaveBeenLastCalledWith('t1', expect.anything(), 'queue-if-active', expect.objectContaining({ serviceTier: 'default' })));
  });

  it.each([undefined, 'default', 'priority', 'unsupported'])('normalizes service tier %s against the live provider and sends restored attachments', async tier => {
    h.text = '';
    h.attachments = [{ type: 'localImage', path: '/tmp/restored.png' }];
    h.options.serviceTierOptions = [{ id: 'priority', label: 'Priority' }];
    render(composer({ serviceTier: tier }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', h.attachments, 'queue-if-active', expect.objectContaining({
      serviceTier: tier === 'unsupported' ? 'default' : tier
    })));
    expect(h.clear).toHaveBeenCalledOnce();
  });

  it('passes a tier to new threads and retains it until a provider roster can validate it', async () => {
    h.options.rosterReady = false;
    const view = render(composer({ threadId: undefined, serviceTier: 'priority' }));
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    h.options.rosterReady = true;
    view.rerender(composer({ threadId: undefined, serviceTier: 'priority' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ serviceTier: 'priority' })));
    expect(h.upsert).toHaveBeenCalledWith({ id: 'created' });
  });

  it('removes restored attachments and reloads provider models through the real composer', () => {
    h.attachments = [{ type: 'localImage', path: '/tmp/restored.png' }, { type: 'image', url: 'data:image/png;base64,YQ==' }];
    render(composer());
    expect(screen.getByText('restored.png')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove restored attachment' })[1]);
    expect(h.removeAttachment).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reload models' }));
    expect(h.options.refreshModels).toHaveBeenCalledOnce();
  });
});

describe('Modern composer catalogue scope', () => {
  it('scopes the prompt field to the thread record while the thread view has not pinned its project yet', () => {
    h.threads = [{ id: 't1', hostId: 'host2', projectId: 'p2', environmentId: 'env2' }];
    render(composer({ project: undefined }));
    expect(h.fieldArgs).toEqual(expect.objectContaining({
      projectId: 'p2', hostId: 'host2', environmentId: 'env2', projectRoot: undefined
    }));
  });

  it('falls back to the composer project when there is no thread record', () => {
    h.threads = [];
    render(composer({ threadId: undefined }));
    expect(h.fieldArgs).toEqual(expect.objectContaining({ projectId: 'p1', projectRoot: '/tmp/project' }));
  });
});

describe('Modern composer request context', () => {
  it.each(['typed', 'voice'] as const)('passes the prepared %s prompt to the thread', async mode => {
    const context: PromptInput = { type: 'text', text: 'Current View', mentions: [], visibility: 'agent-only' };
    const prepareInput = vi.fn((input: PromptInput[]) => [context, ...input]);
    const references = [{ start: 0, end: 5, reference: { version: 1 as const, label: 'Draft', text: 'Details' } }];
    h.references = references;
    if (mode === 'voice') h.voice.state = 'recording';
    render(composer({ prepareInput }));
    if (mode === 'voice') await transcribeAndSend();
    else fireEvent.click(screen.getByTestId('thread-command-send'));
    const text = mode === 'voice' ? 'Draft\nSpoken words' : 'Draft';
    const visible: PromptInput = { type: 'text', text, mentions: [], references };
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', [context, visible], 'queue-if-active', expect.any(Object)));
    expect(prepareInput).toHaveBeenCalledWith([visible]);
  });
});

describe('Modern composer beside a plugin page', () => {
  it('captures current context on initial and follow-up sends, before asynchronous uploads', async () => {
    let current: PluginPageContext = { pluginId: 'notes', panel: 'main', page: { title: 'A', resourceId: 'a' } };
    const capture = () => structuredClone(current);
    let release!: (paths: string[]) => void;
    h.images = [{ id: 'image', file: new File(['image'], 'image.png') }] as any;
    h.persistImages.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const ui = (threadId?: string) => <PluginAssistantPageContext.Provider value={capture}>{composer({ threadId, pluginPanel: { pluginId: 'notes', panel: 'main' } })}</PluginAssistantPageContext.Provider>;
    const view = render(ui(undefined));
    fireEvent.click(screen.getByTestId('thread-command-send'));
    await waitFor(() => expect(h.persistImages).toHaveBeenCalled());
    current = { ...current, page: { title: 'B', resourceId: 'b' } };
    await act(async () => { release([]); });
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ pluginPanel: { pluginId: 'notes', panel: 'main', view: 'a' }, pageContext: expect.objectContaining({ page: { title: 'A', resourceId: 'a' } }) })));
    h.images = [];
    view.rerender(ui('t1'));
    fireEvent.click(screen.getByTestId('thread-command-send'));
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', expect.any(Array), 'queue-if-active', expect.objectContaining({ pageContext: current })));
  });

  it('retains page context for voice transcription after navigation', async () => {
    h.voice.state = 'recording';
    let current: PluginPageContext = { pluginId: 'notes', panel: 'main', page: { title: 'A' } };
    render(<PluginAssistantPageContext.Provider value={() => structuredClone(current)}>{composer()}</PluginAssistantPageContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    current = { ...current, page: { title: 'B' } };
    await act(async () => { await h.frozenSend!('Explain it'); });
    expect(h.send).toHaveBeenCalledWith('t1', expect.any(Array), 'queue-if-active', expect.objectContaining({ pageContext: expect.objectContaining({ page: { title: 'A' } }) }));
  });

  it('keeps an explicit initial task binding while voice captures the current page', async () => {
    h.voice.state = 'recording'; h.threads = [];
    let current: PluginPageContext = { pluginId: 'notes', panel: 'main', page: { title: 'B', resourceId: 'b' } };
    const pluginPanel = { pluginId: 'notes', panel: 'main', view: 'task-a' };
    render(<PluginAssistantPageContext.Provider value={() => structuredClone(current)}>{composer({ threadId: undefined, pluginPanel })}</PluginAssistantPageContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    current = { ...current, page: { title: 'C', resourceId: 'c' } };
    await act(async () => { await h.frozenSend!('Explain it'); });
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ pluginPanel, pageContext: expect.objectContaining({ page: { title: 'B', resourceId: 'b' } }) }));
  });
  const pluginPanel = { pluginId: 'salesforce', panel: 'salesforce' };

  it('fixes the page project and run target, and drops Create plugin', async () => {
    h.threads = [];
    const view = render(composer({ threadId: undefined, pluginPanel }));
    // The project stays visible, read-only, so the panel names where it runs.
    expect(view.container.querySelector('.thread-command-project')).not.toBeNull();
    expect(h.locationProps).toMatchObject({ value: 'p1', disabled: true, title: 'Locked to this project' });
    expect(screen.queryByText('Working folder')).toBeNull();
    expect(screen.getByTestId('host-action')).toBeTruthy();
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', pluginPanel })));
  });

  it('keeps the project and run pickers when the page has no project', () => {
    h.threads = [];
    const view = render(composer({ threadId: undefined, project: undefined, composerProjectId: 'p1', pluginPanel }));
    expect(view.container.querySelector('.thread-command-project')).not.toBeNull();
    expect(screen.getByText('Working folder')).toBeTruthy();
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('false');
  });

  it('hides Create plugin on an ordinary new-thread composer (issue 1053)', () => {
    h.threads = [];
    render(composer({ threadId: undefined }));
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('false');
  });
});

describe('Modern composer remote project binding', () => {
  it('sends new threads to the project\'s current host after it is rebound', async () => {
    const original = h.project;
    h.threads = [];
    h.project = { ...original, remote: { host: 'devbox' }, hostId: 'old-host' } as Project;
    const view = render(composer({ threadId: undefined, project: h.project }));
    h.project = { ...h.project, hostId: 'new-host' } as Project;
    view.rerender(composer({ threadId: undefined, project: h.project }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'new-host' })));
    h.project = original;
  });
});

describe('Modern composer voice submission', () => {
  it('delivers a normal transcript only to its owning thread, including after navigation', () => {
    const view = render(composer());
    const original = h.voiceArgs!.onTranscript;
    view.rerender(composer({ threadId: 't2' }));
    act(() => original('Transcript for first thread'));
    expect(h.insertText).not.toHaveBeenCalled();
    view.rerender(composer());
    expect(h.insertText).toHaveBeenCalledWith('Transcript for first thread');
    expect(voiceDraft(JSON.stringify(['t1', 'p1', 'host1']))).toBe('');
  });

  it('freezes the draft and restored attachments when recording is sent, preserving later edits', async () => {
    h.voice.state = 'recording';
    h.attachments = [{ type: 'localImage', path: '/tmp/restored.png' }];
    render(composer({ serviceTier: 'priority' }));
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    h.text = 'New draft'; h.attachments = [];
    await act(async () => { await h.frozenSend!('Spoken words'); });
    expect(h.send).toHaveBeenCalledWith('t1', [
      { type: 'text', text: 'Draft\nSpoken words', mentions: [] },
      { type: 'localImage', path: '/tmp/restored.png' }
    ], 'queue-if-active', expect.objectContaining({ serviceTier: 'priority' }));
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('uploads frozen images and clears an unchanged draft after a successful voice send', async () => {
    h.voice.state = 'recording'; h.images = [{ id: 'image', name: 'image.png' }];
    render(composer());
    await transcribeAndSend();
    expect(h.persistImages).toHaveBeenCalledWith('p1', h.images);
    expect(h.send).toHaveBeenCalledWith('t1', [
      { type: 'text', text: 'Draft\nSpoken words', mentions: [] },
      { type: 'localImage', path: '/tmp/uploaded.png' }
    ], 'queue-if-active', expect.any(Object));
    expect(h.clear).toHaveBeenCalledOnce();
  });

  it('creates a new thread from a recording and reports the created thread to its owner', async () => {
    h.voice.state = 'recording'; h.text = '';
    const onCreated = vi.fn();
    render(composer({ threadId: undefined, onCreated }));
    await transcribeAndSend();
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', providerId: 'codex', hostId: 'host1',
      cwd: '/tmp/project', environment: { kind: 'unmanaged' }, input: [{ type: 'text', text: 'Spoken words', mentions: [] }] }));
    expect(onCreated).toHaveBeenCalledWith('created');
    expect(h.clear).toHaveBeenCalledOnce();
    expect(h.options.resetForNewThread).toHaveBeenCalledOnce();
  });

  it.each([
    [undefined, '/threads/created'],
    [false, '/']
  ])('lets navigateOnCreate=%s override the open-on-create preference', async (navigateOnCreate, expected) => {
    h.navigateOnCreate = true;
    function LocationProbe() { return <output data-testid="location">{useLocation().pathname}</output>; }
    render(
      <MemoryRouter>
        <ThreadCommandComposer project={h.project} navigateOnCreate={navigateOnCreate} />
        <LocationProbe />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(expected));
  });

  it('clears the submitted session after navigation without navigating its replacement', async () => {
    h.voice.state = 'recording';
    const onCreated = vi.fn();
    const view = render(composer({ threadId: undefined, onCreated }));
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    const frozen = h.frozenSend!;
    view.rerender(composer({ threadId: 't2', onCreated }));
    await act(async () => { await frozen('Spoken words'); });
    expect(h.upsert).toHaveBeenCalledWith({ id: 'created' });
    expect(onCreated).not.toHaveBeenCalled();
    expect(h.clear).toHaveBeenCalledOnce();
  });

  it('keeps a failed voice submission retryable without inserting a duplicate transcript', async () => {
    h.voice.state = 'recording';
    h.send.mockRejectedValueOnce(new Error('Disconnected'));
    render(composer());
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    await act(async () => { await expect(h.frozenSend!('Spoken words')).rejects.toThrow('Disconnected'); });
    expect(h.clear).not.toHaveBeenCalled();
    expect(h.insertText).not.toHaveBeenCalled();
    await act(async () => { await h.frozenSend!('Spoken words'); });
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.send.mock.calls[0]).toEqual(h.send.mock.calls[1]);
    expect(h.clear).toHaveBeenCalledOnce();
  });

  it('retains a failed new-thread recording and exposes transcription retry', async () => {
    h.voice.state = 'recording'; h.voice.canRetry = true;
    h.create.mockResolvedValueOnce({ ok: false, value: { id: '' }, message: 'Host unavailable' });
    render(composer({ threadId: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry voice transcription' }));
    expect(h.voice.retry).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    await act(async () => { await expect(h.frozenSend!('Spoken words')).rejects.toThrow('Host unavailable'); });
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.clear).not.toHaveBeenCalled();
    expect(h.options.resetForNewThread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and transcribe recording' }));
    expect(h.voice.stop).toHaveBeenLastCalledWith();
  });

  it.each(['waiting', 'starting', 'waiting-for-host', 'stopping'])('does not send a recording when the existing thread is %s', status => {
    h.voice.state = 'recording';
    render(composer({ status }));
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    expect(h.voice.stop).not.toHaveBeenCalled();
  });
});

describe('Peer daemon install and repair from the composer', () => {
  const mockedOutcome = () => vi.mocked(bootstrapOutcome);
  /** Drive onSettled with a canned result; optionally run the real `run` callback too. */
  function settle(events: Array<Record<string, unknown>>, runCallback = false) {
    h.drawer.mockImplementation(async (input: any) => {
      if (runCallback) await input.run(() => undefined);
      await input.onSettled(events);
    });
  }
  const click = async () => { await act(async () => { fireEvent.click(screen.getByTestId('host-action')); }); };

  it('binds the host and reloads projects after a successful install', async () => {
    h.hostAction = { kind: 'install', reason: 'r' };
    settle([], true);
    mockedOutcome().mockReturnValue({ ok: true, hostId: 'hNew' });
    render(composer());
    await click();
    expect(h.drawer).toHaveBeenCalledWith(expect.objectContaining({ kind: 'install', target: 'remote machine' }));
    expect(h.bootstrap).toHaveBeenCalledWith('p1', expect.any(Function), undefined);
    expect(h.loadProjects).toHaveBeenCalled();
    expect(screen.queryByTestId('pairing')).toBeNull();
  });

  it('surfaces the failure message and pairing command, no ssh dialog for non-identity errors', async () => {
    h.hostAction = { kind: 'install', reason: 'r' };
    settle([]);
    vi.mocked(composerBootstrapErrorMessage).mockReturnValue('pairing door closed');
    mockedOutcome().mockReturnValue({ ok: false, code: 'join_expired', message: 'm', pairingCommand: 'ssh x' });
    render(composer());
    await click();
    expect(screen.getByTestId('pairing').textContent).toBe('ssh x');
    expect(screen.queryByText('Bind SSH')).toBeNull();
    expect(h.loadProjects).not.toHaveBeenCalled();
  });

  it('failure without pairing command leaves it unset and ignores ssh code when no target host', async () => {
    h.hostAction = { kind: 'install', reason: 'r' };
    settle([]);
    mockedOutcome().mockReturnValue({ ok: false, code: 'ssh_identity_required', message: 'm' });
    render(composer());
    await click();
    expect(screen.queryByTestId('pairing')).toBeNull();
    expect(screen.queryByText('Bind SSH')).toBeNull();
  });

  it.each([
    ['named host', [{ id: 'hR', name: 'Box' }]],
    ['unknown host', []]
  ])('opens the ssh identity dialog on ssh_identity_required for a %s, then repairs after binding', async (_n, roster) => {
    h.hosts = roster;
    h.hostAction = { kind: 'fix', hostId: 'hR', reason: 'r' };
    settle([], true);
    mockedOutcome().mockReturnValueOnce({ ok: false, code: 'ssh_identity_required', message: 'm' })
      .mockReturnValue({ ok: true, hostId: 'hR' });
    render(composer());
    await click();
    expect(h.repair).toHaveBeenCalledWith('hR', expect.any(Function), undefined);
    expect(screen.getByText('Bind SSH')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByText('Bind SSH')); });
    expect(h.updateSsh).toHaveBeenCalledWith('hR', { host: 'x' });
    expect(screen.queryByText('Bind SSH')).toBeNull();
    expect(h.loadProjects).toHaveBeenCalled();
  });

  it.each(['install', 'fix'] as const)('forwards the blocking preparation ID on a drawer retry for %s', async kind => {
    h.hostAction = kind === 'fix' ? { kind, hostId: 'hR', reason: 'r' } : { kind, reason: 'r' };
    settle([]);
    mockedOutcome().mockReturnValue({ ok: true, hostId: 'hR' });
    render(composer());
    await click();
    const onEvent = vi.fn();
    await h.drawer.mock.calls[0]![0].run(onEvent, 'blocking-attempt');
    if (kind === 'fix') expect(h.repair).toHaveBeenCalledWith('hR', onEvent, 'blocking-attempt');
    else expect(h.bootstrap).toHaveBeenCalledWith('p1', onEvent, 'blocking-attempt');
  });

  it('uses user@host for a remote project target', async () => {
    h.project = { id: 'p1', name: 'P', path: '/x', remote: { host: 'devbox', user: 'me' } } as unknown as Project;
    h.hostAction = { kind: 'install', reason: 'r' };
    settle([], true);
    mockedOutcome().mockReturnValue({ ok: true, hostId: 'h1' });
    render(composer({ project: h.project }));
    await click();
    expect(h.drawer).toHaveBeenCalledWith(expect.objectContaining({ target: 'me@devbox' }));
    expect(h.bootstrap).toHaveBeenCalled();
  });

  it('uses the bare host for a remote project without user, and the thrown error message', async () => {
    h.project = { id: 'p1', name: 'P', path: '/x', remote: { host: 'devbox' } } as unknown as Project;
    h.hostAction = { kind: 'install', reason: 'r' };
    h.drawer.mockRejectedValue('boom');
    render(composer({ project: h.project }));
    await click();
    expect(h.drawer).toHaveBeenCalledWith(expect.objectContaining({ target: 'devbox' }));
    h.drawer.mockRejectedValue(new Error('drawer exploded'));
    await click();
    expect(h.drawer).toHaveBeenCalledTimes(2);
  });

  it('opens the drawer instead of restarting while busy', async () => {
    h.hostAction = { kind: 'fix', hostId: 'hR', reason: 'r' };
    let release!: () => void;
    h.drawer.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    render(composer());
    await click();
    await click();
    expect(h.setDrawerOpen).toHaveBeenCalledWith(true);
    await act(async () => { release(); });
  });

  it('asks for the ssh identity first when the fix needs a pick, and ignores non-actionable states', async () => {
    h.hostAction = { kind: 'fix', hostId: 'hR', needsSshPick: true, reason: 'r' };
    render(composer());
    await click();
    expect(h.drawer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Close SSH'));
    expect(screen.queryByText('Bind SSH')).toBeNull();
    cleanup();
    h.hostAction = { kind: 'blocked', reason: 'r' };
    render(composer());
    await click();
    expect(h.drawer).not.toHaveBeenCalled();
  });

  it('follows a remote project rebind and keeps the current host when the project has no binding', () => {
    const remote = { id: 'p1', name: 'P', path: '/x', remote: { host: 'devbox' }, hostId: 'hBound' } as unknown as Project;
    const view = render(composer({ project: remote }));
    view.rerender(composer({ project: { ...remote, hostId: 'hRebound' } as Project }));
    view.rerender(composer({ project: { ...remote, hostId: undefined } as Project }));
    expect(screen.getByTestId('host-action')).toBeTruthy();
  });
});

describe('Modern composer retained-draft guards', () => {
  const sendButton = () => screen.getByRole('button', { name: 'Send' });

  it.each([
    ['provider selection', (message: string) => { h.options.selectionError = message; }],
    ['permission selection', (message: string) => { h.permissionError = message; }]
  ])('refuses to send while the restored %s is unavailable, and says why', async (_name, arm) => {
    arm('Saved choice is unavailable.');
    render(composer());
    expect(screen.getByRole('status').textContent).toBe('Saved choice is unavailable.');
    fireEvent.click(sendButton());
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Saved choice is unavailable.');
    expect(h.send).not.toHaveBeenCalled();
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('blocks a send when the saved composer mode is gone once the catalogue settled', async () => {
    const view = render(composer({ threadId: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Plan mode' }));
    h.options.provider = { ...h.options.provider, composerActions: [] };
    h.options.catalogSettled = false;
    view.rerender(composer({ threadId: undefined }));
    // While the catalogue is still loading the saved mode is not judged.
    expect(screen.queryByRole('status')).toBeNull();
    h.options.catalogSettled = true;
    view.rerender(composer({ threadId: undefined }));
    expect(screen.getByRole('status').textContent).toBe('The saved composer mode is unavailable. Choose an available mode before sending.');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('thread-command-error').textContent).toContain('saved composer mode'));
    expect(h.create).not.toHaveBeenCalled();
  });

  it('does not start a voice send while a saved choice is unavailable', () => {
    h.voice.state = 'recording';
    h.permissionError = 'Saved permission mode is unavailable.';
    render(composer());
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    expect(h.voice.stop).not.toHaveBeenCalled();
    expect(screen.getByTestId('thread-command-error').textContent).toBe('Saved permission mode is unavailable.');
  });

  it.each([
    ['provider selection', () => { h.options.selectionError = 'Provider gone.'; }, 'Provider gone.'],
    ['composer mode', () => { /* arranged below */ }, 'saved composer mode']
  ])('does not start a voice send for an unavailable %s', (name, arm, expected) => {
    arm();
    const view = render(composer({ threadId: undefined }));
    if (name === 'composer mode') {
      fireEvent.click(screen.getByRole('button', { name: 'Plan mode' }));
      h.options.provider = { ...h.options.provider, composerActions: [] };
    }
    h.voice.state = 'recording';
    view.rerender(composer({ threadId: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    expect(h.voice.stop).not.toHaveBeenCalled();
    expect(screen.getByTestId('thread-command-error').textContent).toContain(expected);
  });

});

describe('Modern composer draft session', () => {
  it('uses the surrounding draft session for new threads so the surface retains its choices', () => {
    render(<MemoryRouter><ComposerDraftProvider sessionKey="surface:a"><ThreadCommandComposer project={h.project} /></ComposerDraftProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Plan mode' }));
    expect(composerSession('surface:a').getSnapshot().settings['modern.composerMode']).toBe('plan');
  });

  it('keys an existing thread to its own draft even inside another surface', () => {
    render(<MemoryRouter><ComposerDraftProvider sessionKey="surface:a"><ThreadCommandComposer project={h.project} threadId="t1" /></ComposerDraftProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Plan mode' }));
    expect(composerSession(JSON.stringify(['thread', 't1'])).getSnapshot().settings['modern.composerMode']).toBe('plan');
    expect(composerSession('surface:a').getSnapshot().settings['modern.composerMode']).toBeUndefined();
  });

  it('keeps a picked send mode in the draft and remembers it as the new default', () => {
    render(<MemoryRouter><ComposerDraftProvider sessionKey="surface:b"><ThreadCommandComposer project={h.project} /></ComposerDraftProvider></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Send mode' }).getAttribute('data-send-mode')).toBe('queue-if-active');
    fireEvent.click(screen.getByRole('button', { name: 'Send mode' }));
    expect(h.rememberSendMode).toHaveBeenCalledWith('steer');
    expect(screen.getByRole('button', { name: 'Send mode' }).getAttribute('data-send-mode')).toBe('steer');
  });

  it('wires thinking, permission and role refresh through the settings pill', () => {
    h.nativeDiscovery = true;
    h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['accept-edits', 'full'], composerActions: ['plan'] };
    h.options.reasoningLevel = 'max';
    (h.options as { reasoningOptions: unknown[] }).reasoningOptions = [
      { value: 'low', label: 'low' }, { value: 'high', label: 'high' }, { value: 'max', label: 'max' }];
    render(composer());
    const thinking = screen.getByRole('button', { name: 'Thinking effort' });
    expect(thinking.getAttribute('data-value')).toBe('high');
    expect(thinking.getAttribute('data-choices')).toBe('low:Low,high:High');
    fireEvent.click(thinking);
    expect(h.options.setReasoningLevel).toHaveBeenCalledWith('high');
    const permission = screen.getByRole('button', { name: 'Permission mode' });
    expect(permission.getAttribute('data-choices')).toContain('full:');
    fireEvent.click(permission);
    expect(h.setPermission).toHaveBeenCalledWith('full');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh roles' }));
    expect(h.options.refreshAcpModeOptions).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send mode' }).getAttribute('data-hint')).toBeTruthy();
  });

  const policyState = (over: Record<string, unknown> = {}) => ({
    description: { displayMode: 'accept-edits', chip: null, detail: null, quiet: false, error: null, actions: [], applying: false, ...over },
    confirm: null, runAction: vi.fn(), confirmOk: vi.fn(), confirmCancel: vi.fn()
  });

  it('reflects a running thread permission policy in the settings pill and live region', () => {
    h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['accept-edits', 'full'], composerActions: ['plan'] };
    h.permissionPolicy = policyState({ chip: { label: 'Applying', tone: 'neutral' }, applying: true });
    render(composer());
    const permission = screen.getByRole('button', { name: 'Permission mode' });
    expect(permission.getAttribute('data-value')).toBe('accept-edits');
    expect(permission.getAttribute('data-locked')).toBe('true');
    expect(permission.getAttribute('data-status')).toBe('Applying');
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('shows no mode on the pill when the policy has none yet', () => {
    h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['accept-edits', 'full'], composerActions: ['plan'] };
    h.permissionPolicy = policyState({ displayMode: null });
    render(composer());
    const permission = screen.getByRole('button', { name: 'Permission mode' });
    expect(permission.getAttribute('data-value')).toBe('');
    expect(permission.getAttribute('data-locked')).toBe('false');
  });

  it('renders the policy-aware picker in the compact layout', () => {
    h.compact = true;
    h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['accept-edits', 'full'], composerActions: ['plan'] };
    h.permissionPolicy = policyState({ applying: true });
    render(composer());
    fireEvent.click(screen.getByRole('button', { name: 'Composer options' }));
    expect(screen.getByTestId('permission-policy-picker').getAttribute('data-applying')).toBe('true');
  });

  it('keeps the plain permission picker in the compact layout when the thread has no policy', () => {
    h.compact = true;
    h.options.provider = { id: 'codex', displayName: 'Codex', permissionModes: ['accept-edits', 'full'], composerActions: ['plan'] };
    render(composer());
    fireEvent.click(screen.getByRole('button', { name: 'Composer options' }));
    expect(screen.queryByTestId('permission-policy-picker')).toBeNull();
  });

  it('keeps an unknown reasoning label and hides a single permission choice', () => {
    h.options.reasoningLevel = 'max';
    (h.options as { reasoningOptions: unknown[] }).reasoningOptions = [{ value: 'max', label: 'max' }];
    render(composer());
    expect(screen.getByRole('button', { name: 'Thinking effort' }).getAttribute('data-value')).toBe('max');
    expect(screen.getByRole('button', { name: 'Permission mode' }).getAttribute('data-choices')).toBe('');
  });

  it('falls back to the default mode when a hydrated thread mode stops being offered', () => {
    h.options.acpMode = 'plan';
    const view = render(composer());
    expect(document.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('plan');
    h.options.provider = { ...h.options.provider, composerActions: [] };
    view.rerender(composer());
    expect(document.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('agent');
    h.options.acpMode = undefined;
  });
});

describe('Modern composer terminal command and navigation', () => {
  it('runs a /terminal command through the host and clears the draft', async () => {
    h.text = '/terminal ls -la';
    const onRunTerminal = vi.fn(async () => undefined);
    render(composer({ onRunTerminal }));
    fireEvent.click(screen.getByRole('button', { name: 'Run terminal' }));
    await waitFor(() => expect(onRunTerminal).toHaveBeenCalledWith('ls -la'));
    expect(h.clear).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('keeps the draft and reports why a terminal command could not run', async () => {
    h.text = '/terminal ls';
    const onRunTerminal = vi.fn(async () => { throw new Error('No shell'); });
    render(composer({ onRunTerminal }));
    fireEvent.click(screen.getByRole('button', { name: 'Run terminal' }));
    await waitFor(() => expect(screen.getByTestId('thread-command-error').textContent).toBe('No shell'));
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('does not report a created thread to a surface the user already left', async () => {
    let release!: (value: { ok: true; value: { id: string } }) => void;
    h.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve as typeof release; }));
    const onCreated = vi.fn();
    const view = render(composer({ threadId: undefined, onCreated }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledOnce());
    view.rerender(composer({ threadId: 't2', onCreated }));
    await act(async () => { release({ ok: true, value: { id: 'created' } }); });
    expect(h.upsert).toHaveBeenCalledWith({ id: 'created' });
    expect(onCreated).not.toHaveBeenCalled();
  });
});


describe('adaptive follow-up', () => {
  it('keeps a new bot reply compact until editing starts', () => {
    h.text = '';
    const view = render(composer({ threadId: undefined, draftReply: { sourceThreadId: 't1', sourceSeq: 31, prepare: vi.fn() } }));
    const root = view.container.querySelector('[data-reply-draft]')!;
    expect(root.hasAttribute('data-reading')).toBe(true);
    fireEvent.click(root.querySelector('.thread-command-editor')!);
    expect(root.hasAttribute('data-reading')).toBe(false);
  });

  it('keeps the same editor through focus, Escape, drafts and location changes', () => {
    h.text = '';
    const target = document.createElement('span');
    const props = { adaptive: true, locationTarget: target, review: <button>Review changes</button> };
    const view = render(composer(props));
    const root = view.container.querySelector('.thread-command-composer')!;
    const editor = root.querySelector('.thread-command-editor')!;
    expect(root.hasAttribute('data-reading')).toBe(true);
    expect(target.querySelector('[data-testid="thread-env-label"]')).toBeTruthy();
    expect(screen.getByText('Review changes')).toBeTruthy();
    fireEvent.click(editor);
    expect(root.hasAttribute('data-reading')).toBe(false);
    // ProseMirror prevents Escape before React's bubbling event handler.
    editor.addEventListener('keydown', event => event.preventDefault());
    fireEvent.keyDown(editor, { key: 'Escape', isComposing: true });
    expect(root.hasAttribute('data-reading')).toBe(false);
    h.typeaheadOpen = true;
    view.rerender(composer(props));
    fireEvent.keyDown(editor, { key: 'Escape' });
    h.typeaheadOpen = false;
    view.rerender(composer(props));
    expect(root.hasAttribute('data-reading')).toBe(false);
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(root.hasAttribute('data-reading')).toBe(true);
    fireEvent.focusIn(editor, { relatedTarget: document.body });
    expect(root.hasAttribute('data-reading')).toBe(false);
    fireEvent.focusOut(editor, { relatedTarget: document.body });
    expect(root.hasAttribute('data-reading')).toBe(true);
    h.text = 'Keep my draft';
    view.rerender(composer(props));
    expect(root.hasAttribute('data-reading')).toBe(false);
    expect(root.querySelector('.thread-command-editor')).toBe(editor);
    h.text = '';
    h.attachments = [{ type: 'localFile', path: 'notes.txt' }];
    view.rerender(composer(props));
    expect(root.hasAttribute('data-reading')).toBe(false);
    view.rerender(composer());
    expect(target.childElementCount).toBe(0);
    expect(screen.getByTestId('thread-env-label')).toBeTruthy();
  });
});

describe('machine and project selection', () => {
  it('keeps existing-thread machine metadata in mobile controls instead of duplicating the desktop picker', () => {
    h.hosts = [{ id: 'host1', name: 'Build machine' }];
    const view = render(composer());
    expect(screen.getByTestId('thread-env-label')).toBeTruthy();
    h.compact = true;
    view.rerender(composer());
    expect(screen.queryByTestId('thread-env-label')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Composer options' }));
    expect(screen.getByRole('group', { name: 'Additional composer controls' }).textContent).toContain('Build machine');
  });
  it('hides the machine and project location in a global bot conversation', () => {
    h.hosts = [{ id: 'host1', name: 'Build machine' }];
    render(composer({ threadedSend: { prepare: vi.fn(), onSent: vi.fn() } }));
    expect(screen.queryByTestId('thread-env-label')).toBeNull();
  });
  it('keeps the normal send path but omits location controls in an existing bot reply', () => {
    h.hosts = [{ id: 'host1', name: 'Build machine' }];
    const view = render(composer({ hideLocation: true }));
    expect(screen.queryByTestId('thread-env-label')).toBeNull();
    expect(screen.getByTestId('thread-command-send').getAttribute('aria-label')).toBe('Send');
    h.compact = true;
    view.rerender(composer({ hideLocation: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Composer options' }));
    expect(screen.getByRole('group', { name: 'Additional composer controls' }).textContent).not.toContain('Build machine');
  });
  it('launches an explicitly seeded remote default after host roster refresh', async () => {
    h.project.quickAgent = true; h.threads = []; h.foreignLocation = true;
    const view = render(composer({ project: undefined, threadId: undefined, composerProjectId: 'p1', initialHostId: 'remote' }));
    expect(h.locationProps.hostId).toBe('remote');
    expect(h.fieldArgs?.projectId).toBe('');
    expect(h.fieldArgs?.projectRoot).toBeUndefined();
    h.hosts = [{ id: 'host1' }, { id: 'remote' }];
    view.rerender(composer({ project: undefined, threadId: undefined, composerProjectId: 'p1', initialHostId: 'remote' }));
    expect(h.locationProps.hostId).toBe('remote');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalled());
    expect((h.create.mock.calls as unknown[][])[0][0]).toEqual(expect.objectContaining({ projectId: 'p1', hostId: 'remote' }));
  });
  it('preserves the chosen host and draft while changing named and default projects', async () => {
    h.project.quickAgent = true; h.threads = [];
    h.extraProjects = [{ id: 'api', name: 'API', path: '/api', hostId: 'remote' } as Project];
    render(composer({ project: undefined, threadId: undefined }));
    act(() => { h.locationProps.onHostChange('remote'); h.locationProps.onChange('api'); });
    expect(h.locationProps.value).toBe('api'); expect(h.locationProps.hostId).toBe('remote');
    act(() => { h.locationProps.onHostChange('remote'); h.locationProps.onChange('p1'); });
    expect(h.locationProps.value).toBe('p1'); expect(h.locationProps.hostId).toBe('remote');
    expect(h.clear).not.toHaveBeenCalled(); expect(h.text).toBe('Draft');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalled());
    expect((h.create.mock.calls as unknown[][])[0][0]).toEqual(expect.objectContaining({ projectId: 'p1', hostId: 'remote' }));
  });
});

describe('Basic composer presentation and launch scope', () => {
  it('offers bot shortcuts only on an empty Basic composer and prepares a draft without sending', () => {
    h.text = '';
    const bot = { owner: 'example', name: 'Scout' };
    const view = render(composer({ teamBot: bot }));
    const recurring = () => screen.queryByRole('button', { name: 'Make recurring' });
    expect(recurring()).toBeNull();
    act(() => setBasicUiMode('basic'));
    fireEvent.click(screen.getByRole('button', { name: 'Make recurring' }));
    expect(h.setDraft).toHaveBeenCalledWith(expect.stringContaining('weekly routine'));
    expect(h.focusDraft).toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    h.text = 'My own draft';
    view.rerender(composer({ teamBot: bot }));
    expect(recurring()).toBeNull();
    h.text = '';
    view.rerender(composer({ teamBot: bot, sendBlocked: true }));
    expect(recurring()).toBeNull();
    h.compact = true;
    view.rerender(composer({ teamBot: bot }));
    expect(recurring()).toBeNull();
  });

  it('uses the merged composer controls with simple project context on a fresh Basic chat', async () => {
    setBasicUiMode('basic');
    render(composer({ project: undefined, threadId: undefined }));
    expect(screen.getByRole('button', { name: 'Project' }).textContent).toBe('Project');
    expect(screen.getByTestId('plugin-chrome').getAttribute('data-create-plugin')).toBe('false');
    expect(screen.queryByTestId('thread-default-hint')).toBeNull();
    expect(h.locationProps).toBeNull();
    for (const name of ['Composer options']) expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload models' }));
    expect(h.options.refreshModels).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Continue in Advanced' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', hostId: 'host1', environment: { kind: 'unmanaged' } })));
  });

  it('keeps existing-thread scope and draft intact across presentation switches', async () => {
    const view = render(composer());
    const advancedScope = { ...h.optionsArgs };
    act(() => setBasicUiMode('basic'));
    expect(screen.queryByTestId('thread-env-label')).toBeNull();
    expect(screen.queryByTestId('host-action')).toBeNull();
    expect(h.optionsArgs).toEqual(advancedScope);
    expect(h.send).not.toHaveBeenCalled(); expect(h.create).not.toHaveBeenCalled(); expect(h.clear).not.toHaveBeenCalled();
    expect(h.text).toBe('Draft');
    act(() => setBasicUiMode('advanced'));
    expect(screen.getByTestId('thread-env-label')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send mode' })).toBeTruthy();
    act(() => setBasicUiMode('basic'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', expect.anything(), expect.anything(), expect.objectContaining({ model: 'model-a', reasoningLevel: 'high', permissionMode: 'full' })));
    view.unmount();
  });

  it('selects a registered remote project with its bound target and preserves the draft', async () => {
    const remote = { id: 'remote-project', name: 'Website', hostId: 'remote-host', path: '/website', remote: { host: 'build.example', remotePath: '/website' } } as Project;
    h.extraProjects = [remote];
    setBasicUiMode('basic');
    render(composer({ project: undefined, threadId: undefined }));
    act(() => h.basicProjectProps.onChange(remote));
    expect(h.basicProjectProps.value).toBe(remote.id);
    expect(screen.queryByRole('button', { name: 'Continue in Advanced' })).toBeNull();
    expect(h.clear).not.toHaveBeenCalled(); expect(h.text).toBe('Draft');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: remote.id, hostId: remote.hostId, cwd: remote.path })));
  });

  it.each(['worktree', 'personal'] as const)('keeps a saved %s launch in Advanced without submitting or rewriting it in Basic', async kind => {
    const session = composerSession('advanced-draft');
    session.setSetting('modern.workspace.p1', { kind });
    const tree = <MemoryRouter><ComposerDraftProvider sessionKey="advanced-draft"><ThreadCommandComposer project={h.project} /></ComposerDraftProvider></MemoryRouter>;
    render(tree);
    const settings = { ...session.getSnapshot().settings };
    act(() => setBasicUiMode('basic'));
    expect(screen.getByRole('status').textContent).toContain('custom working location');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    await act(async () => h.fieldArgs!.onSubmit());
    expect(h.create).not.toHaveBeenCalled(); expect(h.clear).not.toHaveBeenCalled();
    expect(session.getSnapshot().settings).toEqual(settings);
    fireEvent.click(screen.getByRole('button', { name: 'Continue in Advanced' }));
    expect(getBasicUiMode()).toBe('advanced');
    expect(session.getSnapshot().settings).toEqual(settings);
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);
  });

  it('does not silently move a saved Default Project draft from its alternate machine', async () => {
    h.project.quickAgent = true; h.foreignLocation = true;
    setBasicUiMode('basic');
    render(composer({ project: undefined, threadId: undefined, composerProjectId: 'p1', initialHostId: 'remote' }));
    act(() => h.basicProjectProps.onChange(h.project));
    expect(h.optionsArgs?.hostId).toBe('remote');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    await act(async () => h.fieldArgs!.onSubmit());
    expect(h.create).not.toHaveBeenCalled(); expect(h.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue in Advanced' }));
    expect(h.locationProps.hostId).toBe('remote');
  });

  it('offers setup in Advanced when the current target is unavailable, without running hidden repair actions', async () => {
    h.hostBlocked = true; h.hostAction = { kind: 'blocked', reason: 'Machine unavailable' };
    setBasicUiMode('basic');
    render(composer());
    expect(screen.getByRole('status').textContent).toContain('needs setup in Advanced');
    expect(screen.queryByTestId('host-action')).toBeNull();
    await act(async () => h.fieldArgs!.onSubmit());
    expect(h.send).not.toHaveBeenCalled(); expect(h.bootstrap).not.toHaveBeenCalled(); expect(h.repair).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue in Advanced' }));
    expect(screen.getByTestId('host-action')).toBeTruthy();
    expect(h.text).toBe('Draft');
  });

  it('blocks the voice-send path for saved advanced launch locations', () => {
    const session = composerSession('voice-advanced');
    session.setSetting('modern.workspace.p1', { kind: 'personal' });
    h.voice.state = 'recording';
    setBasicUiMode('basic');
    render(<MemoryRouter><ComposerDraftProvider sessionKey="voice-advanced"><ThreadCommandComposer project={h.project} /></ComposerDraftProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe and send recording' }));
    expect(h.voice.stop).not.toHaveBeenCalled(); expect(h.create).not.toHaveBeenCalled();
  });

  it.each(['provider', 'permission', 'installation'] as const)('offers Advanced to repair unavailable %s settings without changing them', async kind => {
    if (kind === 'provider') h.options.selectionError = 'Saved provider is unavailable';
    if (kind === 'permission') h.permissionError = 'Saved permission is unavailable';
    if (kind === 'installation') h.cliBlocked = true;
    setBasicUiMode('basic');
    render(composer({ threadId: undefined }));
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    await act(async () => h.fieldArgs!.onSubmit());
    expect(h.create).not.toHaveBeenCalled(); expect(h.options.setProviderId).not.toHaveBeenCalled();
    expect(h.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue in Advanced' }));
    expect(getBasicUiMode()).toBe('advanced');
  });

  it('keeps terminal execution in Advanced when the command is typed in Basic', async () => {
    h.text = '/terminal ls'; setBasicUiMode('basic');
    const onRunTerminal = vi.fn();
    render(composer({ onRunTerminal }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('thread-command-error').textContent).toBe('Open Advanced to run terminal commands.'));
    expect(onRunTerminal).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled(); expect(h.clear).not.toHaveBeenCalled();
  });
});

describe('context snapshot history and submission', () => {
  const reference = { version: 1 as const, label: 'Log', text: 'exact snapshot' };
  const text = contextReferencePrompt(reference);
  const input = [{ type: 'text' as const, text, references: [{ start: 0, end: text.length, reference }] }];
  const key = (value: string) => h.fieldArgs!.interceptKeyDown(new KeyboardEvent('keydown', {key: value, cancelable: true}));

  it('leaves multiline caret movement native without stepping or replacing the draft', async () => {
    h.promptHistory.mockResolvedValue({ entries: [{ input: [{ type: 'text', text: 'older' }] }] });
    render(composer());
    await act(async () => {});
    h.editor.view.endOfTextblock.mockReturnValue(false);
    act(() => { expect(key('ArrowUp')).toBe(false); expect(key('ArrowDown')).toBe(false); });
    expect(h.restoreText).not.toHaveBeenCalled();
    h.editor.view.endOfTextblock.mockReturnValue(true);
    act(() => { expect(key('ArrowUp')).toBe(true); });
    expect(h.restoreText).toHaveBeenLastCalledWith([{ type: 'text', text: 'older', mentions: [] }]);
    act(() => { expect(key('ArrowDown')).toBe(true); });
    expect(h.restoreText).toHaveBeenLastCalledWith([{ type: 'text', text: 'Draft', mentions: [], references: undefined }]);
  });

  it('does not recall history while autocomplete is open or the editor is destroyed', async () => {
    h.promptHistory.mockResolvedValue({ entries: [{ input: [{ type: 'text', text: 'older' }] }] });
    h.typeaheadOpen = true;
    const view = render(composer());
    await act(async () => {});
    act(() => { expect(key('ArrowUp')).toBe(false); });
    h.typeaheadOpen = false;
    h.editor.isDestroyed = true;
    view.rerender(composer());
    act(() => { expect(key('ArrowUp')).toBe(false); });
    expect(h.restoreText).not.toHaveBeenCalled();
  });

  it('steps history only once when the handled editor event bubbles to the chrome', async () => {
    h.promptHistory.mockResolvedValue({ entries: ['older', 'newest'].map(text => ({ input: [{ type: 'text', text }] })) });
    render(composer());
    await act(async () => {});
    const event = new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true });
    act(() => {
      expect(h.fieldArgs!.interceptKeyDown(event)).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(h.fieldArgs!.interceptKeyDown(event)).toBe(false);
    });
    expect(h.restoreText).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: 'newest', mentions: [] }]);
  });

  it('restores valid history badges and returns to the unsent rich draft, ignoring malformed and textless entries', async () => {
    h.references = input[0].references; h.text = text;
    h.promptHistory.mockResolvedValue({ entries: [
      {input: [{type: 'text', text: 'older'}]}, {input}, {input: [{type: 'bogus'}]},
      {input: [{type: 'localImage', path: '/tmp/image.png'}]}
    ]});
    render(composer());
    await act(async () => {});
    act(() => { expect(key('ArrowUp')).toBe(true); });
    expect(h.restoreText).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({text, references: input[0].references})]));
    act(() => { expect(key('ArrowUp')).toBe(true); });
    expect(h.restoreText).toHaveBeenLastCalledWith([expect.objectContaining({text: 'older'})]);
    act(() => { key('ArrowDown'); key('ArrowDown'); });
    expect(h.restoreText).toHaveBeenLastCalledWith([{type: 'text', text, mentions: [], references: input[0].references}]);
  });

  it('ignores delayed history from a previous conversation and handles loading failure', async () => {
    let resolve!: (value: {entries: Array<{input: unknown}>}) => void;
    h.promptHistory.mockImplementationOnce(() => new Promise(r => {resolve = r;}));
    const view = render(composer());
    view.rerender(composer({threadId: 't2'}));
    await act(async () => { resolve({entries: [{input}]}); });
    act(() => { expect(key('ArrowUp')).toBe(false); });
    h.promptHistory.mockRejectedValueOnce(new Error('offline'));
    view.rerender(composer({threadId: 't3'}));
    await act(async () => {});
    act(() => { expect(key('ArrowUp')).toBe(false); });
    expect(h.restoreText).not.toHaveBeenCalled();
  });

  it('keeps reference offsets when submitting to an existing or a new thread', async () => {
    h.text = text; h.references = input[0].references;
    const view = render(composer());
    fireEvent.click(screen.getByRole('button', {name: 'Send'}));
    await waitFor(() => expect(h.send).toHaveBeenCalledWith('t1', [expect.objectContaining({text, references: input[0].references})], expect.anything(), expect.anything()));
    view.unmount();
    render(composer({threadId: undefined}));
    fireEvent.click(screen.getByRole('button', {name: 'Send'}));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({input: [expect.objectContaining({text, references: input[0].references})]})));
  });
});

it('can restore the default harness on a new chat after a manual selection', () => {
  h.options.providerSelectionSource = 'choice';
  const view = render(composer({ threadId: undefined }));
  fireEvent.click(screen.getByRole('button', { name: 'Use default harness' }));
  expect(h.options.useDefaultProvider).toHaveBeenCalledOnce();
  view.rerender(composer({ threadId: 'existing' }));
  expect(screen.queryByRole('button', { name: 'Use default harness' })).toBeNull();
});
