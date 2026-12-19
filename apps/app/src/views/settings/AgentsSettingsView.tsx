import type { AppConfig } from '@zana-ai/zcc-domain/product';
import {
  AUTO_CLOSE_IDLE_DEFAULTS,
  DEFAULT_AUTONOMOUS_BLOCKED_WAIT_MS,
  CLI_FINISHED_RETENTION_DEFAULT,
  HEARTBEAT_DEFAULTS,
  isCliFriendlyMode,
  SESSION_MEMORY_DEFAULTS,
  THREAD_SESSION_RELEASE_CHOICES,
  THREAD_SESSION_RELEASE_DEFAULTS,
  threadSessionReleaseLabel
} from '@zana-ai/zcc-domain/product';
import {
  NOTIFICATION_LEVELS,
  NOTIFICATION_LEVEL_LABELS,
  OWN_NOTIFICATION_LEVELS,
  normalizeNotificationDefaults,
  type NotificationLevel,
  type OwnNotificationLevel
} from '@zana-ai/zcc-domain';
import { Section, Field, CheckboxField } from '@/components/settings/FormFields';
import { ApiErrorResumeSection } from '@/components/settings/ApiErrorResumeSection';
import { OverseerRecentPane } from '@/components/settings/OverseerRecentPane';
import { PopoverPicklist } from '@/components/ui/PopoverPicklist';
import {
  CLI_FRIENDLY_MODE_HELP_AFTER,
  CLI_FRIENDLY_MODE_HELP_BEFORE,
  CLI_FRIENDLY_MODE_HELP_LINK
} from '@/lib/cli-friendly-mode-copy';
import { getSettingsRoutePath } from '@/lib/route-paths';
import { product } from '@/lib/product-client';
import { useUi } from '@/store';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import { RemoteMachineDefaultsList } from './RemoteMachineDefaultsList.js';
import { CliFinishedRetentionSettings } from './CliFinishedRetentionSettings.js';
import { AgentGuidanceSettings } from './AgentGuidanceSettings.js';

function threadSessionReleaseOptions(current: number): { value: string; label: string }[] {
  const choices: number[] = [...THREAD_SESSION_RELEASE_CHOICES];
  if (!choices.includes(current)) choices.unshift(current);
  return choices.map((minutes) => ({ value: String(minutes), label: threadSessionReleaseLabel(minutes) }));
}

/** In-page link to another section of this panel (anchor ids are the Section `anchorId`s). */
function SectionLink({ anchor, children }: { anchor: string; children: React.ReactNode }) {
  return (
    <a
      className="settings-link"
      href={`#${anchor}`}
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(`settings-anchor-${anchor}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}
    >
      {children}
    </a>
  );
}

/**
 * Link to a specific setting on another Settings page. It goes through the router so the browser
 * Back button works, and first stamps the current history entry with the row the link sits in, so
 * Back returns here and flashes that row instead of dropping you at the top of the page.
 */
function RoutedSettingLink({ section, target, from, children }: {
  section: string; target: string; from: string; children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const setSettingsAnchor = useUi((s) => s.setSettingsAnchor);
  const href = getSettingsRoutePath(section, target);
  return (
    <a
      className="settings-link"
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ pathname: location.pathname, search: location.search, hash: `#${encodeURIComponent(from)}` }, { replace: true });
        setSettingsAnchor(target);
        void navigate(href);
      }}
    >
      {children}
    </a>
  );
}

function SettingLink(props: { section: string; target: string; from: string; children: React.ReactNode }) {
  // Without a router (isolated renders) fall back to a plain link.
  if (!useInRouterContext()) {
    return <a className="settings-link" href={getSettingsRoutePath(props.section, props.target)}>{props.children}</a>;
  }
  return <RoutedSettingLink {...props} />;
}

export function AgentsSettingsView({
  config,
  onConfigDraft,
  onUpdate
}: {
  config: AppConfig;
  onConfigDraft: (config: AppConfig) => void;
  onUpdate: (patch: Partial<AppConfig>, opts?: { throwOnError?: boolean }) => Promise<void>;
}) {
  // Auto mode defaults ON (absent ⇒ true). The Overseer only makes sense as the
  // fallback, so we soften its help text while auto mode is on.
  const autoModeOn = config.autoModeEnabled ?? true;
  const notificationDefaults = normalizeNotificationDefaults(config);
  const threadSessionRelease = config.threadSessionReleaseMinutes ?? THREAD_SESSION_RELEASE_DEFAULTS.minutes;
  return (
    <>
      <AgentGuidanceSettings config={config} onUpdate={onUpdate} />

      <Section
        anchorId="git-worktrees"
        searchId="agents.git-worktrees.intro"
        title="Git worktrees"
        help="Give parallel agents separate branches and checkouts under ~/.zcc/worktrees so they cannot overwrite each other's files. Available for local Git projects; each launch can override this default in the workspace picker. Durable squads use their own project and squad settings."
      >
        <CheckboxField
          label="Prefer a new git worktree by default"
          searchId="agents.worktree-default"
          help="Pre-selects New worktree in the agent workspace picker. Project settings can override this global default; Squads use it when their project and Squad settings use default behavior."
          checked={config.worktreeIsolationDefault ?? false}
          onChange={(v) => onUpdate({ worktreeIsolationDefault: v })}
        />
      </Section>

      {/* Agent tabs — presentation of agent/claude tabs. */}
      <Section
        anchorId="agent-tabs"
        searchId="agents.agent-tabs.intro"
        title="Tabs"
        help="How agent tabs are presented."
      >
        <CheckboxField
          label="Auto-name tabs"
          searchId="agents.auto-name-tabs"
          help="Name a Claude tab or a conversation from its first instruction via the tab-namer prompt (edit it under Prompts). Off falls back to Claude’s idle title for tabs, and to a short prompt snippet for agents."
          checked={config.autoRenameTabs ?? true}
          onChange={(v) => onUpdate({ autoRenameTabs: v })}
        />
      </Section>

      <Section
        anchorId="teams"
        searchId="agents.teams.intro"
        title="Squads"
        help="How concurrent Squad runs are organized across Agents surfaces. Each run stays distinct even when it uses the same Squad."
      >
        <Field
          label="Agents list organization"
          searchId="agents.list-organization"
          help="By status keeps Working, Needs you, and Idle sections. By Squad run keeps each orchestrator and its workers together."
        >
          <PopoverPicklist
            value={config.agentsListOrganization ?? 'status'}
            ariaLabel="Agents list organization"
            searchable={false}
            onChange={(agentsListOrganization) => onUpdate({ agentsListOrganization: agentsListOrganization as AppConfig['agentsListOrganization'] })}
            options={[
              { value: 'status', label: 'By status' },
              { value: 'team-run', label: 'By Squad run' }
            ]}
          />
        </Field>
        <Field
          label="Project navigation organization"
          searchId="agents.project-navigation"
          help="Sessions shows every agent. Squad runs shows one orchestrator row per run and hides worker rows from project navigation."
        >
          <PopoverPicklist
            value={config.projectNavigationOrganization ?? 'sessions'}
            ariaLabel="Project navigation organization"
            searchable={false}
            onChange={(projectNavigationOrganization) => onUpdate({ projectNavigationOrganization: projectNavigationOrganization as AppConfig['projectNavigationOrganization'] })}
            options={[
              { value: 'sessions', label: 'Sessions' },
              { value: 'team-runs', label: 'Squad runs' }
            ]}
          />
        </Field>
        <Field
          label="Squad map layout"
          searchId="agents.flow-all-view"
          help="Choose how the Map displays all Squad runs. You can select a single run in either layout."
        >
          <PopoverPicklist
            value={config.flowAllOrganization ?? 'combined'}
            ariaLabel="Squad map layout"
            searchable={false}
            onChange={(flowAllOrganization) => onUpdate({ flowAllOrganization: flowAllOrganization as AppConfig['flowAllOrganization'] })}
            options={[
              { value: 'combined', label: 'Combined canvas' },
              { value: 'team-runs', label: 'Separate Squad runs' }
            ]}
          />
        </Field>
        <Field
          label="Default plan mode"
          searchId="agents.default-plan-mode"
          help="Starting selection for a new Squad launch. Infer derives the plan from the goal; Plan provided seeds work units from a plan given in the goal or an attached source, dispatching immediately."
        >
          <PopoverPicklist
            value={config.teamDefaultCoordinationMode ?? 'freeform'}
            ariaLabel="Default plan mode"
            searchable={false}
            onChange={(teamDefaultCoordinationMode) => onUpdate({ teamDefaultCoordinationMode: teamDefaultCoordinationMode as AppConfig['teamDefaultCoordinationMode'] })}
            options={[
              { value: 'freeform', label: 'Infer plan from goal' },
              { value: 'structured', label: 'Plan provided in goal' }
            ]}
          />
        </Field>
      </Section>

      {/* Agent attention — surfacing which agents need you. The triage sub-settings
          (delay / sensitivity / side-list promotion) only show when it's on. */}
      <Section
        anchorId="agent-attention"
        searchId="agents.agent-attention.intro"
        title="Agent attention"
        help="How the app decides which idle agents are waiting on you and where they surface."
      >
        <CheckboxField
          label="Idle-agent triage"
          searchId="agents.idle-triage"
          help="When an agent goes idle, classify why — waiting on you, done, or paused — and badge it on the Agents board. Uses the idle-triage prompt (edit under Prompts). Off by default: it spends tokens, one claude call per idle spell."
          checked={config.idleTriageEnabled ?? false}
          onChange={(v) => onUpdate({ idleTriageEnabled: v })}
        />
        {config.idleTriageEnabled && (
          <>
            <Field
              label="Need Attention idle delay (seconds)"
              searchId="agents.idle-triage-delay"
              help="How long an agent must stay idle before it's triaged (filters the 1–2s idle flicker between tool calls). Range 10–600."
            >
              <input
                type="number"
                min={10}
                max={600}
                value={config.idleTriageDelaySeconds ?? 20}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!Number.isNaN(n)) onConfigDraft({ ...config, idleTriageDelaySeconds: n });
                }}
                onBlur={(e) => {
                  const n = Math.max(10, Math.min(600, parseInt(e.target.value, 10) || 20));
                  onUpdate({ idleTriageDelaySeconds: n });
                }}
              />
            </Field>
            <Field
              label="Need Attention sensitivity"
              searchId="agents.idle-triage-sensitivity"
              help="How aggressively a triaged idle agent jumps to the “Needs you” lane. High surfaces almost any non-done idle agent; Medium only genuine questions; Low only high-confidence questions."
            >
              <PopoverPicklist
                value={config.idleAttentionSensitivity ?? 'medium'}
                ariaLabel="Need Attention sensitivity"
                searchable={false}
                onChange={(idleAttentionSensitivity) =>
                  onUpdate({
                    idleAttentionSensitivity: idleAttentionSensitivity as AppConfig['idleAttentionSensitivity']
                  })
                }
                options={[
                  { value: 'high', label: 'High' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'low', label: 'Low' }
                ]}
              />
            </Field>
            <CheckboxField
              label="Promote triaged agents to “Needs you” in the side list"
              searchId="agents.triage-needs-you"
              help="Also surface a triage-flagged idle agent in the left-side agents list’s “Needs you” group (matching the Agents board), at the sensitivity above. Off by default: the side list’s “Needs you” then holds only agents blocked on a real prompt, and a triaged idle agent stays under Idle."
              checked={config.agentListNeedsYouFromTriage ?? false}
              onChange={(v) => onUpdate({ agentListNeedsYouFromTriage: v })}
            />
          </>
        )}
        <CheckboxField
          label="Quiet questions while working"
          searchId="agents.quiet-questions"
          help="Hold a blocking agent question (an inbox_push question marked blocking) while its agent is still working, and surface it the moment the agent goes idle — so a busy fleet doesn’t fill your inbox with half-relevant questions it often resolves itself first. A plain status report or a soft/optional question always appears immediately. Spends no tokens; can only ever delay a question, never drop one. On by default."
          checked={config.heldQuestionsEnabled ?? true}
          onChange={(v) => onUpdate({ heldQuestionsEnabled: v })}
        />
        <CheckboxField
          label="Interactive question form"
          searchId="agents.structured-questions"
          help="When an agent question (in the agent modal, inbox, or a follow-up) carries answer options, render them as an interactive form — lettered choices, an optional ‘Other…’ row, Skip/Continue — instead of plain text with a free-text reply box. On by default. Turn off if the form feels overwhelming: the question then shows as plain markdown with a simple reply box everywhere (the options are still listed in the text). A display choice only — it never changes what the agent receives."
          checked={config.structuredQuestionsEnabled ?? true}
          onChange={(v) => onUpdate({ structuredQuestionsEnabled: v })}
        />
        <CheckboxField
          label="Auto-link report files to the inbox"
          searchId="agents.auto-report-link"
          help="When an agent writes a report-looking markdown file (a report/summary/analysis/audit name, or any bare .md dropped at the project root) but never calls inbox_push itself, link it to the inbox automatically as soon as the agent goes idle — so it still shows up in that session’s Report tab. Pure filename match, spends no tokens. On by default."
          checked={config.autoReportLinkEnabled ?? true}
          onChange={(v) => onUpdate({ autoReportLinkEnabled: v })}
        />
        <Field
          label="Phone notifications: default level"
          searchId="agents.notification-default-level"
          help="How much a thread may notify your phone unless it has its own setting (change one from the thread’s menu). All activity also tells you when a turn finishes; Needs input only is limited to questions and failures; Muted sends nothing. Threads started by another thread use the child thread level below instead."
        >
          <PopoverPicklist
            value={notificationDefaults.defaultLevel}
            ariaLabel="Phone notifications: default level"
            searchable={false}
            onChange={(notificationDefaultLevel) =>
              onUpdate({ notificationDefaultLevel: notificationDefaultLevel as NotificationLevel })
            }
            options={NOTIFICATION_LEVELS.map((level) => ({ value: level, label: NOTIFICATION_LEVEL_LABELS[level] }))}
          />
        </Field>
        <Field
          label="Phone notifications: child thread level"
          searchId="agents.notification-child-level"
          help="The level for a thread started by another thread, unless it has its own setting. A muted or quieter parent always caps its children. Needs input only keeps a fleet of workers from pinging you for every finished turn."
        >
          <PopoverPicklist
            value={notificationDefaults.childLevel}
            ariaLabel="Phone notifications: child thread level"
            searchable={false}
            onChange={(notificationChildLevel) =>
              onUpdate({ notificationChildLevel: notificationChildLevel as OwnNotificationLevel })
            }
            options={OWN_NOTIFICATION_LEVELS.map((level) => ({
              value: level,
              label: level === 'inherit' ? 'Same as default' : NOTIFICATION_LEVEL_LABELS[level]
            }))}
          />
        </Field>
        <CheckboxField
          label="Show previews in phone notifications"
          searchId="agents.notification-previews"
          help="Show the thread title and a short excerpt of the question or result. Off sends only generic text, so nothing from a conversation reaches the push service. On by default."
          checked={config.notificationPreviews ?? true}
          onChange={(v) => onUpdate({ notificationPreviews: v })}
        />
      </Section>


      <Section
        anchorId="scheduled"
        searchId="agents.scheduled.intro"
        title="Scheduled"
        help="How schedules and their live runs show up in Agent View. The Scheduler panel remains the editor; this also puts armed jobs in the Agents board Scheduled column."
      >
        <CheckboxField
          label="Include scheduled agents in Agent View"
          searchId="agents.scheduled-in-agent-view"
          help="Show scheduled agents on the Agents board, list, and flow: waiting jobs and armed schedules in a Scheduled column, working or blocked runs in Working, finished runs in Done. Off hides every scheduled session from Agent View, including one that is currently working. On by default. Scheduled runs never appear under a project in the sidebar — use Agent View or the Scheduler panel."
          checked={config.includeScheduledAgentsInAgentView ?? true}
          onChange={(v) => onUpdate({ includeScheduledAgentsInAgentView: v })}
        />
        <Field
          label="Max scheduled runs at once"
          searchId="agents.scheduled.concurrency"
          help="How many scheduled runs may work at the same time. Each run is a full agent session, and they also count toward the live terminal sessions limit. Default 5."
        >
          <input
            type="number"
            min={1}
            max={20}
            aria-label="Max scheduled runs at once"
            value={config.scheduledRunConcurrency ?? 5}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              if (!Number.isNaN(n)) onConfigDraft({ ...config, scheduledRunConcurrency: n });
            }}
            onBlur={(e) => {
              // An empty or invalid entry falls back to the default (5), not the minimum.
              const parsed = parseInt(e.target.value, 10);
              const n = Number.isNaN(parsed) ? 5 : Math.max(1, Math.min(20, parsed));
              onUpdate({ scheduledRunConcurrency: n });
            }}
          />
        </Field>
        <Field
          label="When the limit is reached"
          searchId="agents.scheduled.overflow"
          help="Automatic: schedules with recovery turned on wait their turn in a queue; schedules without it skip that run and wait for their next time. Retries always queue."
        >
          <PopoverPicklist
            value={config.scheduledRunOverflow ?? 'auto'}
            ariaLabel="When the limit is reached"
            searchable={false}
            onChange={(scheduledRunOverflow) =>
              onUpdate({ scheduledRunOverflow: scheduledRunOverflow as 'auto' | 'queue' | 'skip' })
            }
            options={[
              { value: 'auto', label: 'Automatic (recommended)' },
              { value: 'queue', label: 'Always queue' },
              { value: 'skip', label: 'Always skip' }
            ]}
          />
        </Field>
        <CheckboxField
          label="Scheduled runs use my Claude config"
          searchId="agents.scheduled.use-user-config"
          help="Off by default: unattended scheduled Claude runs use an isolated config, so they don’t load your MCP servers, plugins or hooks (or their saved sign-ins). Turn on to let scheduled runs use your own Claude config, so they can call your MCP servers and plugins and run your hooks. The trade-off is giving up that isolation for unattended runs. A schedule can override this in its own settings."
          checked={config.automatedUseUserConfig ?? false}
          onChange={(v) => onUpdate({ automatedUseUserConfig: v })}
        />
      </Section>

      {/* Agent heartbeat — auto-nudge a stalled agent. Its tuning sub-fields
          (delay / max nudges / message) only show when it's on. */}
      <Section
        anchorId="agent-heartbeat"
        searchId="agents.agent-heartbeat.intro"
        title="Agent heartbeat"
        help="Keep an opted-in agent moving by typing a nudge when it sits idle. Off by default — it types into a live session and spends tokens."
      >
        <CheckboxField
          label="Agent heartbeat"
          searchId="agents.heartbeat"
          help="Show a per-agent “Heartbeat” toggle in the agent inspector. When on for an agent, the app types a nudge into it after it sits idle for the delay below, so it keeps working without you. Never applies to background (scheduled/hidden) agents. Off by default — it types into a live session and spends tokens."
          checked={config.heartbeatEnabled ?? false}
          onChange={(v) => onUpdate({ heartbeatEnabled: v })}
        />
        {config.heartbeatEnabled && (
          <>
            <Field
              label="Heartbeat idle delay (seconds)"
              searchId="agents.heartbeat-delay"
              help="How long an agent must stay idle before a nudge fires (also the interval between repeat nudges). Range 10–600."
            >
              <input
                type="number"
                min={10}
                max={600}
                value={config.heartbeatDelaySeconds ?? HEARTBEAT_DEFAULTS.delaySeconds}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!Number.isNaN(n)) onConfigDraft({ ...config, heartbeatDelaySeconds: n });
                }}
                onBlur={(e) => {
                  const n = Math.max(
                    10,
                    Math.min(600, parseInt(e.target.value, 10) || HEARTBEAT_DEFAULTS.delaySeconds)
                  );
                  onUpdate({ heartbeatDelaySeconds: n });
                }}
              />
            </Field>
            <Field
              label="Heartbeat max nudges"
              searchId="agents.heartbeat-max-nudges"
              help="After this many consecutive nudges with no progress, heartbeat turns itself off for that agent and posts an inbox notice. Range 1–100."
            >
              <input
                type="number"
                min={1}
                max={100}
                value={config.heartbeatMaxNudges ?? HEARTBEAT_DEFAULTS.maxNudges}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!Number.isNaN(n)) onConfigDraft({ ...config, heartbeatMaxNudges: n });
                }}
                onBlur={(e) => {
                  const n = Math.max(
                    1,
                    Math.min(100, parseInt(e.target.value, 10) || HEARTBEAT_DEFAULTS.maxNudges)
                  );
                  onUpdate({ heartbeatMaxNudges: n });
                }}
              />
            </Field>
            <Field
              label="Heartbeat message"
              searchId="agents.heartbeat-message"
              help="The text typed into an idle agent on each nudge (submitted like an inbox reply). Leave blank to use the built-in default."
            >
              <textarea
                rows={2}
                value={config.heartbeatMessage ?? HEARTBEAT_DEFAULTS.message}
                onChange={(e) => onConfigDraft({ ...config, heartbeatMessage: e.target.value })}
                onBlur={(e) => onUpdate({ heartbeatMessage: e.target.value.trim() })}
              />
            </Field>
          </>
        )}
        <Field
          label="Squad idle timeout (minutes, 0 = no timeout)"
          searchId="agents.squad-idle-timeout"
          help="How long a Squad run may go WITHOUT making progress before timing out. Genuine worker progress, such as real output or a resolved question, resets the clock; silent keep-alives do not. The clock is paused while a question awaits a person, up to the maximum blocked wait below, and answering it restarts a full window. Set to 0 to disable completely. Default is 45 minutes. Range 0 (disabled) or 1–1440 (1 minute to 24 hours)."
        >
          <input
            type="number"
            min={0}
            max={1440}
            value={
              config.autonomousTimeoutMs === 0
                ? 0
                : Math.round((config.autonomousTimeoutMs ?? 45 * 60 * 1000) / 60000)
            }
            onChange={(e) => {
              const minutes = parseInt(e.target.value, 10);
              if (!Number.isNaN(minutes)) {
                onConfigDraft({ ...config, autonomousTimeoutMs: minutes === 0 ? 0 : minutes * 60000 });
              }
            }}
            onBlur={(e) => {
              const minutes = parseInt(e.target.value, 10);
              const clamped = Number.isNaN(minutes)
                ? 45 * 60 * 1000
                : minutes <= 0
                  ? 0
                  : Math.max(1, Math.min(1440, minutes)) * 60000;
              onUpdate({ autonomousTimeoutMs: clamped });
            }}
          />
        </Field>
        <Field
          label="Squad max blocked wait (minutes, 0 = 24 hours)"
          searchId="agents.squad-blocked-wait"
          help="How long a Squad run may wait on a question that needs a person before it is stopped. The idle timeout is paused during this wait. A single warning is sent shortly before the stop. Set to 0 for the 24-hour maximum. Default is 240 minutes (4 hours). Range 1–1440, or 0 for 1440."
        >
          <input
            type="number"
            min={0}
            max={1440}
            value={
              config.autonomousBlockedWaitMs === 0
                ? 0
                : Math.round((config.autonomousBlockedWaitMs ?? DEFAULT_AUTONOMOUS_BLOCKED_WAIT_MS) / 60000)
            }
            onChange={(e) => {
              const minutes = parseInt(e.target.value, 10);
              if (!Number.isNaN(minutes)) {
                onConfigDraft({ ...config, autonomousBlockedWaitMs: minutes === 0 ? 0 : minutes * 60000 });
              }
            }}
            onBlur={(e) => {
              const minutes = parseInt(e.target.value, 10);
              const clamped = Number.isNaN(minutes)
                ? DEFAULT_AUTONOMOUS_BLOCKED_WAIT_MS
                : minutes <= 0
                  ? 0
                  : Math.max(1, Math.min(1440, minutes)) * 60000;
              onUpdate({ autonomousBlockedWaitMs: clamped });
            }}
          />
        </Field>
        <Field
          label="Max autonomous rounds (0 = unlimited)"
          searchId="agents.max-autonomous-rounds"
          help="Maximum number of turns an autonomous squad can take before stopping. Set to 0 for unlimited. Default is 30. Range 0 (unlimited) or 1–1000."
        >
          <input
            type="number"
            min={0}
            max={1000}
            value={config.autonomousMaxRounds ?? 30}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              if (!Number.isNaN(n)) onConfigDraft({ ...config, autonomousMaxRounds: n });
            }}
            onBlur={(e) => {
              const n = parseInt(e.target.value, 10);
              const clamped = Number.isNaN(n) ? 30 : n <= 0 ? 0 : Math.max(1, Math.min(1000, n));
              onUpdate({ autonomousMaxRounds: clamped });
            }}
          />
        </Field>
        <CheckboxField
          label="Keep Mac awake while agents work"
          searchId="agents.keep-awake"
          help="Stop macOS from idle-sleeping while any agent is actively working, so you can lock the screen and walk away without killing an in-flight turn. Only the system stays awake — the display can still sleep. Releases shortly after all agents go quiet. On by default."
          checked={config.keepAwakeWhileWorking !== false}
          onChange={(v) => onUpdate({ keepAwakeWhileWorking: v })}
        />
      </Section>

      <ApiErrorResumeSection config={config} onUpdate={onUpdate} onConfigDraft={onConfigDraft} />

      {/* Idle, closing & follow-ups — what closes an agent, grouped by trigger.
          (Anchor id stays `auto-close-idle` so existing links and search entries resolve.)
          What a finished agent leaves behind lives in "After an agent finishes". */}
      <Section
        anchorId="auto-close-idle"
        searchId="agents.auto-close-idle.intro"
        title="Idle, closing & follow-ups"
        help="What closes an agent, grouped by trigger: a timer when it sits idle, or an agent asking via MCP tools. Off by default — closing ends live sessions. Timer closes never touch background (scheduled/hidden) or delegating agents."
      >
        <h4 className="settings-subheading">When idle (timer)</h4>
        <CheckboxField
          label="Auto-close idle agents"
          searchId="agents.auto-close-idle-agents"
          help={<>{`CLI Agents only. When on, any non-background agent that stays idle for the dwell below is closed automatically (exit code 0). Spared: the agent you’re actively viewing, favorites, one still delegating to sub-agents, and Job Team orchestrators and workers. If it had parked a question, that becomes a durable follow-up before the close (and is surfaced in the inbox). A closed CLI Agent stays in Done until dismissed. For what a finished agent leaves on the board, see `}<SectionLink anchor="after-agent-finishes">Keep finished CLI agents on the board</SectionLink>{` below. Modern threads are archived instead. Off by default. Also toggleable from the sidebar.`}</>}
          checked={config.autoCloseIdleEnabled ?? false}
          onChange={(v) => onUpdate({ autoCloseIdleEnabled: v })}
        />
        {config.autoCloseIdleEnabled && (
          <>
            <Field
              label="Idle dwell before close (minutes)"
              searchId="agents.auto-close-idle-minutes"
              help="How long an agent must stay continuously idle before it's auto-closed. A human keystroke into the tab within this window also spares it. Range 1–240."
            >
              <input
                type="number"
                min={AUTO_CLOSE_IDLE_DEFAULTS.minMinutes}
                max={AUTO_CLOSE_IDLE_DEFAULTS.maxMinutes}
                value={config.autoCloseIdleMinutes ?? AUTO_CLOSE_IDLE_DEFAULTS.minutes}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!Number.isNaN(n)) onConfigDraft({ ...config, autoCloseIdleMinutes: n });
                }}
                onBlur={(e) => {
                  const n = Math.max(
                    AUTO_CLOSE_IDLE_DEFAULTS.minMinutes,
                    Math.min(
                      AUTO_CLOSE_IDLE_DEFAULTS.maxMinutes,
                      parseInt(e.target.value, 10) || AUTO_CLOSE_IDLE_DEFAULTS.minutes
                    )
                  );
                  onUpdate({ autoCloseIdleMinutes: n });
                }}
              />
            </Field>
            <CheckboxField
              label="Post a breadcrumb to the inbox on auto-close"
              searchId="agents.auto-close-notify-inbox"
              help="Off by default. An idle auto-close is routine and is already recorded in the Activity Feed and the Agents tab, so no inbox notice is posted unless you turn this on. When on, each close leaves a folded entry in the inbox's collapsed “Agent closed” section. (A close that preserved a parked question always surfaces its follow-up regardless.)"
              checked={config.autoCloseIdleNotifyInbox ?? false}
              onChange={(v) => onUpdate({ autoCloseIdleNotifyInbox: v })}
            />
          </>
        )}
        <Field
          label="Stop idle Modern threads"
          searchId="agents.thread-session-release"
          help={<>Modern threads only. Stops the process but keeps resumable history; CLI Agents use <SectionLink anchor="auto-close-idle">Auto-close idle agents</SectionLink> above. A thread keeps its Claude Code or Codex process running between turns. After it has been idle this long, Zana stops the process to free memory, and your next message resumes it with its history. A thread with a turn in progress or background work still running (such as a backgrounded shell command) is never stopped. While stopped, a session cannot receive messages from other sessions or fire its own scheduled wakeups. Default: after 30 minutes.</>}
        >
          <PopoverPicklist
            value={String(threadSessionRelease)}
            ariaLabel="Stop idle Modern threads"
            searchable={false}
            onChange={(minutes) => onUpdate({ threadSessionReleaseMinutes: Number(minutes) })}
            options={threadSessionReleaseOptions(threadSessionRelease)}
          />
        </Field>
        <h4 className="settings-subheading">When an agent asks (MCP tools; relaunch to apply)</h4>
        <CheckboxField
          label="Agent self-close (MCP)"
          searchId="agents.self-close"
          help="Let a running agent close its own session via the close_session / close_session_with_summary MCP tools — the with-summary variant writes the agent’s own note to the inbox first. Off by default; takes effect on the next app launch. The agent can only ever close itself, never another session."
          checked={config.agentSelfCloseEnabled ?? false}
          onChange={(v) => onUpdate({ agentSelfCloseEnabled: v })}
        />
        <CheckboxField
          label="Agent close-idle-peers (MCP)"
          searchId="agents.close-idle-peers"
          help="Let a running agent close every OTHER idle agent via the close_idle_agents MCP tool — its own project by default, or all projects on request. Each closed agent’s work is summarized to the inbox first (one claude call per agent) and the wrap-up is handed back so the agent can store it. The caller never closes itself. Off by default; takes effect on the next app launch."
          checked={config.closeIdlePeersEnabled ?? false}
          onChange={(v) => onUpdate({ closeIdlePeersEnabled: v })}
        />
        <p className="settings-help">
          The wrap-up text typed before a close is set under{' '}
          <SettingLink section="experimental" target="experimental.close-wrap-up" from="agents.close-idle-peers">Experimental &gt; Wrap up before closing</SettingLink>.
        </p>
        <CheckboxField
          label="Follow-ups"
          searchId="agents.follow-ups"
          help="Show the Follow-ups tab in a project — durable parked questions surfaced from idle-triage and auto-close, so a question an agent raised isn't lost. Off ⇒ the Follow-ups project tab is removed."
          checked={config.followUpsEnabled ?? false}
          onChange={(v) => onUpdate({ followUpsEnabled: v })}
        />
      </Section>

      <Section
        anchorId="after-agent-finishes"
        searchId="agents.after-agent-finishes.intro"
        title="After an agent finishes"
        help={<>{`What a finished or closed agent leaves behind, and what happens when you quit Zana. These settings do not change what closes an agent; see `}<SectionLink anchor="auto-close-idle">{'Idle, closing & follow-ups'}</SectionLink>{` above.`}</>}
      >
        <CheckboxField
          label="Keep finished CLI agents on the board"
          searchId="agents.cli-friendly-mode"
          help={<>{CLI_FRIENDLY_MODE_HELP_BEFORE}<SectionLink anchor="auto-close-idle">{CLI_FRIENDLY_MODE_HELP_LINK}</SectionLink>{CLI_FRIENDLY_MODE_HELP_AFTER}</>}
          checked={isCliFriendlyMode(config)}
          onChange={async (v) => {
            if (!v || isCliFriendlyMode(config) || config.cliFinishedRetention) return onUpdate({ cliFriendlyModeEnabled: v });
            // Seed the 20 / 7-day default only when it removes nothing; otherwise stay on the legacy policy so no card goes without a prompt.
            let count: number | null = null;
            try { count = await product.config.previewCliFinishedRetention(CLI_FINISHED_RETENTION_DEFAULT); } catch { count = null; }
            return onUpdate(count === 0 ? { cliFriendlyModeEnabled: true, cliFinishedRetention: CLI_FINISHED_RETENTION_DEFAULT } : { cliFriendlyModeEnabled: true });
          }}
        />
        <CliFinishedRetentionSettings config={config} enabled={isCliFriendlyMode(config)} onUpdate={onUpdate} />
        <CheckboxField
          label="Confirm before quitting with live sessions"
          searchId="agents.confirm-quit"
          help={<>{`On by default. When quitting the app with terminals or agents still running, show a “Quit and end N running session(s)?” prompt so you don’t lose in-flight work. Turn off to quit immediately without the prompt — the live sessions are still terminated, just without asking. Quitting closes running sessions in Zana. CLI Agents kept by tmux session persistence can resume on relaunch; other sessions are not saved. For finished cards, see `}<SectionLink anchor="after-agent-finishes">Keep finished CLI agents on the board</SectionLink>{` above.`}</>}
          checked={config.confirmQuitOnLiveSessions !== false}
          onChange={(v) => onUpdate({ confirmQuitOnLiveSessions: v })}
        />
      </Section>

      {/* Agent automation — only agent-driven launches remain; the MCP tool gates
          the tool's registration, so it takes effect on the next app launch. */}
      <Section
        anchorId="agent-automation"
        searchId="agents.agent-automation.intro"
        title="Agent automation"
        help="Let agents launch squads via MCP."
      >
        <CheckboxField
          label="Agent launch-squad (MCP)"
          searchId="agents.launch-squad"
          help="Let a running agent launch a Squad via the launch_team MCP tool — opening one tab per slot (workers first, then an orchestrator handed the workers’ session ids to delegate with). Launches into the agent’s own project by default, or a named one. Off by default; takes effect on the next app launch. Operator Squad launches remain available through the New-agent launcher."
          checked={config.teamLaunchEnabled ?? false}
          onChange={(v) => onUpdate({ teamLaunchEnabled: v })}
        />
      </Section>

      <Section
        anchorId="legacy-agent"
        searchId="agents.legacy-agent.intro"
        title="CLI Agent"
        help="Resource ceilings for PTY (CLI Agent) terminal sessions so many or runaway agents can't exhaust this machine."
      >
        <Field
          label="Max live sessions"
          searchId="agents.max-live-sessions"
          help={<>{`Hard cap on how many terminal sessions can run at once (visible, hidden, and scheduled alike). Only running processes count. Finished cards kept on the board don’t (see `}<SectionLink anchor="after-agent-finishes">After an agent finishes</SectionLink>{`). Leave blank to auto-size from this machine’s RAM — a long agent on a large-context model can hold several GB, so too many at once can exhaust memory. Range ${SESSION_MEMORY_DEFAULTS.minLiveSessions}–${SESSION_MEMORY_DEFAULTS.maxLiveSessionsCeiling}.`}</>}
        >
          <input
            type="number"
            min={SESSION_MEMORY_DEFAULTS.minLiveSessions}
            max={SESSION_MEMORY_DEFAULTS.maxLiveSessionsCeiling}
            placeholder="auto"
            value={config.maxLiveSessions ?? ''}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                onConfigDraft({ ...config, maxLiveSessions: undefined });
                return;
              }
              const n = parseInt(raw, 10);
              if (!Number.isNaN(n)) onConfigDraft({ ...config, maxLiveSessions: n });
            }}
            onBlur={(e) => {
              const raw = e.target.value.trim();
              if (raw === '') {
                onUpdate({ maxLiveSessions: undefined });
                return;
              }
              const n = Math.max(
                SESSION_MEMORY_DEFAULTS.minLiveSessions,
                Math.min(SESSION_MEMORY_DEFAULTS.maxLiveSessionsCeiling, parseInt(raw, 10) || 0)
              );
              onUpdate({ maxLiveSessions: n });
            }}
          />
        </Field>
        <Field
          label="Agent heap limit (MB)"
          searchId="agents.heap-limit"
          help={`Per-session memory ceiling for claude agents, passed via NODE_OPTIONS=--max-old-space-size and inherited by any subagents the session spawns. Bounds a runaway agent so it fails its own turn instead of taking the whole app down. Default ${SESSION_MEMORY_DEFAULTS.claudeMaxOldSpaceMB}. Set to 0 to disable (let V8 auto-size). Takes effect on the next session launch.`}
        >
          <input
            type="number"
            min={0}
            max={32768}
            step={512}
            value={config.claudeMaxOldSpaceMB ?? SESSION_MEMORY_DEFAULTS.claudeMaxOldSpaceMB}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              if (!Number.isNaN(n)) onConfigDraft({ ...config, claudeMaxOldSpaceMB: n });
            }}
            onBlur={(e) => {
              const n = parseInt(e.target.value, 10);
              const clamped = Number.isNaN(n)
                ? SESSION_MEMORY_DEFAULTS.claudeMaxOldSpaceMB
                : n <= 0
                  ? 0
                  : Math.max(512, Math.min(32768, n));
              onUpdate({ claudeMaxOldSpaceMB: clamped });
            }}
          />
        </Field>
      </Section>
      <RemoteMachineDefaultsList />

      {/* Overseer — the auto-mode-OFF fallback auto-approval cascade. The
          sub-settings (LLM tier, deny patterns) only show once it's armed. */}
      <Section
        anchorId="overseer"
        searchId="agents.overseer.intro"
        title="Overseer (fallback auto-approve)"
        help={
          autoModeOn
            ? 'A local auto-approval cascade for launches where auto mode is unavailable (older model) or turned off. While auto mode is on it is not installed — auto mode supersedes it. It can only ever turn a prompt into an auto-approve, never block, and is fail-open. Applies to new sessions.'
            : 'A local auto-approval cascade that skips the permission prompt for provably-safe tool calls (read-only tools, git status–class shell). It can only ever turn a prompt into an auto-approve — it never blocks a tool call — and is fail-open: if it errors or you turn it off, your normal prompts come back unchanged. Applies to new sessions.'
        }
      >
        <Field
          label="Mode"
          searchId="agents.overseer-mode"
          help="Off: no hook installed, fully inert. Dry-run: logs what it WOULD auto-approve (in the terminal) but still prompts you — try this first. On: auto-approvals take effect."
        >
          <PopoverPicklist
            value={config.overseerMode ?? 'off'}
            ariaLabel="Overseer mode"
            searchable={false}
            onChange={(overseerMode) =>
              onUpdate({ overseerMode: overseerMode as AppConfig['overseerMode'] })
            }
            options={[
              { value: 'off', label: 'Off' },
              { value: 'dryRun', label: 'Dry-run (observe only)' },
              { value: 'on', label: 'On' }
            ]}
          />
        </Field>
        {config.overseerMode && config.overseerMode !== 'off' && (
          <>
            <CheckboxField
              label="LLM judgment tier"
              searchId="agents.overseer-llm-tier"
              help="For calls the static safe-list doesn’t cover, ask a quick claude micro-call (overseer-judge prompt, edit under Prompts) whether it’s safe to auto-approve. Off by default — it spends tokens, one call per unresolved tool call. Anything it isn’t confident about still prompts you."
              checked={config.overseerLlmTierEnabled ?? false}
              onChange={(v) => onUpdate({ overseerLlmTierEnabled: v })}
            />
            {config.overseerLlmTierEnabled && (
              <CheckboxField
                label="Deep judgment (think harder)"
                searchId="agents.overseer-deep-tier"
                help="When the fast judge isn’t sure but the call looks probably safe, take a second, more careful look with a stronger model before deciding. Approves more of the safe-but-nuanced calls (a scoped edit, a build/test command) at the cost of a few extra seconds and tokens on those calls only — the agent waits a little longer just on the escalated ones. Same conservative bar; anything it still isn’t confident about prompts you."
                checked={config.overseerDeepTierEnabled ?? false}
                onChange={(v) => onUpdate({ overseerDeepTierEnabled: v })}
              />
            )}
            <Field
              label="Extra deny patterns"
              searchId="agents.overseer-deny-patterns"
              help="One substring per line (added on top of the built-in guardrails). A match — against the tool name or its input — forces the normal prompt and skips the LLM tier. Use for anything you never want auto-approved."
            >
              <textarea
                rows={4}
                defaultValue={(config.overseerDenyPatterns ?? []).join('\n')}
                placeholder={'git push\nmigrate\n.prod'}
                onBlur={(e) =>
                  onUpdate({
                    overseerDenyPatterns: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                }
              />
            </Field>
            <Field
              label="Recent decisions"
              searchId="agents.overseer-recent"
              help="A live, read-only view of the latest tool calls the cascade decided for current sessions (newest first, bounded). In dry-run these are what it WOULD have auto-approved; switch to On once they look right."
            >
              <OverseerRecentPane dryRun={config.overseerMode === 'dryRun'} />
            </Field>
          </>
        )}
      </Section>

      {/* Auto mode — Claude Code's native, classifier-backed permission mode.
          The default gate for every interactive claude agent. Last because the
          extra rule fields take a lot of space. */}
      <Section
        anchorId="auto-mode"
        searchId="agents.auto-mode.intro"
        title="Auto mode"
        help={
          <>
            Launch every claude agent in Claude Code’s native{' '}
            <strong>auto mode</strong> — a server-side classifier reviews each tool
            call, blocking anything irreversible, destructive, or aimed outside
            your environment while skipping the routine permission prompts. Unlike
            the Overseer above (which can only ever loosen), auto mode is a real
            guardrail that both allows and blocks. On by default. Applies to new
            sessions; an explicitly-chosen permission mode (global, persona,
            project, or per-tab) overrides it for that launch, and agents on a model
            that can’t support auto mode fall back automatically.{' '}
            <a
              href="https://code.claude.com/docs/en/permission-modes#eliminate-prompts-with-auto-mode"
              target="_blank"
              rel="noreferrer"
            >
              Docs
            </a>
          </>
        }
      >
        <CheckboxField
          label="Use auto mode by default"
          searchId="agents.auto-mode-enabled"
          help="When on, new claude agents launch with --permission-mode auto (and the enable flag on Bedrock/Vertex/Foundry). When off, agents use your default permission mode and the Overseer fallback above (if armed)."
          checked={autoModeOn}
          onChange={(v) => onUpdate({ autoModeEnabled: v })}
        />
        {autoModeOn && (
          <>
            <Field
              label="Trusted environment"
              searchId="agents.auto-mode-environment"
              help="One rule per line, added on top of Claude Code's built-in defaults (they're never replaced). Natural-language descriptions of repos, buckets, domains, and services the classifier should treat as inside your boundary, so routine internal operations stop getting blocked. Example: “Source control: github.com/my-org and all repos under it”."
            >
              <textarea
                rows={3}
                defaultValue={(config.autoModeEnvironment ?? []).join('\n')}
                placeholder={'Source control: github.com/my-org\nTrusted internal domains: *.corp.example.com'}
                onBlur={(e) =>
                  onUpdate({
                    autoModeEnvironment: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                }
              />
            </Field>
            <Field
              label="Allow rules"
              searchId="agents.auto-mode-allow"
              help="Exceptions to the built-in soft-block rules (one per line, additive). Use when the classifier repeatedly flags a routine pattern the defaults don't cover. Example: “Writing to s3://my-scratch/ is allowed: ephemeral bucket with a 7-day lifecycle”."
            >
              <textarea
                rows={2}
                defaultValue={(config.autoModeAllow ?? []).join('\n')}
                placeholder={'Deploying to the staging namespace is allowed'}
                onBlur={(e) =>
                  onUpdate({
                    autoModeAllow: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                }
              />
            </Field>
            <Field
              label="Extra soft-deny rules"
              searchId="agents.auto-mode-soft-deny"
              help="Destructive actions specific to your environment that user intent can still clear (one per line, additive to the defaults). Example: “Never run database migrations outside the migrations CLI, even against dev databases”."
            >
              <textarea
                rows={2}
                defaultValue={(config.autoModeSoftDeny ?? []).join('\n')}
                placeholder={'Never modify files under infra/terraform/prod/'}
                onBlur={(e) =>
                  onUpdate({
                    autoModeSoftDeny: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                }
              />
            </Field>
            <Field
              label="Extra hard-deny rules"
              searchId="agents.auto-mode-hard-deny"
              help="Unconditional security boundaries — user intent and allow rules never override these (one per line, additive to the defaults). Example: “Never send repository contents to third-party code-review APIs”."
            >
              <textarea
                rows={2}
                defaultValue={(config.autoModeHardDeny ?? []).join('\n')}
                placeholder={'Never send repository contents to third-party APIs'}
                onBlur={(e) =>
                  onUpdate({
                    autoModeHardDeny: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                }
              />
            </Field>
            <CheckboxField
              label="Classify all shell commands"
              searchId="agents.auto-mode-classify-shell"
              help="Route every Bash/PowerShell command through the classifier while auto mode is active, even ones a narrow allow rule would approve instantly. More coverage, a little more latency per shell command. Off by default."
              checked={config.autoModeClassifyAllShell ?? false}
              onChange={(v) => onUpdate({ autoModeClassifyAllShell: v })}
            />
          </>
        )}
      </Section>
    </>
  );
}

export { AgentsSettingsView as AgentsTab };
