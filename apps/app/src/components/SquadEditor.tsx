import { product } from '../lib/product-client.js';
import { PrecedenceStrip } from './PrecedenceStrip.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { X, Trash2, Copy, Pencil, Plus, GripVertical, Crown, Timer, RefreshCw, TriangleAlert } from 'lucide-react';
import { ImprovePromptButton } from './ImprovePromptButton.js';
import { stableDraftJson } from '../lib/stable-draft-json.js';
import type { Persona, SquadTransport, Team, TeamInput, TeamSlot } from '@zana-ai/zcc-domain/product';
import { usePersonas, useData, useUi } from '../store.js';
import { resolveIcon } from '../lib/resolveIcon.js';
import { personaIcon } from '../lib/profileIcon.js';
import { PERSONA_ICON_NAMES, personaIconByName } from '../lib/profileIcon.js';
import { useInstalledSkillNames } from '../lib/use-uninstalled-skills.js';
import { catalogueName } from '../lib/use-mcp-catalogue.js';
import { TEAM_LIMIT_BOUNDS, DEFAULT_CLAIM_WALL_CLOCK_MS, DEFAULT_CLAIM_STALL_MS, DEFAULT_CLAIM_OUTPUT_CEILING_MS, ALWAYS_ALLOWED_MCP_SERVERS, effectiveMcpServers, mcpAllowlistCovers, uninstalledAllowlistSkills, type McpServerRef } from '@zana-ai/zcc-domain/product';
import { getScopedProjectId } from '../lib/windowScope.js';
import { getThreadModelCatalog, subscribeThreadModelCatalog } from './thread/pickers/thread-model-catalog.js';
import { unknownPersonaModels } from '../lib/persona-model-warning.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { SquadConfigurationMap, SquadConfigurationSwitch, TEAM_SLOT_MAX } from './SquadConfigurationMap.js';
import { SquadTransportChip } from './SquadTransportChip.js';
import { inheritOptionLabel } from '@zana-ai/zcc-domain/setting-precedence';
import { resolveSquadTransportView, useSquadTransportConfig } from '../lib/squad-transport.js';
import { isLaunchApproval, type LaunchApproval } from '@zana-ai/zcc-domain/squad-proposal';

/**
 * Team detail + editor modal — the Teams counterpart of {@link PersonaEditor}.
 * Three modes, driven by the team's source (mirrors the persona editor):
 *  - `builtin` → read-only detail with "Edit override" (saves a user shadow with
 *    the same id) — built-ins are never written.
 *  - `user` → fully editable, with Delete (removes the user file).
 *  - project / extension → read-only detail; "Duplicate to user" bases a personal
 *    copy on it (extension teams are in-memory, so they can only be duplicated).
 *
 * Saving / deleting go through `cc.teams.save` / `.delete`, which write to
 * `~/.zcc/teams/` in main (the renderer is untrusted; main validates + clamps).
 * A Team is a bundle of persona slots; launching opens one tab per slot quantity,
 * orchestrator first carrying the opening prompt.
 */

/** Catalogue entry -> matcher ref (see `catalogueName`: only plugin/extension keys carry a prefix). */
function catalogueRef(entry: { key: string; source: string }): McpServerRef {
  return { key: entry.key, source: entry.source, name: catalogueName(entry) };
}

/**
 * Host MCP catalogue keys + availability, or `undefined` while loading or when it is
 * unavailable (the missing-server advisory then stays silent, never failing the editor).
 */
function useMcpCatalogue(enabled: boolean): Array<McpServerRef & { available: boolean }> | undefined {
  const [refs, setRefs] = useState<Array<McpServerRef & { available: boolean }> | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => product.mcp.catalogue())
      .then((res) => {
        if (cancelled) return;
        setRefs(res.ok ? res.value.entries.map((e) => ({ ...catalogueRef(e), available: e.available })) : undefined);
      })
      .catch(() => { if (!cancelled) setRefs(undefined); });
    return () => { cancelled = true; };
  }, [enabled]);
  return refs;
}

/** A team whose source is an object is project- or extension-scoped (not user/builtin). */
function sourceIsForeign(source: Team['source']): boolean {
  return !!source && typeof source === 'object';
}

function isExtensionSource(source: Team['source']): boolean {
  return !!source && typeof source === 'object' && 'extensionId' in source;
}

export const SLOT_ROLES_HINT =
  'No roles on this slot, so a plan that asks for a role cannot pick it. Add roles in the Squad definition, or ask an agent to use register_teams.';

/** True when a slot has neither routing roles (its own, else its persona's) nor a label. */
export function slotNeedsRolesHint(
  slot: { roles?: string[]; label?: string },
  persona: Pick<Persona, 'roles'> | undefined
): boolean {
  const roles = slot.roles ?? persona?.roles;
  return (roles?.length ?? 0) === 0 && !slot.label?.trim();
}

function totalTabs(slots: TeamSlot[], orchestratorId?: string): number {
  const workers = orchestratorId ? slots.filter(slot => slot.personaId !== orchestratorId) : slots;
  return workers.reduce((sum, s) => sum + Math.max(1, Math.min(TEAM_SLOT_MAX, s.quantity ?? 1)), workers.length < slots.length ? 1 : 0);
}

export function SquadEditor({
  team,
  mode: initialMode,
  onClose
}: {
  /** The team to view/edit, or null for a brand-new one. */
  team: Team | null;
  /** 'view' opens read-only (builtins/project/extension); 'edit' opens the form. */
  mode: 'view' | 'edit';
  onClose: () => void;
}) {
  const [map, setMap] = useState(false);
  const [mode, setMode] = useState(initialMode);
  const [isDirty, setIsDirty] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const requestCloseCurrent = useRef<() => void>(() => {});
  const requestClose = useRef(() => requestCloseCurrent.current()).current;

  useEffect(() => {
    setMode(initialMode);
    setMap(false);
    setIsDirty(false);
  }, [initialMode, team?.id]);

  requestCloseCurrent.current = () => {
    if (isDirty && !window.confirm('Discard unsaved squad edits?')) return;
    onClose();
  };

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        requestClose();
      }
    };
    node.addEventListener('keydown', onKey);
    node.focus();
    return () => node.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && requestClose()}>
      <div
        ref={ref}
        className="modal persona-editor-modal team-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={team ? team.name : 'New squad'}
        tabIndex={-1}
      >
        {mode === 'view' && team ? (
          <TeamDetail map={map} onMapChange={setMap} team={team} onClose={requestClose} onEdit={() => setMode('edit')} />
        ) : (
          <TeamForm
            map={map}
            onMapChange={setMap}
            key={team?.id ?? 'new'}
            team={team}
            onClose={requestClose}
            onCloseWithoutDiscard={onClose}
            onDirtyChange={setIsDirty}
          />
        )}
      </div>
    </div>
  );
}

/** Read-only detail view for builtins / project / extension teams. */
function TeamDetail({
  map,
  onMapChange,
  team,
  onClose,
  onEdit
}: {
  map: boolean;
  onMapChange: (map: boolean) => void;
  team: Team;
  onClose: () => void;
  onEdit: () => void;
}) {
  const personas = usePersonas((s) => s.personas);
  const byId = useMemo(() => new Map(personas.map((p) => [p.id, p])), [personas]);
  const transport = resolveSquadTransportView(team, useSquadTransportConfig()).transport;
  const isForeign = sourceIsForeign(team.source);
  const isExtension = isExtensionSource(team.source);
  const isBuiltin = team.source === 'builtin';
  const Icon = resolveIcon(team.icon ?? 'Users');

  // Show the orchestrator first even when it is a standalone persona not listed
  // in `slots` (launch gives it its own tab regardless — see expandTeamSlots),
  // mirroring the catalogue card so the detail view never hides it.
  const readonlyRows = useMemo(() => {
    const orchId = team.orchestratorPersonaId;
    if (orchId && !team.slots.some((s) => s.personaId === orchId)) {
      return [{ personaId: orchId, quantity: 1 } as TeamSlot, ...team.slots];
    }
    return team.slots;
  }, [team]);
  const tabs = totalTabs(readonlyRows, team.orchestratorPersonaId);

  return (
    <>
      <header className="modal-header">
        <h3>
          <span className="persona-detail-icon" aria-hidden>
            <Icon size={16} />
          </span>
          {team.name}
          <SquadTransportChip team={team} />
        </h3>
        <SquadConfigurationSwitch map={map} onChange={onMapChange} />
        <button className="icon-button" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      {map && (
        <div className="modal-body">
          <SquadConfigurationMap slots={readonlyRows} orchestratorId={team.orchestratorPersonaId}
            personas={byId} planOptions={transport !== 'MODERN'} limit={team.limits?.maxConcurrent}
            onRoster={() => onMapChange(false)} />
        </div>
      )}
      <div className="modal-body persona-detail-body" hidden={map}>
        {team.description && <p className="persona-detail-desc">{team.description}</p>}
        <div className="persona-detail-block">
          <span className="persona-detail-label">
            Slots — {tabs} tab{tabs === 1 ? '' : 's'} total
          </span>
          <ul className="team-slot-list team-slot-list--readonly">
            {readonlyRows.map((slot, i) => {
              const p = byId.get(slot.personaId);
              const isOrch = team.orchestratorPersonaId === slot.personaId;
              return (
                <li key={`${slot.personaId}-${i}`} className="team-slot-readonly">
                  <span className="tab-profile-icon" aria-hidden>
                    {p ? personaIcon(p) : <span className="team-slot-missing-dot" />}
                  </span>
                  <span className="team-slot-name">
                    {slot.label || p?.name || slot.personaId}
                    {isOrch && (
                      <span className="team-slot-orch-badge composer-control-tooltip" data-tooltip="Orchestrator — launched first">
                        <Crown size={11} /> Orchestrator
                      </span>
                    )}
                    {!p && <span className="team-slot-missing"> · unknown persona</span>}
                  </span>
                  {!isOrch && (
                    <span className="scheduler-pill">
                      ×{Math.max(1, Math.min(TEAM_SLOT_MAX, slot.quantity ?? 1))}
                    </span>
                  )}
                  {!isOrch && slot.startOnDemand === true && <span className="scheduler-pill">Starts when needed</span>}
                  {!isOrch && slot.freshContextPerUnit === true && <span className="scheduler-pill">Fresh session per unit</span>}
                  {slotNeedsRolesHint(slot, p) && <span className="settings-help team-slot-roles-hint" role="note">{SLOT_ROLES_HINT}</span>}
                </li>
              );
            })}
          </ul>
        </div>
        {team.initialPrompt && (
          <div className="persona-detail-block">
            <span className="persona-detail-label">Opening prompt</span>
            <pre className="persona-detail-pre">{team.initialPrompt}</pre>
          </div>
        )}
        {isBuiltin && (
          <div className="persona-detail-block">
            <span className="persona-detail-label">Squad routing</span>
            <span>{team.routingEnforced === true ? 'On' : team.routingEnforced === false ? 'Off' : 'Use default'}</span>
          </div>
        )}
      </div>
      <footer className="modal-footer">
        {isExtension ? (
          <span className="persona-detail-note">
            Extension squad — defined by an extension. Use Duplicate to make an editable copy.
          </span>
        ) : isForeign ? (
          <span className="persona-detail-note">
            Project squad — edit its file in the repo. Use Duplicate to make a personal copy.
          </span>
        ) : isBuiltin ? (
          <span className="persona-detail-note">
            Built-in — editing saves a personal override you can reset anytime.
          </span>
        ) : null}
        <button className="btn primary" onClick={onEdit}>
          {isForeign ? (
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

const FRESH_SESSION_LEGEND = 'Start each unit in a fresh session (a long run does not carry earlier units in its context)';

/** Working copy of a slot in the form. */
interface SlotDraft {
  personaId: string;
  quantity: number;
  label: string;
  /** Keep this seat closed until the engine has a first unit for it. */
  startOnDemand: boolean;
  /** Close this seat's session after each unit and start a new one for the next (#579). */
  freshContextPerUnit: boolean;
  /** Routing tags authored outside the editor; carried through so a save never drops them. */
  roles?: string[];
}

interface TeamDraft {
  name: string;
  icon: string;
  description: string;
  initialPrompt: string;
  orchestratorPersonaId: string;
  defaultProjectId: string;
  worktreeIsolation: boolean | undefined;
  worktreeOnComplete: 'merge' | 'delete' | undefined;
  routingEnforced: boolean | undefined;
  retainOrchestrator: boolean;
  leanWorkers: boolean;
  /** Run limits as typed: blank keeps the default; claim limits are in minutes. */
  maxConcurrent: string;
  claimWallClockMin: string;
  claimStallMin: string;
  claimOutputCeilingMin: string;
  /** `DEFAULT` = Use default (saved as an absent transport). */
  transport: SquadTransport | 'CALLER' | 'DEFAULT';
  autonomy: '' | NonNullable<Team['autonomy']>;
  defaultPlanning: '' | 'infer' | 'provided';
  launchApproval: '' | LaunchApproval;
  slots: SlotDraft[];
}

interface LimitsDraft { maxConcurrent: string; claimWallClockMin: string; claimStallMin: string; claimOutputCeilingMin: string }

const LIMIT_MINUTES = {
  wall: { min: TEAM_LIMIT_BOUNDS.claimWallClockMs.min / 60_000, max: TEAM_LIMIT_BOUNDS.claimWallClockMs.max / 60_000 },
  stall: { min: TEAM_LIMIT_BOUNDS.claimStallMs.min / 60_000, max: TEAM_LIMIT_BOUNDS.claimStallMs.max / 60_000 },
  ceiling: { min: TEAM_LIMIT_BOUNDS.claimOutputCeilingMs.min / 60_000, max: TEAM_LIMIT_BOUNDS.claimOutputCeilingMs.max / 60_000 }
};

/** Whole minutes for the editor, clamped to bounds: 90000 ms shows 2, not an unsaveable 1.5. */
function wholeMinutes(ms: number, bounds: { min: number; max: number }): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(ms / 60_000)));
}

function parseLimit(text: string, min: number, max: number): number | undefined | 'invalid' {
  if (!text.trim()) return undefined;
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? value : 'invalid';
}

/** Why the limits can't be saved, or undefined when each field is blank (default) or an in-range whole number. */
function limitsDraftProblem(draft: LimitsDraft): string | undefined {
  const c = TEAM_LIMIT_BOUNDS.maxConcurrent;
  if (parseLimit(draft.maxConcurrent, c.min, c.max) === 'invalid') return `Max sessions must be a whole number from ${c.min} to ${c.max}.`;
  if (parseLimit(draft.claimWallClockMin, LIMIT_MINUTES.wall.min, LIMIT_MINUTES.wall.max) === 'invalid') return `Claim wall-clock must be whole minutes from ${LIMIT_MINUTES.wall.min} to ${LIMIT_MINUTES.wall.max}.`;
  if (parseLimit(draft.claimStallMin, LIMIT_MINUTES.stall.min, LIMIT_MINUTES.stall.max) === 'invalid') return `Claim stall must be whole minutes from ${LIMIT_MINUTES.stall.min} to ${LIMIT_MINUTES.stall.max}.`;
  if (parseLimit(draft.claimOutputCeilingMin, LIMIT_MINUTES.ceiling.min, LIMIT_MINUTES.ceiling.max) === 'invalid') return `Output-only ceiling must be whole minutes from ${LIMIT_MINUTES.ceiling.min} to ${LIMIT_MINUTES.ceiling.max}.`;
  return undefined;
}

function limitsInput(draft: LimitsDraft): { limits?: NonNullable<TeamInput['limits']> } {
  const maxConcurrent = parseLimit(draft.maxConcurrent, TEAM_LIMIT_BOUNDS.maxConcurrent.min, TEAM_LIMIT_BOUNDS.maxConcurrent.max);
  const wall = parseLimit(draft.claimWallClockMin, LIMIT_MINUTES.wall.min, LIMIT_MINUTES.wall.max);
  const stall = parseLimit(draft.claimStallMin, LIMIT_MINUTES.stall.min, LIMIT_MINUTES.stall.max);
  const ceiling = parseLimit(draft.claimOutputCeilingMin, LIMIT_MINUTES.ceiling.min, LIMIT_MINUTES.ceiling.max);
  const limits = {
    ...(typeof maxConcurrent === 'number' ? { maxConcurrent } : {}),
    ...(typeof wall === 'number' ? { claimWallClockMs: wall * 60_000 } : {}),
    ...(typeof stall === 'number' ? { claimStallMs: stall * 60_000 } : {}),
    ...(typeof ceiling === 'number' ? { claimOutputCeilingMs: ceiling * 60_000 } : {})
  };
  return Object.keys(limits).length ? { limits } : {};
}

function draftForTeam(team: Team | null, defaultCoordinator?: Persona): TeamDraft {
  const orchestratorPersonaId = team ? team.orchestratorPersonaId ?? '' : defaultCoordinator?.id ?? '';
  const slots = (team?.slots ?? []).map((slot) => ({
    personaId: slot.personaId,
    quantity: Math.max(1, Math.min(TEAM_SLOT_MAX, slot.quantity ?? 1)),
    label: slot.label ?? '',
    startOnDemand: slot.startOnDemand === true,
    freshContextPerUnit: slot.freshContextPerUnit === true,
    ...(slot.roles !== undefined ? { roles: slot.roles } : {})
  }));
  // Keep a standalone orchestrator in the draft, matching what the form renders and saves.
  if (orchestratorPersonaId && !slots.some((slot) => slot.personaId === orchestratorPersonaId)) {
    slots.unshift({ personaId: orchestratorPersonaId, quantity: 1, label: '', startOnDemand: false, freshContextPerUnit: false });
  }
  return {
    name: team?.name ?? '',
    icon: team?.icon ?? '',
    description: team?.description ?? '',
    initialPrompt: team?.initialPrompt ?? '',
    orchestratorPersonaId,
    defaultProjectId: team?.defaultProjectId ?? '',
    worktreeIsolation: team?.worktreeIsolation,
    worktreeOnComplete: team?.worktreeOnComplete === 'merge' || team?.worktreeOnComplete === 'delete' ? team.worktreeOnComplete : undefined,
    routingEnforced: team?.routingEnforced,
    retainOrchestrator: team?.retainOrchestrator === true,
    leanWorkers: team?.leanWorkers === true,
    maxConcurrent: team?.limits?.maxConcurrent === undefined ? '' : String(team.limits.maxConcurrent),
    claimWallClockMin: team?.limits?.claimWallClockMs === undefined ? '' : String(wholeMinutes(team.limits.claimWallClockMs, LIMIT_MINUTES.wall)),
    claimStallMin: team?.limits?.claimStallMs === undefined ? '' : String(wholeMinutes(team.limits.claimStallMs, LIMIT_MINUTES.stall)),
    claimOutputCeilingMin: team?.limits?.claimOutputCeilingMs === undefined ? '' : String(wholeMinutes(team.limits.claimOutputCeilingMs, LIMIT_MINUTES.ceiling)),
    transport: team?.transport ?? 'DEFAULT',
    autonomy: team ? (team.source === 'user' ? team.autonomy ?? '' : '') : 'autonomous',
    defaultPlanning: team?.defaultPlanning ?? '',
    launchApproval: team?.launchApproval ?? '',
    slots
  };
}

/** The create/edit form. */
function TeamForm({
  map,
  onMapChange,
  team,
  onClose,
  onCloseWithoutDiscard,
  onDirtyChange
}: {
  map: boolean;
  onMapChange: (map: boolean) => void;
  team: Team | null;
  onClose: () => void;
  onCloseWithoutDiscard: () => void;
  onDirtyChange: (isDirty: boolean) => void;
}) {
  const pushToast = useUi((s) => s.pushToast);
  const allPersonas = usePersonas((s) => s.personas);
  const projects = useData((s) => s.projects);
  const scopedProjectId = getScopedProjectId();

  // Personas a slot can pick. In a per-project window, hide other projects'
  // project-personas (mirrors PersonasPanel's scoping).
  const personas = useMemo(() => {
    const list = !scopedProjectId
      ? allPersonas
      : allPersonas.filter(
          (p) =>
            typeof p.source !== 'object' ||
            p.source === null ||
            !('projectId' in p.source) ||
            p.source.projectId === scopedProjectId
        );
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [allPersonas, scopedProjectId]);

  // A project/extension team opened for "edit" becomes a NEW user team (we never
  // write back into the repo / an extension's memory), so we drop its id.
  const isForeignSource = sourceIsForeign(team?.source);
  const editingExisting = !!team && !isForeignSource;
  const keepsId = editingExisting; // user OR builtin shadow keeps the id

  const initialDraft = useRef(draftForTeam(team, personas.find(persona =>
    persona.source === 'builtin' && persona.id === 'builtin:orchestrator-high')));
  const [name, setName] = useState(initialDraft.current.name);
  const [icon, setIcon] = useState(initialDraft.current.icon);
  const [description, setDescription] = useState(initialDraft.current.description);
  const [initialPrompt, setInitialPrompt] = useState(initialDraft.current.initialPrompt);
  const [orchestratorPersonaId, setOrchestratorPersonaId] = useState(initialDraft.current.orchestratorPersonaId);
  const [defaultProjectId, setDefaultProjectId] = useState(initialDraft.current.defaultProjectId);
  const [worktreeIsolation, setWorktreeIsolation] = useState<boolean | undefined>(initialDraft.current.worktreeIsolation);
  const [worktreeOnComplete, setWorktreeOnComplete] = useState<'merge' | 'delete' | undefined>(initialDraft.current.worktreeOnComplete);
  const [routingEnforced, setRoutingEnforced] = useState<boolean | undefined>(initialDraft.current.routingEnforced);
  const [retainOrchestrator, setRetainOrchestrator] = useState(initialDraft.current.retainOrchestrator);
  const [leanWorkers, setLeanWorkers] = useState(initialDraft.current.leanWorkers);
  const [maxConcurrent, setMaxConcurrent] = useState(initialDraft.current.maxConcurrent);
  const [claimWallClockMin, setClaimWallClockMin] = useState(initialDraft.current.claimWallClockMin);
  const [claimStallMin, setClaimStallMin] = useState(initialDraft.current.claimStallMin);
  const [claimOutputCeilingMin, setClaimOutputCeilingMin] = useState(initialDraft.current.claimOutputCeilingMin);
  const [transport, setTransport] = useState<SquadTransport | 'CALLER' | 'DEFAULT'>(initialDraft.current.transport);
  const [autonomy, setAutonomy] = useState(initialDraft.current.autonomy);
  const [defaultPlanning, setDefaultPlanning] = useState<'' | 'infer' | 'provided'>(initialDraft.current.defaultPlanning);
  const [launchApproval, setLaunchApproval] = useState<'' | LaunchApproval>(initialDraft.current.launchApproval);
  const [slots, setSlots] = useState<SlotDraft[]>(initialDraft.current.slots);
  const [saving, setSaving] = useState(false);
  const transportConfig = useSquadTransportConfig();
  const defaultView = resolveSquadTransportView({}, transportConfig);
  // What this draft would run as with no calling agent; gates the Modern-incompatible slot options.
  const effectiveTransport = resolveSquadTransportView(transport === 'DEFAULT' ? { slots } : { transport, slots }, transportConfig).transport;

  const draft = {
    name, icon, description, initialPrompt, orchestratorPersonaId, defaultProjectId,
    worktreeIsolation, worktreeOnComplete, routingEnforced, retainOrchestrator,
    leanWorkers, maxConcurrent, claimWallClockMin, claimStallMin, claimOutputCeilingMin, transport, autonomy, defaultPlanning, launchApproval, slots
  } satisfies TeamDraft;
  const isDirty = stableDraftJson(draft) !== stableDraftJson(initialDraft.current);

  useLayoutEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const tabs = totalTabs(slots, orchestratorPersonaId);
  const hasValidSlot = slots.some((s) => s.personaId.trim().length > 0);
  const limitsProblem = limitsDraftProblem({ maxConcurrent, claimWallClockMin, claimStallMin, claimOutputCeilingMin });
  const canSave = name.trim().length > 0 && hasValidSlot && !saving && !limitsProblem;
  const isBuiltinTeam = team?.id.startsWith('builtin:') ?? false;

  const addSlot = () => {
    const firstUnused =
      personas.find((p) => !slots.some((s) => s.personaId === p.id))?.id ??
      personas.find((p) => p.id !== orchestratorPersonaId)?.id ??
      personas[0]?.id ??
      '';
    setSlots((prev) => [...prev, { personaId: firstUnused, quantity: 1, label: '', startOnDemand: false, freshContextPerUnit: false }]);
  };

  const updateSlot = (idx: number, patch: Partial<SlotDraft>) => {
    setSlots((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const removeSlot = (idx: number) => {
    setSlots((prev) => {
      const removed = prev[idx];
      const next = prev.filter((_, i) => i !== idx);
      // If we just removed the orchestrator's slot, clear the orchestrator too.
      if (removed && orchestratorPersonaId === removed.personaId) {
        if (!next.some((s) => s.personaId === removed.personaId)) setOrchestratorPersonaId('');
      }
      return next;
    });
  };

  const moveSlot = (idx: number, dir: -1 | 1) => {
    setSlots((prev) => {
      const j = idx + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });
  };

  const personaById = useMemo(() => new Map(allPersonas.map((p) => [p.id, p])), [allPersonas]);
  // Worker personas that set their own skills keep them under lean workers (explicit list wins).
  const workerPersonasWithSkills = useMemo(() => {
    const unique = new Map<string, (typeof slots)[number]>();
    for (const s of slots) {
      if (s.personaId !== orchestratorPersonaId && personaById.get(s.personaId)?.skills !== undefined) unique.set(s.personaId, s);
    }
    return [...unique.values()];
  }, [slots, orchestratorPersonaId, personaById]);

  // Advisory only (never gates save): slot personas missing from the live persona list. Skipped until the list has loaded.
  const unresolvedPersonaIds = useMemo(() => {
    if (allPersonas.length === 0) return [];
    const ids = slots.map((s) => s.personaId.trim()).filter((id) => id.length > 0 && !personaById.has(id));
    if (orchestratorPersonaId && !personaById.has(orchestratorPersonaId)) ids.push(orchestratorPersonaId);
    return [...new Set(ids)];
  }, [allPersonas, slots, orchestratorPersonaId, personaById]);

  // Advisory only (never gates save): member personas whose legacy model the loaded provider catalog does not list.
  const modelCatalog = useSyncExternalStore(
    subscribeThreadModelCatalog,
    getThreadModelCatalog,
    getThreadModelCatalog,
  );
  const unknownModels = useMemo(() => {
    const ids = new Set([...slots.map((s) => s.personaId), ...(orchestratorPersonaId ? [orchestratorPersonaId] : [])]);
    const members = [...ids].map((id) => personaById.get(id)).filter((p): p is Persona => !!p);
    return unknownPersonaModels(members, modelCatalog);
  }, [slots, orchestratorPersonaId, personaById, modelCatalog]);

  // Advisory only (never gates save): member personas whose skill allowlist names uninstalled skills.
  const restrictedMembers = useMemo(
    () => slots.map((s) => personaById.get(s.personaId)).filter((p): p is Persona => !!p?.skills?.length),
    [slots, personaById]
  );
  const installedSkills = useInstalledSkillNames(restrictedMembers.length > 0);
  const membersWithMissingSkills = useMemo(
    () => [...new Map(restrictedMembers.map((p) => [p.id, p])).values()]
      .map((p) => ({ name: p.name, missing: uninstalledAllowlistSkills(p.skills, installedSkills) }))
      .filter((m) => m.missing.length > 0),
    [restrictedMembers, installedSkills]
  );

  // MCP allowlists (D9/D10). Advisory + indications only: nothing here gates save.
  const mcpMembers = useMemo(() => {
    const unique = new Map<string, { persona: Persona; orchestrator: boolean }>();
    for (const s of slots) {
      const p = personaById.get(s.personaId);
      if (p?.mcpServers === undefined) continue;
      const orchestrator = s.personaId === orchestratorPersonaId;
      const prev = unique.get(p.id);
      unique.set(p.id, { persona: p, orchestrator: (prev?.orchestrator ?? false) || orchestrator });
    }
    return [...unique.values()];
  }, [slots, orchestratorPersonaId, personaById]);
  const mcpCatalogue = useMcpCatalogue(mcpMembers.some((m) => m.persona.mcpServers!.length > 0));
  const mcpRows = useMemo(() => mcpMembers.map(({ persona, orchestrator }) => {
    const effective = effectiveMcpServers(undefined, persona) ?? [];
    const missing = mcpCatalogue
      ? (persona.mcpServers ?? []).filter((entry) => !(ALWAYS_ALLOWED_MCP_SERVERS as readonly string[]).includes(entry)
        && !mcpCatalogue.some((srv) => srv.available && mcpAllowlistCovers(entry, srv)))
      : [];
    return { id: persona.id, name: persona.name, orchestrator, effective, missing };
  }), [mcpMembers, mcpCatalogue]);
  // Requires check: a work item that Requires a server fails to launch when no worker allowlist reaches it.
  const workerSlots = useMemo(() => slots.filter((s) => s.personaId !== orchestratorPersonaId), [slots, orchestratorPersonaId]);
  const allWorkersMcpRestricted = workerSlots.length > 0
    && workerSlots.every((s) => personaById.get(s.personaId)?.mcpServers !== undefined);
  const workerReachableMcp = useMemo(
    () => [...new Set(workerSlots.flatMap((s) => effectiveMcpServers(undefined, personaById.get(s.personaId)) ?? []))],
    [workerSlots, personaById]
  );

  const isolationValue = worktreeIsolation === true ? 'on' : worktreeIsolation === false ? 'off' : 'inherit';
  const limitBad = (key: keyof LimitsDraft): boolean =>
    limitsDraftProblem({ maxConcurrent: '', claimWallClockMin: '', claimStallMin: '', claimOutputCeilingMin: '', [key]: { maxConcurrent, claimWallClockMin, claimStallMin, claimOutputCeilingMin }[key] }) !== undefined;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Advanced stays collapsed unless something inside needs attention.
  const advancedHasWarning = mcpRows.some((r) => r.missing.length > 0)
    || allWorkersMcpRestricted
    || (leanWorkers && workerPersonasWithSkills.length > 0);
  const advancedSummary = [
    `Routing: ${routingEnforced === true ? 'on' : routingEnforced === false ? 'off' : 'default'}`,
    `Lean workers: ${leanWorkers ? 'on' : 'off'}`,
    `Keep orchestrator: ${retainOrchestrator ? 'on' : 'off'}`,
    ...(autonomy ? [autonomy === 'full-yolo' ? 'Full YOLO' : autonomy === 'autonomous' ? 'Autonomous' : 'Supervised'] : []),
    `Planning: ${defaultPlanning === 'infer' ? 'infer' : defaultPlanning === 'provided' ? 'provided' : 'default'}`,
    `Approval: ${launchApproval === 'review' ? 'review' : launchApproval === 'direct' ? 'direct' : 'Project'}`
  ].join(' · ');

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const cleanSlots: TeamSlot[] = slots
      .filter((s) => s.personaId.trim().length > 0)
      .map((s) => ({
        personaId: s.personaId.trim(),
        quantity: Math.max(1, Math.min(TEAM_SLOT_MAX, s.quantity || 1)),
        ...(s.label.trim() ? { label: s.label.trim() } : {}),
        ...(s.roles !== undefined ? { roles: s.roles } : {}),
        // On-demand seats need the engine of a plan-driven CLI squad; never store the flag on an explicit Modern pin. An inherited Modern falls back to CLI for these seats, so the flag is kept.
        ...(s.startOnDemand && transport !== 'MODERN' && s.personaId !== orchestratorPersonaId ? { startOnDemand: true as const } : {}),
        // A fresh session per unit needs the same plan-driven CLI squad; never store the flag otherwise.
        ...(s.freshContextPerUnit && transport !== 'MODERN' && s.personaId !== orchestratorPersonaId ? { freshContextPerUnit: true as const } : {})
      }));
    // Keep orchestrator only if it's still one of the slots.
    const orch =
      orchestratorPersonaId && cleanSlots.some((s) => s.personaId === orchestratorPersonaId)
        ? orchestratorPersonaId
        : undefined;
    const input: TeamInput = {
      name: name.trim(),
      icon: icon || undefined,
      description: description.trim() || undefined,
      orchestratorPersonaId: orch,
      slots: cleanSlots,
      initialPrompt: initialPrompt.trim() || undefined,
      defaultProjectId: defaultProjectId || undefined,
      worktreeIsolation,
      worktreeOnComplete,
      routingEnforced,
      retainOrchestrator,
      ...(leanWorkers ? { leanWorkers: true as const } : {}),
      ...limitsInput({ maxConcurrent, claimWallClockMin, claimStallMin, claimOutputCeilingMin }),
      ...(transport === 'DEFAULT' ? {} : { transport }),
      ...(autonomy ? { autonomy } : {}),
      ...(defaultPlanning ? { defaultPlanning } : {}),
      ...(launchApproval ? { launchApproval } : {}),
      ...(keepsId && team?.isDefault ? { isDefault: true } : {})
    };
    if (keepsId && team) input.id = team.id;

    const result = await product.teams.save(input);
    if (!result.ok) {
      pushToast(`Save failed: ${result.message}`, 'error');
      setSaving(false);
      return;
    }
    pushToast(`Saved squad “${result.value.name}”`, 'info');
    onCloseWithoutDiscard();
  };

  const remove = async () => {
    if (!team) return;
    const action = isBuiltinTeam ? 'reset this squad to its built-in default' : 'delete this squad';
    if (isDirty && !window.confirm(`Discard unsaved squad edits and ${action}?`)) return;
    const result = await product.teams.delete(team.id);
    if (!result.ok) {
      pushToast(`Delete failed: ${result.message}`, 'error');
      return;
    }
    pushToast(
      isBuiltinTeam
        ? `Reset “${team.name}” to the built-in default`
        : `Deleted squad “${team.name}”`,
      'info'
    );
    onCloseWithoutDiscard();
  };

  const isUserTeam = team?.source === 'user';
  const title = !team
    ? 'New squad'
    : isForeignSource
      ? `Duplicate ${team.name}`
      : team.source === 'builtin'
        ? `Override ${team.name}`
        : `Edit ${team.name}`;

  return (
    <>
      <header className="modal-header">
        <h3>{title}</h3>
        <SquadConfigurationSwitch map={map} onChange={onMapChange} />
        <button className="icon-button" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      {map && (
        <div className="modal-body">
          <SquadConfigurationMap slots={slots} orchestratorId={orchestratorPersonaId}
            personas={personaById} planOptions={effectiveTransport !== 'MODERN'}
            limit={Number(maxConcurrent) || undefined} onUpdate={updateSlot} onRoster={() => onMapChange(false)} />
          {(!name.trim() || limitsProblem) && (
            <p className="settings-help">{limitsProblem || 'Enter a Squad name in the roster before saving.'}</p>
          )}
        </div>
      )}
      <div className="modal-body persona-form-body" hidden={map}>
        <div className="scheduler-form-field">
          <label htmlFor="team-name">Name</label>
          <input
            id="team-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            placeholder="e.g. Review Squad"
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
          <label htmlFor="team-desc">Description</label>
          <input
            id="team-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="One line shown in the catalogue"
          />
        </div>

        <div className="scheduler-form-field">
          <label htmlFor="team-transport">Squad launch mode</label>
          <PopoverPicklist
            ariaLabel="Squad launch mode"
            id="team-transport"
            value={transport}
            onChange={next => setTransport(next as SquadTransport | 'CALLER' | 'DEFAULT')}
            searchable={false}
            options={[
              { value: 'DEFAULT', label: inheritOptionLabel(defaultView.label) },
              { value: 'CALLER', label: `Follow caller (${defaultView.label} otherwise)` },
              { value: 'CLI', label: 'CLI Agent' },
              { value: 'MODERN', label: 'Modern' }
            ]}
          />
          <span className="settings-help">
            One launch mode applies to every worker and orchestrator. Use default follows the All Squads default in Settings &gt; Squads; Follow caller matches the session that launches it.
          </span>
          <details className="team-editor-how">
            <summary>How the launch mode is decided</summary>
            <PrecedenceStrip settingKey="squad.transport" />
          </details>
        </div>

        <h4 className="team-editor-section">Roster</h4>
        <div className="scheduler-form-field">
          <div className="team-slots-head">
            <label>
              Slots {slots.length > 0 && <span className="team-slots-count">· {tabs} tab{tabs === 1 ? '' : 's'}</span>}
            </label>
            <button
              type="button"
              className="settings-btn"
              onClick={addSlot}
              disabled={personas.length === 0}
              title={personas.length === 0 ? 'No personas available' : 'Add a slot'}
            >
              <Plus size={12} /> Add slot
            </button>
          </div>
          {slots.length === 0 ? (
            <p className="settings-help team-slots-empty">
              {personas.length === 0
                ? 'No personas found — create a persona first, then add slots.'
                : 'No slots yet. Add at least one persona slot to launch this squad.'}
            </p>
          ) : (
            <ul className="team-slot-list">
              {slots.map((slot, idx) => {
                const known = personaById.has(slot.personaId);
                return (
                  <li key={idx} className="team-slot-edit">
                    <div className="team-slot-reorder">
                      <button
                        type="button"
                        className="icon-button team-slot-move composer-control-tooltip"
                        onClick={() => moveSlot(idx, -1)}
                        disabled={idx === 0}
                        aria-label="Move up"
                        data-tooltip="Move up"
                      >
                        ▲
                      </button>
                      <GripVertical size={12} className="team-slot-grip" aria-hidden />
                      <button
                        type="button"
                        className="icon-button team-slot-move composer-control-tooltip"
                        onClick={() => moveSlot(idx, 1)}
                        disabled={idx === slots.length - 1}
                        aria-label="Move down"
                        data-tooltip="Move down"
                      >
                        ▼
                      </button>
                    </div>
                    <PopoverPicklist
                      className="team-slot-persona"
                      value={slot.personaId}
                      ariaLabel="Slot persona"
                      onChange={(personaId) => updateSlot(idx, { personaId })}
                      placeholder="Choose persona"
                      searchPlaceholder="Search personas"
                      options={[
                        // Keep an unknown id selectable so editing a team that references a
                        // not-yet-loaded persona does not silently drop it.
                        ...(!known && slot.personaId ? [{ value: slot.personaId, label: `${slot.personaId} (unknown)` }] : []),
                        ...personas.map((persona) => ({ value: persona.id, label: persona.name }))
                      ]}
                    />
                    {(() => {
                      const noRoles = slotNeedsRolesHint({ roles: slot.roles, label: slot.label }, personaById.get(slot.personaId));
                      return (
                        <span className={`team-slot-label-wrap${noRoles ? ' has-roles-warning' : ''}`}>
                          <input
                            className="team-slot-label-input"
                            type="text"
                            value={slot.label}
                            onChange={(e) => updateSlot(idx, { label: e.target.value })}
                            placeholder="Role label (blank = persona name)"
                            title="Role label shown in the squad. Leave blank to use the persona name."
                            aria-label="Slot label"
                            aria-describedby={noRoles ? 'team-slot-roles-legend' : undefined}
                          />
                          {noRoles && (
                            <span
                              className="team-slot-roles-marker"
                              aria-hidden="true"
                              title="No roles: a plan cannot pick this slot by role"
                              data-testid="team-slot-roles-marker"
                            >
                              <TriangleAlert size={14} aria-hidden />
                            </span>
                          )}
                        </span>
                      );
                    })()}
                    <span className="composer-control-tooltip team-slot-qty-tip" data-tooltip="Tabs to open for this slot">
                      <input
                        className="team-slot-qty"
                        type="number"
                        min={1}
                        max={TEAM_SLOT_MAX}
                        value={slot.quantity}
                        onChange={(e) =>
                          updateSlot(idx, {
                            quantity: Math.max(
                              1,
                              Math.min(TEAM_SLOT_MAX, Number(e.target.value) || 1)
                            )
                          })
                        }
                        aria-label="Tab count"
                      />
                    </span>
                    {(() => {
                      const isOrch = orchestratorPersonaId === slot.personaId;
                      const plan = effectiveTransport !== 'MODERN';
                      // The orchestrator keeps its two plan-only toggles visible but unavailable, so the row shape never shifts.
                      const toggle = (key: 'startOnDemand' | 'freshContextPerUnit', Icon: typeof Timer, name: string, why: string) => (
                        <button
                          type="button"
                          className={`icon-button team-slot-toggle composer-control-tooltip ${isOrch ? 'is-unavailable' : slot[key] ? 'is-active' : ''}`}
                          onClick={() => { if (!isOrch) updateSlot(idx, { [key]: !slot[key] }); }}
                          aria-pressed={isOrch ? false : slot[key]}
                          aria-disabled={isOrch || undefined}
                          aria-label={name}
                          data-tooltip={isOrch ? why : name}
                        >
                          <Icon size={14} />
                        </button>
                      );
                      return (
                        <span className="team-slot-toggles">
                          {plan && toggle('startOnDemand', Timer, 'Start only when its first unit is ready', 'Not available: the orchestrator always starts first')}
                          {plan && toggle('freshContextPerUnit', RefreshCw, 'Start each unit in a fresh session', 'Not available: the orchestrator keeps one session for the whole run')}
                          <button
                            type="button"
                            className={`icon-button team-slot-orch-toggle composer-control-tooltip ${isOrch ? 'is-active' : ''}`}
                            onClick={() => setOrchestratorPersonaId(isOrch ? '' : slot.personaId)}
                            aria-pressed={isOrch}
                            aria-label="Orchestrator"
                            data-tooltip="Orchestrator: launched first, carries the opening prompt"
                          >
                            <Crown size={14} />
                          </button>
                        </span>
                      );
                    })()}
                    <button
                      type="button"
                      className="icon-button team-slot-remove composer-control-tooltip"
                      onClick={() => removeSlot(idx)}
                      aria-label="Remove slot"
                      data-tooltip="Remove slot"
                    >
                      <X size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {slots.length > 0 && (
            <div className="settings-help team-slot-legend" data-testid="team-slot-legend">
              {effectiveTransport !== 'MODERN' && (
                <>
                  <span><Timer size={12} aria-hidden /> Start only when its first unit is ready (a late review or QA seat uses no session while it waits)</span>
                  <span><RefreshCw size={12} aria-hidden /> {FRESH_SESSION_LEGEND}</span>
                </>
              )}
              <span><Crown size={12} aria-hidden /> Orchestrator, launched first with the opening prompt.{effectiveTransport !== 'MODERN' ? ' The first two apply to plan-driven Squads only.' : ''}</span>
              {slots.some((s) => slotNeedsRolesHint({ roles: s.roles, label: s.label }, personaById.get(s.personaId))) && (
                <span id="team-slot-roles-legend" role="note" className="team-slot-roles-legend"><TriangleAlert size={12} aria-hidden /> {SLOT_ROLES_HINT}</span>
              )}
            </div>
          )}
        </div>

        {unresolvedPersonaIds.length > 0 && (
          <p className="settings-help" role="status" data-testid="team-unresolved-persona-warning">
            Unknown persona: {unresolvedPersonaIds.join(', ')}. You can still save, but a launch with an unknown worker persona is refused before anything starts, and the error names the missing personas. Fix or remove the slot to launch.
          </p>
        )}

        {unknownModels.length > 0 && (
          <p className="settings-help" role="status" data-testid="team-unknown-model-warning">
            Unrecognised model: {unknownModels.map((m) => `${m.personaName} (${m.model})`).join(', ')}. You can still save; the worker may fail to start or stall.
          </p>
        )}

        {membersWithMissingSkills.length > 0 && (
          <p className="settings-help" role="status" data-testid="team-uninstalled-skills-warning">
            Allowlisted skills not installed: {membersWithMissingSkills.map((m) => `${m.name} (${m.missing.join(', ')})`).join('; ')}. You can still save; launches will warn until they are installed.
          </p>
        )}

        <h4 className="team-editor-section">Prompt &amp; project</h4>
        <div className="scheduler-form-field">
          <label htmlFor="team-prompt">Opening prompt</label>
          <textarea
            id="team-prompt"
            value={initialPrompt}
            onChange={(e) => setInitialPrompt(e.target.value)}
            rows={3}
            placeholder="Handed to the orchestrator's tab after it starts"
          />
          <ImprovePromptButton value={initialPrompt} onChange={setInitialPrompt} />
        </div>


        <div className="scheduler-form-field">
          <label htmlFor="team-project">Default project</label>
          <PopoverPicklist
            id="team-project"
            ariaLabel="Default project"
            value={defaultProjectId}
            onChange={setDefaultProjectId}
            placeholder="None — choose at launch"
            searchPlaceholder="Search projects"
            options={[
              { value: '', label: 'None — choose at launch' },
              ...projects.map((project) => ({ value: project.id, label: project.name }))
            ]}
          />
        </div>


        <h4 className="team-editor-section">Worktree <span>one shared branch and checkout per run</span></h4>
        <fieldset className="team-editor-fieldset" data-testid="team-worktree-isolation">
          <legend>Isolation</legend>
          <div className="team-editor-radios" role="radiogroup" aria-label="Squad worktree isolation">
            {([['inherit', 'Project default', 'Follows the Project setting, then the Global one.'], ['on', 'Always use a worktree', ''], ['off', 'Never, work in the checkout', '']] as const).map(([value, label, hint]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="team-worktree-isolation"
                  value={value}
                  checked={isolationValue === value}
                  onChange={() => setWorktreeIsolation(value === 'on' ? true : value === 'off' ? false : undefined)}
                />
                <span>{label}{hint && <span className="team-editor-chip">{hint}</span>}</span>
              </label>
            ))}
          </div>
          <details className="team-editor-how">
            <summary>How Isolation is decided</summary>
            <PrecedenceStrip settingKey="launch.options" />
          </details>
        </fieldset>
        <fieldset className="team-editor-fieldset" data-testid="team-worktree-on-complete">
          <legend>When a run finishes</legend>
          <div className="team-editor-radios" role="radiogroup" aria-label="Squad worktree on completion">
            {([['inherit', 'Keep the worktree'], ['merge', 'Merge into the base branch, then remove it'], ['delete', 'Delete the worktree and its branch']] as const).map(([value, label]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="team-worktree-on-complete"
                  value={value}
                  checked={(worktreeOnComplete ?? 'inherit') === value}
                  onChange={() => setWorktreeOnComplete(value === 'inherit' ? undefined : value)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          {worktreeOnComplete === 'delete' && (
            <p className="settings-help team-editor-danger" role="alert" data-testid="team-worktree-delete-warning">
              Delete removes the branch even with uncommitted or unmerged work. It cannot be undone.
            </p>
          )}
          {worktreeIsolation === false && (
            <p className="settings-help" data-testid="team-worktree-never-note">
              Isolation is Never for this Squad, but a launch or a plan that says <code>Worktree: true</code> can still turn it on. This choice applies then. Choosing a checkout at launch skips it.
            </p>
          )}
          <p className="settings-help">Failed or stopped runs always keep the worktree.</p>
        </fieldset>

        <h4 className="team-editor-section">Run limits <span>Blank keeps the default. Applies to runs started after saving.</span></h4>
        <div className="team-run-limits-grid" data-testid="team-run-limits">
            <div className="team-limit-field">
              <label htmlFor="team-max-concurrent">Max sessions</label>
              <div className="team-limit-input">
                <input
                  id="team-max-concurrent"
                  type="number"
                  min={TEAM_LIMIT_BOUNDS.maxConcurrent.min}
                  max={TEAM_LIMIT_BOUNDS.maxConcurrent.max}
                  placeholder={String(TEAM_LIMIT_BOUNDS.maxConcurrent.max)}
                  aria-invalid={limitBad('maxConcurrent') || undefined}
                  aria-describedby="team-max-concurrent-help"
                  value={maxConcurrent}
                  onChange={(event) => setMaxConcurrent(event.target.value)}
                />
                <span>sessions</span>
              </div>
              <p className="settings-help" id="team-max-concurrent-help">Counts the orchestrator and every worker. Larger rosters are refused at launch. Default {TEAM_LIMIT_BOUNDS.maxConcurrent.max}.</p>
            </div>
            <div className="team-limit-field">
              <label htmlFor="team-claim-wall">Claim wall-clock</label>
              <div className="team-limit-input">
                <input
                  id="team-claim-wall"
                  type="number"
                  min={LIMIT_MINUTES.wall.min}
                  max={LIMIT_MINUTES.wall.max}
                  placeholder={String(DEFAULT_CLAIM_WALL_CLOCK_MS / 60_000)}
                  aria-invalid={limitBad('claimWallClockMin') || undefined}
                  aria-describedby="team-claim-wall-help"
                  value={claimWallClockMin}
                  onChange={(event) => setClaimWallClockMin(event.target.value)}
                />
                <span>min</span>
              </div>
              <p className="settings-help" id="team-claim-wall-help">How long one claimed unit may run before it is reclaimed. Default {DEFAULT_CLAIM_WALL_CLOCK_MS / 60_000}.</p>
            </div>
            <div className="team-limit-field">
              <label htmlFor="team-claim-stall">Claim stall</label>
              <div className="team-limit-input">
                <input
                  id="team-claim-stall"
                  type="number"
                  min={LIMIT_MINUTES.stall.min}
                  max={LIMIT_MINUTES.stall.max}
                  placeholder={String(DEFAULT_CLAIM_STALL_MS / 60_000)}
                  aria-invalid={limitBad('claimStallMin') || undefined}
                  aria-describedby="team-claim-stall-help"
                  value={claimStallMin}
                  onChange={(event) => setClaimStallMin(event.target.value)}
                />
                <span>min</span>
              </div>
              <p className="settings-help" id="team-claim-stall-help">How long a claimed unit may send no turn and change no file. Default {DEFAULT_CLAIM_STALL_MS / 60_000}.</p>
            </div>
            <div className="team-limit-field">
              <label htmlFor="team-claim-ceiling">Output-only ceiling</label>
              <div className="team-limit-input">
                <input
                  id="team-claim-ceiling"
                  type="number"
                  min={LIMIT_MINUTES.ceiling.min}
                  max={LIMIT_MINUTES.ceiling.max}
                  placeholder={String(DEFAULT_CLAIM_OUTPUT_CEILING_MS / 60_000)}
                  aria-invalid={limitBad('claimOutputCeilingMin') || undefined}
                  aria-describedby="team-claim-ceiling-help"
                  value={claimOutputCeilingMin}
                  onChange={(event) => setClaimOutputCeilingMin(event.target.value)}
                />
                <span>min</span>
              </div>
              <p className="settings-help" id="team-claim-ceiling-help">A worker that keeps printing but sends no turn and changes no file. Exempt from the first two. Default {DEFAULT_CLAIM_OUTPUT_CEILING_MS / 60_000}.</p>
            </div>
        </div>
        {limitsProblem && <p className="settings-help team-editor-danger" role="alert" data-testid="team-run-limits-error">{limitsProblem}</p>}

        <details
          className="team-editor-advanced"
          data-testid="team-advanced"
          open={advancedOpen || advancedHasWarning}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        >
          <summary>
            Advanced <small data-testid="team-advanced-summary">{advancedSummary}</small>
          </summary>
          <div className="team-editor-advanced-body">
        <div className="scheduler-form-field">
          <label htmlFor="team-routing-enforced">Squad routing</label>
          <PopoverPicklist
            id="team-routing-enforced"
            ariaLabel="Squad routing"
            searchable={false}
            value={routingEnforced === true ? 'on' : routingEnforced === false ? 'off' : 'inherit'}
            onChange={(next) => setRoutingEnforced(next === 'on' ? true : next === 'off' ? false : undefined)}
            options={[
              { value: 'inherit', label: 'Use default' },
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' }
            ]}
          />
          <p className="settings-help">
            Use default follows the global setting; On tier-routes work when supported; Off falls
            back. Manual assignments are not checked.
          </p>
          <details className="team-editor-how">
            <summary>How Squad routing is decided</summary>
            <PrecedenceStrip settingKey="squad.routingEnforced" />
          </details>
        </div>


        <div className="scheduler-form-field">
          <label className="scheduler-checkbox-row scheduler-checkbox-row--end">
            <span>Lean workers</span>
            <input
              type="checkbox"
              checked={leanWorkers}
              onChange={(event) => setLeanWorkers(event.target.checked)}
            />
          </label>
          <p className="settings-help">
            Workers start with only the zcc-inbox skill, which makes their first model call smaller. The orchestrator is unaffected. A context filter, not a security boundary.
          </p>
          <details className="team-editor-how">
            <summary>How worker skills are decided</summary>
            <PrecedenceStrip settingKey="squad.leanWorkers" />
          </details>
          {leanWorkers && workerPersonasWithSkills.length > 0 && (
            <p className="settings-help" data-testid="team-lean-persona-skills-notice">
              This persona's skills apply even when lean is on: {workerPersonasWithSkills.map((s) => personaById.get(s.personaId)?.name ?? s.personaId).join(', ')}.
            </p>
          )}
        </div>


        <div className="scheduler-form-field">
          <label className="scheduler-checkbox-row scheduler-checkbox-row--end">
            <span>Keep orchestrator running after completion</span>
            <input
              type="checkbox"
              checked={retainOrchestrator}
              onChange={(event) => setRetainOrchestrator(event.target.checked)}
            />
          </label>
          <p className="settings-help">
            Keeps the orchestrator open after a successful run. Workers still close; stopping or failing the run closes all agents.
          </p>
        </div>


        <div className="scheduler-form-field">
          <label htmlFor="team-autonomy">Autonomy</label>
          <PopoverPicklist
            id="team-autonomy"
            ariaLabel="Squad autonomy"
            searchable={false}
            value={autonomy}
            onChange={(next) => setAutonomy(next === 'supervised' || next === 'autonomous' || next === 'full-yolo' ? next : '')}
            options={[
              { value: '', label: 'Use existing permissions' },
              { value: 'supervised', label: 'Supervised' },
              { value: 'autonomous', label: 'Autonomous' },
              { value: 'full-yolo', label: 'Full YOLO' }
            ]}
          />
          <p className="settings-help">
            {autonomy === 'supervised' ? 'You review worker command requests. Recovery is manual.'
              : autonomy === 'autonomous' ? 'The orchestrator uses YOLO and reviews eligible worker commands. Workers use Auto.'
              : autonomy === 'full-yolo' ? 'All members can run commands without approval. Use only in trusted Projects.'
              : 'Keep existing persona and provider settings.'}
            {(autonomy === 'autonomous' || autonomy === 'full-yolo') && ' A lost coordinator is replaced once. Provider support and explicit permission restrictions still apply.'}
          </p>
        </div>

        <div className="scheduler-form-field">
          <label htmlFor="team-default-planning">Default planning</label>
          <PopoverPicklist
            id="team-default-planning"
            ariaLabel="Squad default planning"
            searchable={false}
            value={defaultPlanning}
            onChange={(next) => setDefaultPlanning(next === 'infer' || next === 'provided' ? next : '')}
            options={[
              { value: '', label: 'Use the built-in default' },
              { value: 'infer', label: 'Infer plan from goal' },
              { value: 'provided', label: 'Plan provided in goal' }
            ]}
          />
          <p className="settings-help">
            Sets the planning mode when this Squad is picked in the composer or proposed by an agent.
          </p>
          <PrecedenceStrip settingKey="squad.planning" />
        </div>


        <div className="scheduler-form-field">
          <label htmlFor="team-launch-approval">Launch approval</label>
          <PopoverPicklist
            id="team-launch-approval"
            ariaLabel="Squad launch approval"
            searchable={false}
            value={launchApproval}
            onChange={(next) => setLaunchApproval(isLaunchApproval(next) ? next : '')}
            options={[
              { value: '', label: 'Use the Project setting' },
              { value: 'direct', label: 'Agents can launch directly if the Project allows' },
              { value: 'review', label: 'Review before launch' }
            ]}
          />
          <p className="settings-help">
            Review before launch stops an agent from starting this Squad on its own. It proposes the run
            and you press Launch from the Inbox. A Project set to Review before launch applies to this Squad
            whatever is chosen here. Launching from the composer, schedules and triggers is not affected.
          </p>
          <PrecedenceStrip settingKey="squad.launchApproval" />
        </div>


        {mcpRows.length > 0 && (
          <div className="scheduler-form-field" data-testid="team-mcp-summary">
            <label>MCP servers by member</label>
            <ul className="settings-help">
              {mcpRows.map((r) => (
                <li key={r.id} data-testid={`team-mcp-row-${r.id}`}>
                  {r.name}{r.orchestrator ? ' (orchestrator)' : ''}: {r.effective.join(', ')}
                  {r.effective.length === ALWAYS_ALLOWED_MCP_SERVERS.length ? ' (always-allowed only)' : ''}
                </li>
              ))}
            </ul>
            <p className="settings-help" data-testid="team-mcp-independent-note">
              Restrict skills and Restrict MCP servers are independent controls. A set MCP list decides the server set; the skills list does not add or remove servers.
            </p>
            {mcpRows.some((r) => r.missing.length > 0) && (
              <p className="settings-help" role="status" data-testid="team-mcp-missing-warning">
                Allowlisted MCP servers not available: {mcpRows.filter((r) => r.missing.length > 0).map((r) => `${r.name} (${r.missing.join(', ')})`).join('; ')}. You can still save; launches will warn until they are installed.
              </p>
            )}
            {allWorkersMcpRestricted && (
              <p className="settings-help" role="status" data-testid="team-mcp-requires-hardfail">
                Launch fails for work that Requires an MCP server no worker allows. Servers workers can reach: {workerReachableMcp.join(', ')}.
              </p>
            )}
          </div>
        )}

          </div>
        </details>

        <p className="settings-help persona-form-hint">
          Launching opens one tab per slot quantity — the orchestrator first,
          carrying the opening prompt. Saved to <code>~/.zcc/teams</code>.
        </p>
      </div>
      <footer className="modal-footer persona-form-footer">
        {(isUserTeam || isBuiltinTeam) && team ? (
          <button
            className="btn danger persona-form-delete"
            onClick={remove}
            title={isBuiltinTeam ? 'Reset to the built-in default' : 'Delete this squad'}
          >
            <Trash2 size={14} /> {isBuiltinTeam ? 'Reset' : 'Delete'}
          </button>
        ) : null}
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary"
          onClick={save}
          disabled={!canSave}
          title={!hasValidSlot ? 'Add at least one slot' : undefined}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </footer>
    </>
  );
}
