import { product } from '../lib/product-client.js';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { X, Trash2, Copy, Pencil, FolderOpen, ChevronRight } from 'lucide-react';
import type { HarnessAdapterDescriptor, HarnessAgentDiscoveryResult, HarnessRoleTarget } from '@zana-ai/zcc-domain/harness-adapter';
import {
  ALWAYS_ALLOWED_MCP_SERVERS,
  ALWAYS_ALLOWED_SKILLS,
  PERSONA_MCP_NAME_MAX,
  PERSONA_MCP_SERVERS_MAX,
  PERSONA_REASONING_LEVELS,
  mcpAllowlistCovers,
  sanitizePersonaMcpServers,
  uninstalledAllowlistSkills,
  type HarnessFamily, type LaunchProfileId, type Persona, type PersonaInput, type PersonaReasoningLevel } from '@zana-ai/zcc-domain/product';
import {
  harnessFamilyOf,
  isCursorProfile,
  profileLabel,
  providerCapabilities,
  providerUiSchema,
  VALID_PROFILES
} from '@zana-ai/zcc-domain/launch-provider';
import { isHiddenProfile, shownProfileId, shownProfileLabel } from '../lib/harness-pickable.js';
import { useUi, useData } from '../store.js';
import { ImprovePromptButton } from './ImprovePromptButton.js';
import { PrecedenceStrip } from './PrecedenceStrip.js';
import { StencilForm } from './ui/Skeleton.js';
import { HarnessOptionSelect } from './HarnessOptionSelect.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { useInstalledSkillNames } from '../lib/use-uninstalled-skills.js';
import { useMcpCatalogue } from '../lib/use-mcp-catalogue.js';
import { AllowlistField, type AllowlistEntryState, type AllowlistSuggestion } from './AllowlistField.js';
import { effectivePersonaRouting } from '../lib/personaRouting.js';
import { fileManagerName } from '../lib/file-manager.js';
import { stableDraftJson } from '../lib/stable-draft-json.js';
import {
  PERSONA_ICON_NAMES,
  personaIconByName,
  personaIcon,
  profileIcon
} from '../lib/profileIcon.js';

/**
 * Persona detail + editor modal. Three modes driven by the persona's source:
 *  - `builtin` → read-only detail with "Fork to edit" (saves a user shadow with
 *    the same id) and "Duplicate" (a new id). Built-ins are never written.
 *  - `user` → fully editable, with Delete (removes the user file).
 *  - project → read-only detail (its file lives in the repo, not the user dir);
 *    "Duplicate to user" lets the operator base a personal copy on it.
 *
 * Saving and deleting both go through `cc.personas.save` / `.delete`, which write
 * to `~/.zcc/personas/` in main (the renderer is untrusted; main validates).
 */

// The base-profile picker offers EVERY launch profile (a resume variant is a
// runtime toggle, not a persona identity, so we drop those two from the list) —
// so a codex/cursor persona is now creatable, not just claude/shell. Labels +
// the canonical set come from the shared single-source-of-truth (Rule 6: no
// profile literals inlined here).
const PROFILES: Array<{ id: LaunchProfileId; label: string }> = VALID_PROFILES.filter(
  (p) => !p.endsWith('-resume')
).map((id) => ({ id, label: profileLabel(id) }));

/** Split a comma/newline-separated tool/dir list into a clean string[]. */
function parseList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Notice shown with the skills field: it is a context filter, never a sandbox. */
export const SKILLS_FILTER_NOTICE =
  'A context filter, not a security boundary. zcc-inbox is always allowed. On Claude CLI sessions, a plugin none of whose skills are listed is switched off whole, including any hooks, tool servers, or agents it ships; a plugin with only some of its skills listed stays on. A persona that lists no skills also drops user-level tool servers on Claude CLI sessions. Enforced for Claude only (CLI and Modern); other agents launch with all skills available and show an inbox notice.';
export const MCP_FILTER_NOTICE =
  'A context filter, not a security boundary: it limits which MCP servers load, to cut startup context and cost. zcc-inbox is always allowed. Tool-level control stays in the Claude tool policy. Remote (SSH) sessions that cannot deliver MCP servers ignore this list.';
export const SKILLS_LEAN_NOTICE =
  "This persona's skills apply even when a Team's lean workers option is on.";

function sourceIsProject(source: Persona['source']): boolean {
  return !!source && typeof source === 'object';
}

function ClaudePersonaOptions({
  allowedTools,
  deniedTools,
  addDirs,
  onAllowedToolsChange,
  onDeniedToolsChange,
  onAddDirsChange,
  disabled = false
}: {
  allowedTools: string;
  deniedTools: string;
  addDirs: string;
  onAllowedToolsChange?: (value: string) => void;
  onDeniedToolsChange?: (value: string) => void;
  onAddDirsChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const editable = !!onAllowedToolsChange && !!onDeniedToolsChange && !!onAddDirsChange;
  const [open, setOpen] = useState(() => editable && !!(allowedTools || deniedTools || addDirs));

  return (
    <div
      className={`opener-list persona-claude-options${disabled ? ' opener-row--off' : ''}`}
      data-testid="persona-claude-options"
    >
      <div className="opener-row">
        <div className="opener-row-head">
          <button
            type="button"
            className="opener-row-expand"
            aria-expanded={open}
            aria-label="Persona settings for Claude Code"
            onClick={() => setOpen((value) => !value)}
            disabled={disabled}
          >
            <ChevronRight
              size={14}
              className={`opener-row-chevron${open ? ' opener-row-chevron--open' : ''}`}
              aria-hidden
            />
          </button>
          <span className="opener-row-glyph" aria-hidden>{profileIcon('claude', 17)}</span>
          <div className="opener-row-text">
            <span className="opener-row-name">Claude Code</span>
            <span className="opener-row-blurb">Persona tool policy and context directories</span>
          </div>
          <span className="opener-row-always">{disabled ? 'Unavailable' : 'Claude only'}</span>
        </div>
        {open ? (
          <div className="opener-row-advanced">
            {editable ? (
              <fieldset disabled={disabled} className="persona-harness-fieldset">
              <>
                <div className="persona-form-row">
                  <div className="scheduler-form-field">
                    <label htmlFor="persona-allowed">Allowed tools</label>
                    <input
                      id="persona-allowed"
                      type="text"
                      value={allowedTools}
                      onChange={(event) => onAllowedToolsChange(event.target.value)}
                      placeholder="Read, Grep, Glob"
                    />
                    <p className="settings-help persona-form-hint">Combined and deduplicated with other levels.</p>
                  </div>
                  <div className="scheduler-form-field">
                    <label htmlFor="persona-denied">Denied tools</label>
                    <input
                      id="persona-denied"
                      type="text"
                      value={deniedTools}
                      onChange={(event) => onDeniedToolsChange(event.target.value)}
                      placeholder="Write, Bash"
                    />
                    <p className="settings-help persona-form-hint">Combined across every level; earlier denials remain effective.</p>
                  </div>
                </div>
                <div className="scheduler-form-field">
                  <label htmlFor="persona-dirs">Extra dirs</label>
                  <input
                    id="persona-dirs"
                    type="text"
                    value={addDirs}
                    onChange={(event) => onAddDirsChange(event.target.value)}
                    placeholder="../sibling-repo"
                  />
                  <p className="settings-help persona-form-hint">Combined with directories from other levels.</p>
                </div>
              </>
              </fieldset>
            ) : (
              <dl className="persona-detail-grid">
                <PersonaField label="Allowed tools" value={allowedTools || 'Not set'} />
                <PersonaField label="Denied tools" value={deniedTools || 'Not set'} />
                <PersonaField label="Extra dirs" value={addDirs || 'Not set'} />
              </dl>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type PersonaRouting = NonNullable<Persona['harnessRouting']>['byAdapter'];

function portableLabel(value: string): string {
  return value
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function PersonaHarnessRoutingFields({
  descriptor,
  routing,
  projectId,
  onChange
}: {
  descriptor: HarnessAdapterDescriptor;
  routing: NonNullable<PersonaRouting[HarnessFamily]>;
  projectId?: string;
  onChange: (patch: Partial<NonNullable<PersonaRouting[HarnessFamily]>>) => void;
}) {
  const targets = descriptor.targets;
  const relationship = targets?.providerModelRelationship;
  const inferredProvider = routing.modelTargetId
    ? targets?.models.find((target) => target.id === routing.modelTargetId)?.provider
    : undefined;
  const selectedProvider = routing.providerTargetId
    ?? inferredProvider
    ?? (relationship === 'fixed-provider' ? targets?.providers?.[0]?.id : '');
  const visibleModels = selectedProvider && relationship !== 'fixed-provider'
    ? (targets?.models ?? []).filter((target) => !target.provider || target.provider === selectedProvider)
    : targets?.models ?? [];
  const codexUi = providerUiSchema('codex');

  const [agentDiscovery, setAgentDiscovery] = useState<HarnessAgentDiscoveryResult | { status: 'loading' }>({ status: 'success', descriptors: [] });
  const dynamicAgentsActive = descriptor.id === 'opencode';
  const roleOptions: readonly HarnessRoleTarget[] = dynamicAgentsActive && agentDiscovery.status === 'success'
    ? agentDiscovery.descriptors.filter((agent) => agent.directLaunchAllowed).map((agent) => ({ id: agent.id, label: agent.label, scope: ['local'] }))
    : dynamicAgentsActive ? [] : targets?.roles ?? [];
  const refreshAgents = () => {
    if (!projectId || !dynamicAgentsActive) return;
    setAgentDiscovery({ status: 'loading' });
    void product.harness.agentDescriptors(projectId, 'opencode', true)
      .then(setAgentDiscovery)
      .catch(() => setAgentDiscovery({ status: 'failure' }));
  };

  useEffect(() => {
    if (!projectId || !dynamicAgentsActive) return;
    setAgentDiscovery({ status: 'loading' });
    let cancelled = false;
    void product.harness.agentDescriptors(projectId, 'opencode').then((result) => {
      if (!cancelled) setAgentDiscovery(result);
    }).catch(() => {
      if (!cancelled) setAgentDiscovery({ status: 'failure' });
    });
    return () => { cancelled = true; };
  }, [projectId, dynamicAgentsActive]);

  return (
    <div className="persona-harness-routing" data-testid="persona-harness-routing">
      {!!targets?.roles.length && !targets.executionStateMapping && (
        <div className="scheduler-form-field">
          <label htmlFor="persona-role-target">{dynamicAgentsActive ? 'Effective OpenCode agent' : 'Native role'}</label>
          {dynamicAgentsActive ? (
            <div className="launch-opencode-role-control">
              <PopoverPicklist
                ariaLabel="Effective OpenCode agent"
                id="persona-role-target"
                value={roleOptions.some(target => target.id === routing.roleTargetId) ? (routing.roleTargetId ?? '') : ''}
                disabled={!projectId || agentDiscovery.status === 'loading' || agentDiscovery.status === 'failure'}
                onChange={next => onChange({ roleTargetId: next || undefined })}
                options={[
                  { value: '', label: agentDiscovery.status === 'loading' ? 'Loading agents…' : 'Use harness default' },
                  ...roleOptions.map(target => ({ value: target.id, label: target.label }))
                ]}
              />
              <button type="button" className="launch-advanced-toggle" onClick={refreshAgents} disabled={!projectId || agentDiscovery.status === 'loading'}>↻</button>
            </div>
          ) : (
            <>
              <input id="persona-role-target" list={`persona-role-targets-${descriptor.id}`} value={routing.roleTargetId ?? ''} onChange={(event) => onChange({ roleTargetId: event.target.value || undefined })} placeholder="Use harness default" />
              <datalist id={`persona-role-targets-${descriptor.id}`}>{roleOptions.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}</datalist>
            </>
          )}
        </div>
      )}
      {!!targets?.providers?.length && (
        <div className="scheduler-form-field">
          <label htmlFor="persona-provider-target">Provider</label>
          <PopoverPicklist
            id="persona-provider-target"
            value={selectedProvider ?? ''}
            ariaLabel="Provider"
            searchable={false}
            disabled={relationship === 'fixed-provider'}
            onChange={(providerId) => {
              const providerTargetId = providerId || undefined;
              const currentModel = targets.models.find((target) => target.id === routing.modelTargetId);
              onChange({
                providerTargetId,
                ...(!providerTargetId || (currentModel && currentModel.provider !== providerTargetId)
                  ? { modelTargetId: undefined }
                  : {})
              });
            }}
            options={[
              ...(relationship !== 'fixed-provider' ? [{ value: '', label: 'Use project/global default' }] : []),
              ...targets.providers.map((provider) => ({ value: provider.id, label: provider.label }))
            ]}
          />
        </div>
      )}
      {!!targets?.models.length && (
        <div className="scheduler-form-field">
          <label htmlFor="persona-model-target">Model</label>
          <PopoverPicklist
            id="persona-model-target"
            value={routing.modelTargetId ?? ''}
            ariaLabel="Model"
            onChange={(modelTargetId) => onChange({ modelTargetId: modelTargetId || undefined })}
            options={[
              { value: '', label: 'Use project/global default' },
              ...visibleModels.map((target) => ({
                value: target.id,
                label: `${target.label}${target.level ? ` [${portableLabel(target.level)}]` : ''}`
              }))
            ]}
          />
        </div>
      )}
      {targets?.executionStateMapping && descriptor.id !== 'codex' && (
        <div className="scheduler-form-field">
          <label htmlFor="persona-execution-target">Execution state</label>
          <PopoverPicklist
            id="persona-execution-target"
            value={routing.executionState ?? ''}
            ariaLabel="Execution state"
            searchable={false}
            onChange={(executionState) => onChange({
              executionState: (executionState || undefined) as NonNullable<typeof routing.executionState> | undefined
            })}
            options={[
              { value: '', label: 'Use project/global default' },
              ...Object.entries(targets.executionStateMapping).map(([state, native]) => ({
                value: state,
                label: `${native} [${portableLabel(state)}]`
              }))
            ]}
          />
        </div>
      )}
      {descriptor.id === 'codex' && (
        <div className="persona-form-row">
          <div className="scheduler-form-field">
            <label htmlFor="persona-codex-sandbox">Sandbox policy</label>
            <HarnessOptionSelect
              id="persona-codex-sandbox"
              options={codexUi.sandboxes}
              value={routing.compatibility?.codexSandbox ?? ''}
              onChange={(value) => onChange({
                compatibility: { ...routing.compatibility, codexSandbox: value || undefined }
              })}
              sentinel={{ id: '', label: 'Use project/global default' }}
              dropDefaultId
            />
          </div>
          <div className="scheduler-form-field">
            <label htmlFor="persona-codex-approval">Approval policy</label>
            <HarnessOptionSelect
              id="persona-codex-approval"
              options={codexUi.approvals}
              value={routing.compatibility?.codexApproval ?? ''}
              onChange={(value) => onChange({
                compatibility: { ...routing.compatibility, codexApproval: value || undefined }
              })}
              sentinel={{ id: '', label: 'Use project/global default' }}
              dropDefaultId
            />
          </div>
        </div>
      )}
      {!targets?.models.length && !targets?.executionStateMapping && descriptor.id !== 'codex' && (
        <p className="settings-help">No Persona-specific routing settings are available for this harness.</p>
      )}
      <p className="settings-help persona-form-hint">
        Native {descriptor.label} overrides. Blank values inherit Project and Global settings.
        {targets?.roles.length && targets.executionStateMapping
          ? ' Execution state selects the compatible native role policy.'
          : ''}
      </p>
    </div>
  );
}

export function PersonaEditor({
  persona,
  mode: initialMode,
  projectId,
  onClose
}: {
  /** The persona to view/edit, or null for a brand-new one. */
  persona: Persona | null;
  /** 'view' opens read-only (builtins/project); 'edit' opens the form. */
  mode: 'view' | 'edit';
  /** Registered project used only for main-authorized dynamic native agent discovery. */
  projectId?: string;
  onClose: () => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const ref = useRef<HTMLDivElement | null>(null);
  const dirtyRef = useRef(false);
  const renderKey = `${mode}:${persona?.id ?? 'new'}`;
  const requestClose = (bypassDirty = false) => {
    if (!bypassDirty && dirtyRef.current && !window.confirm('Discard unsaved changes?')) return;
    onClose();
  };
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // An open typeahead list consumes Escape (closes itself) instead of the dialog.
    if ((event.target as HTMLElement | null)?.getAttribute?.('aria-expanded') === 'true') return;
    event.stopPropagation();
    requestClose();
  });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.addEventListener('keydown', onEscape);
    node.focus();
    return () => node.removeEventListener('keydown', onEscape);
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && requestClose()}>
      <div
        ref={ref}
        className="modal persona-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={persona ? persona.name : 'New persona'}
        tabIndex={-1}
      >
        {mode === 'view' && persona ? (
          <PersonaDetail
            key={renderKey}
            persona={persona}
            onClose={() => requestClose()}
            onEdit={() => setMode('edit')}
          />
        ) : (
          <PersonaForm
            key={renderKey}
            persona={persona}
            projectId={projectId}
            onClose={requestClose}
            onDirtyChange={(dirty) => { dirtyRef.current = dirty; }}
          />
        )}
      </div>
    </div>
  );
}

/** Read-only detail view for builtins / project personas. */
function PersonaDetail({
  persona,
  onClose,
  onEdit
}: {
  persona: Persona;
  onClose: () => void;
  onEdit: () => void;
}) {
  const isProject = sourceIsProject(persona.source);
  const isBuiltin = persona.source === 'builtin';
  const [descriptors, setDescriptors] = useState<HarnessAdapterDescriptor[]>([]);
  useEffect(() => {
    let cancelled = false;
    product.harness.descriptors()
      .then((value) => { if (!cancelled) setDescriptors(value); })
      .catch(() => { if (!cancelled) setDescriptors([]); });
    return () => { cancelled = true; };
  }, []);

  return (
    <>
      <header className="modal-header">
        <h3>
          <span className="persona-detail-icon" aria-hidden>
            {personaIcon(persona, 16)}
          </span>
          {persona.name}
        </h3>
        <button className="icon-button" onClick={() => onClose()} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      <div className="modal-body persona-detail-body">
        {persona.description && <p className="persona-detail-desc">{persona.description}</p>}
        <div className="persona-precedence">
          <PrecedenceStrip settingKey="harness.target" />
        </div>
        <dl className="persona-detail-grid">
          <PersonaField label="Harness profile" value={persona.baseProfile ? shownProfileLabel(persona.baseProfile, descriptors) : 'Use launch harness (neutral)'} />
          {persona.modelLevel && (
            <PersonaField label="Model level" value={persona.modelLevel} />
          )}
          {persona.reasoningLevel && (
            <PersonaField label="Reasoning effort" value={REASONING_LEVEL_LABELS[persona.reasoningLevel]} />
          )}
          {persona.executionState && (
            <PersonaField label="Execution state" value={persona.executionState} />
          )}
          {persona.microVmImage ? (
            <PersonaField label="microVM image" value={persona.microVmImage} />
          ) : null}
        </dl>
        {persona.appendSystemPrompt && (
          <div className="persona-detail-block">
            <span className="persona-detail-label">System prompt</span>
            <pre className="persona-detail-pre">{persona.appendSystemPrompt}</pre>
          </div>
        )}
        {persona.initialPrompt && (
          <div className="persona-detail-block">
            <span className="persona-detail-label">Opening prompt</span>
            <pre className="persona-detail-pre">{persona.initialPrompt}</pre>
          </div>
        )}
        {persona.skills !== undefined && (
          <div className="persona-detail-block" data-testid="persona-skills-detail">
            <span className="persona-detail-label">Skills</span>
            <p className="persona-detail-desc">
              {persona.skills.length ? persona.skills.join(', ') : 'No skills beyond zcc-inbox'}
            </p>
            <p className="settings-help persona-form-hint">{SKILLS_FILTER_NOTICE}</p>
          </div>
        )}
        {persona.mcpServers !== undefined && (
          <div className="persona-detail-block" data-testid="persona-mcp-detail">
            <span className="persona-detail-label">MCP servers</span>
            <p className="persona-detail-desc">
              {persona.mcpServers.length ? persona.mcpServers.join(', ') : 'No MCP servers beyond zcc-inbox'}
            </p>
            <p className="settings-help persona-form-hint">{MCP_FILTER_NOTICE}</p>
          </div>
        )}
        {(persona.allowedTools?.length || persona.deniedTools?.length || persona.addDirs?.length) ? (
          <ClaudePersonaOptions
            allowedTools={persona.allowedTools?.join(', ') ?? ''}
            deniedTools={persona.deniedTools?.join(', ') ?? ''}
            addDirs={persona.addDirs?.join(', ') ?? ''}
          />
        ) : null}
      </div>
      <footer className="modal-footer">
        {isProject ? (
          <span className="persona-detail-note">
            Project persona — edit its file in the repo. Use Duplicate to make a personal copy.
          </span>
        ) : isBuiltin ? (
          <span className="persona-detail-note">
            Built-in — editing saves a personal override you can reset anytime.
          </span>
        ) : null}
        <button className="btn primary" onClick={onEdit}>
          {isProject ? (
            <>
              <Copy size={14} /> Duplicate to user
            </>
          ) : isBuiltin ? (
            <>
              <Pencil size={14} /> Edit override
            </>
          ) : (
            <>
              <Pencil size={14} /> Edit
            </>
          )}
        </button>
      </footer>
    </>
  );
}

function PersonaField({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="persona-detail-label">{label}</dt>
      <dd className="persona-detail-value">{value}</dd>
    </>
  );
}

/** Picker labels; typed as a Record so adding a level to the tuple fails typecheck here. */
const REASONING_LEVEL_LABELS: Record<PersonaReasoningLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra-high',
  max: 'Max'
};

/** MCP-specific inline warnings and the one-line effective result. All advisory: none blocks a save. */
function McpFieldWarnings({
  restricted,
  entries,
  entryState,
  catalogue,
  harnessLabel,
  legacy
}: {
  restricted: boolean;
  entries: string[];
  entryState: (entry: string) => AllowlistEntryState;
  catalogue: ReturnType<typeof useMcpCatalogue>;
  harnessLabel?: string;
  legacy: boolean;
}) {
  const states = entries.map((entry) => ({ entry, state: entryState(entry) }));
  const missing = states.filter((s) => s.state.kind === 'missing').map((s) => s.entry);
  const unavailable = states.filter((s) => s.state.kind === 'unavailable');
  const signIn = states.filter((s) => s.state.kind === 'info');
  const ambiguous = states.filter((s) => s.state.kind === 'ambiguous');
  let effective: string;
  if (!restricted) effective = 'Unrestricted: every user, project and plugin server loads.';
  else if (harnessLabel) effective = `No effect on ${harnessLabel}.`;
  else if (catalogue.status === 'ready') {
    const loaded = new Set<string>();
    for (const entry of entries) for (const s of catalogue.servers) if (mcpAllowlistCovers(entry, s)) loaded.add(s.key);
    effective = `Restricted: ${loaded.size} of ${catalogue.servers.length} known servers, plus zcc-inbox.`;
  } else effective = `Restricted to ${entries.length} named ${entries.length === 1 ? 'server' : 'servers'}, plus zcc-inbox.`;
  return (
    <>
      <p className="settings-help persona-form-hint" data-testid="persona-mcp-effective">{effective}</p>
      {restricted && harnessLabel && (
        <p className="settings-help persona-form-hint allowlist-warn" role="status" data-testid="persona-mcp-harness-note">
          {harnessLabel} cannot take MCP servers from Zana, so this list is ignored there. It still applies on harnesses that support MCP.
        </p>
      )}
      {restricted && legacy && (
        <p className="settings-help persona-form-hint allowlist-warn" role="status" data-testid="persona-mcp-legacy-warning">
          This persona has a saved MCP list. It now means <em>only</em> these servers (plus zcc-inbox); older versions added them to the defaults. Review the list, then save.
        </p>
      )}
      {restricted && missing.length > 0 && (
        <p className="settings-help persona-form-hint allowlist-warn" role="status" data-testid="persona-mcp-missing-warning">
          Not installed: {missing.join(', ')}. You can still save; launches will warn until they are installed.
        </p>
      )}
      {restricted && unavailable.map(({ entry }) => (
        <p key={entry} className="settings-help persona-form-hint allowlist-warn" role="status" data-testid="persona-mcp-unavailable-warning">
          {entry} cannot be loaded in restricted sessions. You can still save.
        </p>
      ))}
      {restricted && signIn.map(({ entry }) => (
        <p key={entry} className="settings-help persona-form-hint allowlist-info" role="status" data-testid="persona-mcp-signin-note">
          {entry} starts without sign-in in restricted sessions (credentials are not copied). Sign in through your harness.
        </p>
      ))}
      {restricted && ambiguous.map(({ entry, state }) => (
        <p key={entry} className="settings-help persona-form-hint allowlist-warn" role="status" data-testid="persona-mcp-ambiguous-warning">
          &quot;{entry}&quot; matches {state.kind === 'ambiguous' ? state.matches.length : 0} sources ({state.kind === 'ambiguous' ? state.matches.join(', ') : ''}). All of them load. Use a pinned name (plugin:id:name) to pick one.
        </p>
      ))}
    </>
  );
}

/** The create/edit form. */
function PersonaForm({
  persona,
  projectId,
  onClose,
  onDirtyChange
}: {
  persona: Persona | null;
  projectId?: string;
  onClose: (bypassDirty?: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const pushToast = useUi((s) => s.pushToast);

  // A project persona opened for "edit" becomes a NEW user persona (we never
  // write back into the repo), so we drop its id to force a fresh slug.
  const isProjectSource = sourceIsProject(persona?.source);
  const editingExisting = !!persona && !isProjectSource;
  const keepsId = editingExisting; // user OR builtin shadow keeps the id

  const [name, setName] = useState(persona?.name ?? '');
  const [icon, setIcon] = useState(persona?.icon ?? '');
  const [description, setDescription] = useState(persona?.description ?? '');
  const [baseProfile, setBaseProfile] = useState<LaunchProfileId | ''>(persona?.baseProfile ?? '');
  const [modelLevel, setModelLevel] = useState<string>(persona?.modelLevel ?? 'default');
  const [reasoningLevel, setReasoningLevel] = useState<string>(persona?.reasoningLevel ?? 'default');
  const showReasoning = baseProfile === '' || harnessFamilyOf(baseProfile) !== null;
  const [executionState, setExecutionState] = useState<string>(persona?.executionState ?? 'default');
  const [descriptors, setDescriptors] = useState<HarnessAdapterDescriptor[]>([]);
  const [harnessRouting, setHarnessRouting] = useState<PersonaRouting>(
    () => effectivePersonaRouting(persona)
  );
  const [appendSystemPrompt, setAppendSystemPrompt] = useState(persona?.appendSystemPrompt ?? '');
  const [initialPrompt, setInitialPrompt] = useState(persona?.initialPrompt ?? '');
  const [allowedTools, setAllowedTools] = useState((persona?.allowedTools ?? []).join(', '));
  const [deniedTools, setDeniedTools] = useState((persona?.deniedTools ?? []).join(', '));
  const [addDirs, setAddDirs] = useState((persona?.addDirs ?? []).join(', '));
  const [microVmImage, setMicroVmImage] = useState(persona?.microVmImage ?? '');
  // Unset (unrestricted) and an empty list (no skills beyond zcc-inbox) are different states.
  const [restrictSkills, setRestrictSkills] = useState(persona?.skills !== undefined);
  const [skills, setSkills] = useState<string[]>(persona?.skills ?? []);
  // Same tri-state for MCP servers: absent = unrestricted, [] = zcc-inbox only, list = exactly those.
  const [restrictMcp, setRestrictMcp] = useState(persona?.mcpServers !== undefined);
  const [mcpServers, setMcpServers] = useState<string[]>(persona?.mcpServers ?? []);
  const [saving, setSaving] = useState(false);

  // The microVM image field is only meaningful when the (experimental) microVM
  // isolation env is enabled; hide it otherwise so the form doesn't advertise an
  // off feature. Unlike launcher capability facets, the image applies to any
  // base profile (it selects WHERE the agent runs, not launcher argv), so it is
  // harness profile. Main re-authorizes it against the closed image allowlist at
  // spawn (Rule 1), so a stale value is rejected, not honored.
  const microVmEnabled = useData((s) => s.microVmEnabled);
  const installedSkills = useInstalledSkillNames(restrictSkills, projectId);
  const missingSkills = useMemo(
    () => (restrictSkills ? uninstalledAllowlistSkills(skills, installedSkills) : []),
    [restrictSkills, skills, installedSkills]
  );
  const skillSuggestions = useMemo<AllowlistSuggestion[]>(
    () => (installedSkills ?? []).map((value) => ({ value })),
    [installedSkills]
  );
  const mcpCatalogue = useMcpCatalogue(restrictMcp);
  const mcpSuggestions = useMemo<AllowlistSuggestion[]>(() => {
    if (mcpCatalogue.status !== 'ready') return [];
    return mcpCatalogue.servers.map((s) => ({
      value: s.key,
      hint: s.available ? s.source
        : s.reason === 'credentials-stripped' ? `${s.source}, signs in separately`
        : `${s.source}, not loadable when restricted`
    }));
  }, [mcpCatalogue]);
  const mcpEntryState = (entry: string): AllowlistEntryState => {
    if (mcpCatalogue.status !== 'ready' || (ALWAYS_ALLOWED_MCP_SERVERS as readonly string[]).includes(entry)) return { kind: 'ok' };
    const matches = mcpCatalogue.servers.filter((s) => mcpAllowlistCovers(entry, s));
    if (matches.length === 0) return { kind: 'missing' };
    if (matches.every((s) => !s.available)) {
      // Credentials are dropped from the restricted copy but the server still starts; auth is harness-owned.
      if (matches.every((s) => s.reason === 'credentials-stripped')) {
        return { kind: 'info', label: 'Starts without sign-in in restricted sessions' };
      }
      return { kind: 'unavailable', reason: matches[0]?.reason, label: 'Cannot be loaded in restricted sessions' };
    }
    if (matches.length > 1 && !/^(plugin|ext):/.test(entry)) return { kind: 'ambiguous', matches: matches.map((s) => s.key) };
    return { kind: 'ok' };
  };

  useEffect(() => {
    let cancelled = false;
    product.harness.descriptors()
      .then((value) => { if (!cancelled) setDescriptors(value); })
      .catch(() => { if (!cancelled) setDescriptors([]); });
    return () => { cancelled = true; };
  }, []);

  // One product behind two entries shows once; a saved profile naming the hidden one still launches as saved.
  const personaProfileOptions = PROFILES.flatMap((item) => (
    isHiddenProfile(item.id, descriptors) ? [] : [{ value: item.id, label: shownProfileLabel(item.id, descriptors) }]
  ));
  const selectedFamily = baseProfile ? harnessFamilyOf(baseProfile) : null;
  const selectedDescriptor = selectedFamily
    ? descriptors.find((descriptor) => descriptor.id === selectedFamily)
    : undefined;
  const selectedRouting = selectedFamily ? harnessRouting[selectedFamily] ?? {} : {};
  const claudeOptionsDisabled = !!selectedFamily && selectedFamily !== 'claude';

  const updateSelectedRouting = (
    patch: Partial<NonNullable<PersonaRouting[HarnessFamily]>>
  ) => {
    if (!selectedFamily) return;
    setHarnessRouting((current) => {
      const nextEntry = { ...(current[selectedFamily] ?? {}), ...patch };
      if (nextEntry.compatibility) {
        const compatibility = Object.fromEntries(
          Object.entries(nextEntry.compatibility).filter(([, value]) => value !== undefined)
        );
        nextEntry.compatibility = Object.keys(compatibility).length ? compatibility : undefined;
      }
      for (const key of Object.keys(nextEntry) as Array<keyof typeof nextEntry>) {
        if (nextEntry[key] === undefined) delete nextEntry[key];
      }
      const next = { ...current };
      if (Object.keys(nextEntry).length) next[selectedFamily] = nextEntry;
      else delete next[selectedFamily];
      return next;
    });
  };

  // D7: a non-agent harness (shell) takes no MCP servers from Zana, so the list is ignored there.
  const mcpIgnoredBy = baseProfile && !providerCapabilities(baseProfile).isAgent ? profileLabel(baseProfile) : undefined;
  // D1: a stored explicit value predates the allowlist meaning; flag it until the user changes it.
  const legacyMcp = persona?.mcpServers !== undefined && restrictMcp
    && mcpServers.length === persona.mcpServers.length && mcpServers.every((m, i) => m === persona.mcpServers![i]);

  const draftInput = (): PersonaInput => ({
    name: name.trim(),
    icon: icon || undefined,
    description: description.trim() || undefined,
    baseProfile: baseProfile || undefined,
    modelLevel: !baseProfile && modelLevel !== 'default' ? modelLevel as any : undefined,
    // Reasoning effort is saved for a neutral persona or one pinned to an agent
    // harness (each maps it to its own setting); a shell persona drops it.
    // 'default' clears it.
    reasoningLevel: showReasoning && reasoningLevel !== 'default' ? (reasoningLevel as PersonaReasoningLevel) : undefined,
    executionState: !baseProfile && executionState !== 'default' ? executionState as any : undefined,
    // Structured controls replace legacy routing fields. Keeping old values
    // here makes a profile change silently route through hidden stale state.
    model: undefined,
    permissionMode: undefined,
    codexSandbox: undefined,
    codexApproval: undefined,
    // Portable model level is the persona model contract. Exact harness targets
    // belong to launch/project settings, not a reusable persona.
    harnessRouting: Object.keys(harnessRouting).length
      ? { schemaVersion: 1, byAdapter: harnessRouting }
      : undefined,
    appendSystemPrompt: appendSystemPrompt.trim() || undefined,
    initialPrompt: initialPrompt.trim() || undefined,
    allowedTools: parseList(allowedTools),
    deniedTools: parseList(deniedTools),
    addDirs: parseList(addDirs),
    // Portable persona capabilities remain stored even when a selected harness
    // cannot express them. Existing MCP references are legacy Claude-local data:
    // preserve them on edit, but do not advertise an inert free-text control.
    mcpServers: restrictMcp ? mcpServers : undefined,
    skills: restrictSkills ? skills : undefined,
    // Persist the microVM image only while the feature is enabled AND a value
    // is set; base-profile-agnostic (applies in the microVM env for any CLI).
    microVmImage: microVmEnabled && microVmImage.trim() ? microVmImage.trim() : undefined
  });
  const baselineRef = useRef<string | null>(null);
  // Compare raw controls too: hidden values are still unsaved edits and must not disappear.
  const draftJson = stableDraftJson({
    name,
    icon,
    description,
    baseProfile,
    modelLevel,
    reasoningLevel,
    executionState,
    harnessRouting,
    appendSystemPrompt,
    initialPrompt,
    allowedTools,
    deniedTools,
    addDirs,
    microVmImage,
    restrictSkills,
    skills,
    restrictMcp,
    mcpServers
  });
  if (baselineRef.current === null) baselineRef.current = draftJson;
  const dirty = baselineRef.current !== draftJson;

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const canSave = name.trim().length > 0 && !saving;
  const isBuiltinOverride = !!persona?.id.startsWith('builtin:');

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const input = draftInput();
    if (keepsId && persona) input.id = persona.id;

    const result = await savePersona(input, (value) => product.personas.save(value));
    if (!result.ok) {
      pushToast(`Save failed: ${result.message}`, 'error');
      setSaving(false);
      return;
    }
    pushToast(`Saved persona “${result.value.name}”`, 'info');
    onClose(true);
  };

  const remove = async () => {
    if (!persona) return;
    if (dirty && !window.confirm(
      isBuiltinOverride
        ? 'Discard unsaved changes and reset to the built-in default?'
        : 'Discard unsaved changes and delete this persona?'
    )) return;
    const result = await product.personas.delete(persona.id);
    if (!result.ok) {
      pushToast(`Delete failed: ${result.message}`, 'error');
      return;
    }
    pushToast(
      isBuiltinOverride
        ? `Reset “${persona.name}” to the built-in default`
        : `Deleted persona “${persona.name}”`,
      'info'
    );
    onClose(true);
  };

  const isUserPersona = persona?.source === 'user';
  const title = !persona
    ? 'New persona'
    : isProjectSource
      ? `Duplicate ${persona.name}`
      : isBuiltinOverride
        ? `Override ${persona.name}`
        : `Edit ${persona.name}`;

  return (
    <>
      <header className="modal-header">
        <h3>{title}</h3>
        <button className="icon-button" onClick={() => onClose()} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      <div className="modal-body persona-form-body">
        <div className="scheduler-form-field">
          <label htmlFor="persona-name">Name</label>
          <input
            id="persona-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            placeholder="e.g. Backend Engineer"
          />
        </div>

        <div className="scheduler-form-field">
          <label>Icon</label>
          <div className="scheduler-icon-picker">
            {PERSONA_ICON_NAMES.map((nm) => (
              <button
                key={nm}
                type="button"
                className={`scheduler-icon-swatch ${icon === nm ? 'is-active' : ''}`}
                onClick={() => setIcon(icon === nm ? '' : nm)}
                aria-label={`Icon ${nm}`}
                title={nm}
              >
                {personaIconByName(nm)}
              </button>
            ))}
          </div>
        </div>

        <div className="scheduler-form-field">
          <label htmlFor="persona-desc">Description</label>
          <input
            id="persona-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="One line shown in the catalogue and pickers"
          />
        </div>

        <div className="persona-precedence">
          <PrecedenceStrip settingKey="harness.target" />
        </div>
        <div className={`persona-routing-grid persona-routing-grid--${baseProfile ? 'pinned' : 'neutral'}`}>
          <div className="scheduler-form-field">
            <label htmlFor="persona-profile">Harness profile</label>
            <PopoverPicklist
              id="persona-profile"
              value={baseProfile ? shownProfileId(baseProfile, descriptors) : baseProfile}
              ariaLabel="Harness profile"
              searchable={false}
              onChange={(profile) => setBaseProfile(profile as LaunchProfileId | '')}
              options={[
                { value: '', label: 'Use launch harness (neutral)' },
                ...personaProfileOptions
              ]}
            />
          </div>


        {!baseProfile ? (
          <div className="persona-portable-routing" data-testid="persona-portable-routing">
              <div className="scheduler-form-field">
                <label htmlFor="persona-model-level">Model level</label>
                <PopoverPicklist
                  id="persona-model-level"
                  value={modelLevel}
                  ariaLabel="Model level"
                  searchable={false}
                  onChange={setModelLevel}
                  options={[
                    { value: 'default', label: 'Use harness default (unset)' },
                    { value: 'low', label: 'Low (speed/cost sensitive)' },
                    { value: 'medium', label: 'Medium (balanced normal)' },
                    { value: 'high', label: 'High (frontier reasoning)' },
                    { value: 'extra-high', label: 'Extra-high (deep reasoning)' }
                  ]}
                />
              </div>
              <div className="scheduler-form-field">
                <label htmlFor="persona-execution-state">Execution state</label>
                <PopoverPicklist
                  id="persona-execution-state"
                  value={executionState}
                  ariaLabel="Execution state"
                  searchable={false}
                  onChange={setExecutionState}
                  options={[
                    { value: 'default', label: 'Use harness default (unset)' },
                    { value: 'plan', label: 'Plan (planning only)' },
                    { value: 'interactive', label: 'Interactive (human-in-loop)' },
                    { value: 'accept-edits', label: 'Accept Edits (auto-approve edits)' },
                    { value: 'autonomous', label: 'Autonomous (fully auto)' }
                  ]}
                />
              </div>
          </div>
        ) : selectedDescriptor ? (
          <PersonaHarnessRoutingFields
            descriptor={selectedDescriptor}
            routing={selectedRouting}
            projectId={projectId}
            onChange={updateSelectedRouting}
          />
        ) : (
          <StencilForm label={`Loading ${profileLabel(baseProfile as LaunchProfileId)} settings`} />
        )}
        </div>

        {baseProfile && isCursorProfile(baseProfile) && baseProfile !== 'cursor-yolo' && (
          <p className="settings-help persona-form-hint persona-form-hint--warning" role="status" data-testid="persona-cursor-seat-hint">
            <strong>Cannot run as a Squad seat.</strong> {shownProfileLabel(baseProfile, descriptors)} asks for approval on every tool call, so it cannot run unattended. A Squad launch with this persona is refused. Choose {shownProfileLabel('cursor-yolo', descriptors)} to use it in a Squad.
          </p>
        )}

        {showReasoning && (
          <div className="scheduler-form-field">
            <label htmlFor="persona-reasoning-effort">Reasoning effort</label>
            <PopoverPicklist
              id="persona-reasoning-effort"
              value={reasoningLevel}
              ariaLabel="Reasoning effort"
              searchable={false}
              onChange={setReasoningLevel}
              options={[
                { value: 'default', label: 'Use harness default (unset)' },
                ...PERSONA_REASONING_LEVELS.map((level) => ({ value: level, label: REASONING_LEVEL_LABELS[level] }))
              ]}
            />
            <p className="settings-help persona-form-hint">Sets how hard the agent thinks. Claude, Codex, PI and Grok take it at launch; in a Squad, OpenCode and Cursor use their closest level. Agents with no reasoning setting ignore it.</p>
          </div>
        )}

        {!baseProfile && (
          <p className="settings-help persona-form-hint">
            Harness-neutral persona: base profile, model level, and execution state follow the selected harness at launch. Facets like system prompts, allowed tools, etc., are applied where supported by the launcher adapter.
          </p>
        )}

        <>
            <div className="scheduler-form-field">
              <label htmlFor="persona-system">System prompt (appended)</label>
              <textarea
                id="persona-system"
                value={appendSystemPrompt}
                onChange={(e) => setAppendSystemPrompt(e.target.value)}
                rows={5}
                placeholder="You are a…"
              />
              <ImprovePromptButton value={appendSystemPrompt} onChange={setAppendSystemPrompt} />
              <p className="settings-help persona-form-hint">Additive: appended after Global and Project prompt text, and before Agent prompt text.</p>
            </div>
            <div className="scheduler-form-field">
              <label htmlFor="persona-opening">Opening prompt</label>
              <textarea
                id="persona-opening"
                value={initialPrompt}
                onChange={(e) => setInitialPrompt(e.target.value)}
                rows={2}
                placeholder="Written to the session after it starts"
              />
              <ImprovePromptButton value={initialPrompt} onChange={setInitialPrompt} />
            </div>
            <AllowlistField
              testId="persona-skills-field"
              checkboxId="persona-restrict-skills"
              title="Restrict skills"
              restricted={restrictSkills}
              onRestrictedChange={setRestrictSkills}
              entries={skills}
              onEntriesChange={setSkills}
              inputLabel="Add allowed skill"
              commaTextLabel="Allowed skills"
              placeholder="Type a skill name, plugin:skill or :name"
              suggestions={skillSuggestions}
              alwaysAllowed={ALWAYS_ALLOWED_SKILLS}
              entryState={(entry) => (missingSkills.includes(entry) ? { kind: 'missing' } : { kind: 'ok' })}
              exactHint="Exactly these skills load, plus always-allowed ones."
              emptyHint="Empty list: no skills load except always-allowed ones."
            >
              {missingSkills.length > 0 && (
                <p className="settings-help persona-form-hint" role="status" data-testid="persona-skills-uninstalled-warning">
                  Not installed: {missingSkills.join(', ')}. You can still save; launches will warn until they are installed.
                </p>
              )}
              <p className="settings-help persona-form-hint">{SKILLS_FILTER_NOTICE}</p>
              <p className="settings-help persona-form-hint" data-testid="persona-skills-lean-notice">{SKILLS_LEAN_NOTICE}</p>
              {persona?.source === 'builtin' && persona.skills !== undefined && (
                <p className="settings-help persona-form-hint">
                  This built-in is restricted by default. Duplicate it and edit the copy to change that; a copy always wins.
                </p>
              )}
            </AllowlistField>
            <AllowlistField
              testId="persona-mcp-field"
              checkboxId="persona-restrict-mcp"
              title="Restrict MCP servers"
              restricted={restrictMcp}
              onRestrictedChange={setRestrictMcp}
              entries={mcpServers}
              onEntriesChange={setMcpServers}
              inputLabel="Allowed MCP servers"
              placeholder="Type a server name, or plugin:id:name to pin a source"
              suggestions={mcpSuggestions}
              suggestionsStatus={mcpCatalogue.status === 'ready' ? 'ready' : mcpCatalogue.status === 'unavailable' ? 'unavailable' : 'loading'}
              alwaysAllowed={ALWAYS_ALLOWED_MCP_SERVERS}
              entryState={mcpEntryState}
              maxEntries={PERSONA_MCP_SERVERS_MAX}
              validateEntry={(entry) => (sanitizePersonaMcpServers([entry]) === null
                ? `"${entry}" is not a valid server name: no wildcards or control characters, at most ${PERSONA_MCP_NAME_MAX} characters.`
                : undefined)}
              exactHint="Exactly these servers load, plus zcc-inbox."
              emptyHint="Empty list: no servers load except zcc-inbox."
            >
              <McpFieldWarnings
                restricted={restrictMcp}
                entries={mcpServers}
                entryState={mcpEntryState}
                catalogue={mcpCatalogue}
                harnessLabel={mcpIgnoredBy}
                legacy={legacyMcp}
              />
              <p className="settings-help persona-form-hint">{MCP_FILTER_NOTICE}</p>
              {persona?.source === 'builtin' && persona.mcpServers !== undefined && (
                <p className="settings-help persona-form-hint">
                  This built-in is restricted by default. Duplicate it and edit the copy to change that; a copy always wins.
                </p>
              )}
            </AllowlistField>
            {/* Claude owns these facets today. Promote a facet to the portable
                section only after another adapter implements it. */}
            <ClaudePersonaOptions
              allowedTools={allowedTools}
              deniedTools={deniedTools}
              addDirs={addDirs}
              onAllowedToolsChange={setAllowedTools}
              onDeniedToolsChange={setDeniedTools}
              onAddDirsChange={setAddDirs}
              disabled={claudeOptionsDisabled}
            />
          </>
        {microVmEnabled && (
          <div className="scheduler-form-field">
            <label htmlFor="persona-microvm-image">microVM image</label>
            <input
              id="persona-microvm-image"
              type="text"
              value={microVmImage}
              onChange={(e) => setMicroVmImage(e.target.value)}
              placeholder="node, python, alpine, ubuntu…"
            />
            <p className="settings-help persona-form-hint">
              Default OCI image when this persona launches in the microVM
              environment. Must be an allowlisted image; an explicit launcher
              choice overrides it. Ignored outside microVM.
            </p>
          </div>
        )}
        <p className="settings-help persona-form-hint">
          Tools and dirs are comma- or newline-separated. Saved to{' '}
          <code>~/.zcc/personas</code>.
        </p>
      </div>
      <footer className="modal-footer persona-form-footer">
        {(isUserPersona || persona?.source === 'builtin') && persona ? (
          <button
            className="btn danger persona-form-delete"
            onClick={remove}
            title={
              isBuiltinOverride
                ? 'Reset to the built-in default'
                : 'Delete this persona'
            }
          >
            <Trash2 size={14} /> {isBuiltinOverride ? 'Reset' : 'Delete'}
          </button>
        ) : null}
        <button className="btn" onClick={() => onClose()}>
          Cancel
        </button>
        <button className="btn primary" onClick={save} disabled={!canSave}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </footer>
    </>
  );
}

export async function savePersona(
  input: PersonaInput,
  save: (value: PersonaInput) => Promise<{ ok: true; value: Persona } | { ok: false; message: string }>
): Promise<{ ok: true; value: Persona } | { ok: false; message: string }> {
  try {
    return await save(input);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    };
  }
}

/** Small "reveal personas dir" affordance reused by the panel header. */
export function RevealPersonasButton() {
  return (
    <button
      type="button"
      className="settings-btn"
      onClick={() => product.personas.revealDir().catch(() => {})}
      title={`Open the personas directory in ${fileManagerName()}`}
    >
      <FolderOpen size={12} /> Reveal personas dir
    </button>
  );
}
