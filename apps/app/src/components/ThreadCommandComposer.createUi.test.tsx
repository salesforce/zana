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
vi.mock('../lib/plugin-create-ui.js', () => ({ PLUGIN_CREATE_UI_ENABLED: true }));

const h = vi.hoisted(() => {
  const provider = { id: 'codex', displayName: 'Codex', permissionModes: ['full'], composerActions: ['plan'] };
  return {
    compact: false, nativeDiscovery: false, setPermission: vi.fn(),
    foreignLocation: false,
    locationProps: null as any,
    basicProjectProps: null as any,
    extraProjects: [] as Project[],
    project: { id: 'p1', name: 'Project', path: '/tmp/project' } as Project,
    text: 'Draft',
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
      restoreText: h.restoreText, removeRestoredAttachment: h.removeAttachment, setText: vi.fn(), replacePrompt: vi.fn(), focus: vi.fn(),
      markRestoreFocus: vi.fn(), handleChromeKeyDown: vi.fn(), dropHandlers: {},
      suggestions: [], typeaheadOpen: h.typeaheadOpen, canAttach: false };
  }
}));
vi.mock('./thread/voice/useVoiceInput.js', () => ({ useVoiceInput: (args: typeof h.voiceArgs) => { h.voiceArgs = args; return h.voice; } }));
vi.mock('./thread/voice/waveform.js', () => ({ startWaveform: () => () => undefined }));
vi.mock('../plugins/PluginComposerChrome.js', () => ({ PluginComposerChrome: ({ children, allowCreatePlugin }: { children: ReactNode; allowCreatePlugin?: boolean }) =>
  <div data-testid="plugin-chrome" data-create-plugin={String(allowCreatePlugin ?? true)}>{children}</div> }));
vi.mock('../plugins/PluginComposerSlots.js', () => ({ PluginComposerAdvanced: () => null, PluginComposerMeta: () => null }));
vi.mock('./composer/ComposerPromptField.js', () => ({ ComposerPromptField: () => <div /> }));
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
vi.mock('./ui/PopoverPicklist.js', () => ({ PopoverPicklist: () => null }));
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
    .filter((g) => g.id === 'reasoning' || g.id === 'permission');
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

describe('Create plugin entry with PLUGIN_CREATE_UI_ENABLED', () => {
  it('allows it on the plain new-thread composer', () => {
    render(composer({ threadId: undefined }));
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('true');
  });
  it('hides it in basic mode', () => {
    setBasicUiMode('basic');
    render(composer({ threadId: undefined }));
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('false');
  });
  it('hides it inside a plugin panel', () => {
    render(composer({ threadId: undefined, pluginPanel: { pluginId: 'notes', panel: 'main' } }));
    expect(screen.getByTestId('plugin-chrome').dataset.createPlugin).toBe('false');
  });
});
