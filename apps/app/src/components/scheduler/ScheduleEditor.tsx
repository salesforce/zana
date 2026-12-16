import { product } from '../../lib/product-client.js';
import type { LaunchOptions } from '@zana-ai/zcc-domain/launch-options';
import { SquadLaunchSettings } from '../SquadLaunchSettings.js';
import React, { useMemo, useState } from 'react';
import { Sparkles, Copy } from 'lucide-react';
import { VALID_PROFILES } from '@zana-ai/zcc-domain/launch-provider';
import { useHarnessDescriptors } from '../../hooks/useHarnessDescriptors.js';
import { descriptorsForProject, isHiddenProfile, shownProfileId, shownProfileLabel } from '../../lib/harness-pickable.js';
import type {
  LaunchProfileId,
  ScheduledTask,
  ScheduleCreateInput,
  InboxNotifyLevel,
  Team,
  ScheduleCatchUp,
  ScheduleRetryPolicy
} from '@zana-ai/zcc-domain/product';
import { parseEvery, formatInterval } from '@zana-ai/zcc-domain/parse-every';
import { isValidCron, nextCronRuns } from '@zana-ai/zcc-domain/parse-cron';
import { useData, useUi, useScheduleGroups, upsertSchedulerTask } from '../../store.js';
import { ImprovePromptButton } from '../ImprovePromptButton.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { squadPicklistOption } from '../SquadTransportChip.js';
import { PROFILE_LABEL, INBOX_LEVELS, RETRY_CHOICES, missedRunChoices, scopeLabel, sourceLabel, type MissedRunChoiceValue } from './schedulerUtils.js';
import type { ScheduleSeed } from './schedule-seed.js';
import './schedule-runs.css';
import { platformShortcut } from '../../lib/platformShortcut.js';

type MissedRunChoice = MissedRunChoiceValue;

const PROFILES = VALID_PROFILES;

type UserConfigMode = 'inherit' | 'user' | 'isolated';

const USER_CONFIG_OPTIONS: Array<{ value: UserConfigMode; label: string }> = [
  { value: 'inherit', label: 'Use global setting' },
  { value: 'user', label: 'Use my Claude config' },
  { value: 'isolated', label: 'Isolated' }
];

/** Comma- or line-separated server names to a de-duplicated list. Main re-validates. */
function parseRequiredMcps(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((part) => part.trim()).filter(Boolean))];
}

function userConfigModeOf(value: boolean | undefined): UserConfigMode {
  return value === true ? 'user' : value === false ? 'isolated' : 'inherit';
}

export function ScheduleEditor({
  task,
  seed,
  lockedProjectId,
  readOnly = false,
  onSaved
}: {
  task: ScheduledTask | null;
  seed?: ScheduleSeed | null;
  lockedProjectId?: string | null;
  readOnly?: boolean;
  onSaved?: (scheduleId: string) => void;
}) {
  const projects = useData((s) => s.projects);
  const schedulerTab = useUi((s) => s.schedulerTab);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const selectedGroupId = useUi((s) => s.selectedGroupId);
  const groups = useScheduleGroups((s) => s.groups);
  const seededTask = seed?.kind === 'duplicate' ? seed.source : null;
  const seededTemplate = seed?.kind === 'template' ? seed.template : null;

  const [name, setName] = useState(
    task?.name
      ?? (seededTask ? `${seededTask.name} (copy)` : undefined)
      ?? seededTemplate?.defaults.name
      ?? seededTemplate?.name
      ?? ''
  );
  const [description, setDescription] = useState(
    task?.description
      ?? seededTask?.description
      ?? seededTemplate?.defaults.description
      ?? seededTemplate?.description
      ?? ''
  );
  const [projectId, setProjectId] = useState(
    task?.projectId
      ?? seededTask?.projectId
      ?? lockedProjectId
      ?? (schedulerTab === 'project' ? selectedProjectId : null)
      ?? projects[0]?.id
      ?? ''
  );
  const rawDescriptors = useHarnessDescriptors();
  // A remote project launches on another machine's binary, so it keeps the raw family names.
  const descriptors = useMemo(
    () => descriptorsForProject(rawDescriptors, projects.find((project) => project.id === projectId)),
    [rawDescriptors, projects, projectId]
  );
  const [profile, setProfile] = useState<LaunchProfileId>(
    task?.profile ?? seededTask?.profile ?? seededTemplate?.defaults.profile ?? 'claude'
  );
  const [runAs, setRunAs] = useState<'agent' | 'team'>(
    (task ?? seededTask)?.kind === 'team' ? 'team' : 'agent'
  );
  const [teamId, setTeamId] = useState(
    (task ?? seededTask)?.kind === 'team' ? (task ?? seededTask)?.teamId ?? '' : ''
  );
  const [planSource, setPlanSource] = useState<'provided' | 'infer'>(
    task?.planSource ?? seededTask?.planSource ?? 'infer'
  );
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamsError, setTeamsError] = useState(false);
  const seedCron = task?.schedule.cron ?? seededTask?.schedule.cron;
  const [cadenceMode, setCadenceMode] = useState<'interval' | 'cron'>(
    seedCron ? 'cron' : 'interval'
  );
  const [every, setEvery] = useState(
    task?.schedule.every ?? seededTask?.schedule.every ?? seededTemplate?.defaults.every ?? '1h'
  );
  const [cron, setCron] = useState(seedCron ?? '0 9 * * 1-5');
  const [tz, setTz] = useState(task?.schedule.tz ?? seededTask?.schedule.tz ?? '');
  const [prompt, setPrompt] = useState(
    task?.prompt ?? seededTask?.prompt ?? seededTemplate?.defaults.prompt ?? ''
  );
  const [inboxLevel, setInboxLevel] = useState<InboxNotifyLevel>(
    task?.inboxLevel ?? seededTask?.inboxLevel ?? 'quiet'
  );
  const [autoCloseOnFinish, setAutoCloseOnFinish] = useState<boolean>(
    task?.autoCloseOnFinish ?? seededTask?.autoCloseOnFinish ?? true
  );
  // 'inherit' = follow Settings > Agents > "Scheduled runs use my Claude config".
  const [userConfigMode, setUserConfigMode] = useState<UserConfigMode>(
    userConfigModeOf(task?.useUserConfig ?? seededTask?.useUserConfig)
  );
  const [requiredMcpsText, setRequiredMcpsText] = useState<string>(
    (task?.requiredMcps ?? seededTask?.requiredMcps ?? []).join(', ')
  );
  const [scope, setScope] = useState<'global' | 'project'>(() => {
    if (task?.source && task.source !== 'global') return 'project';
    if (seededTask?.source && seededTask.source !== 'global') return 'project';
    if (task === null && !seededTask && lockedProjectId) return 'project';
    if (task === null && !seededTask && schedulerTab === 'project' && selectedProjectId) {
      return 'project';
    }
    return 'global';
  });
  const [group, setGroup] = useState<string>(
    task?.group
      ?? seededTask?.group
      ?? (task === null && !seededTask && schedulerTab === 'group' ? selectedGroupId ?? '' : '')
  );
  // Missed-run and retry policies. A NEW schedule (including a copy of one on its
  // original rules) starts with "Run once"; an existing one without `catchUp`
  // keeps its original rules and shows them as such.
  const policySource = task ?? seededTask;
  const [missedChoice, setMissedChoice] = useState<MissedRunChoice>(
    task ? (task.catchUp ? task.catchUp.mode : 'original') : (seededTask?.catchUp?.mode ?? 'once')
  );
  // Number fields keep the raw text while typing; they are clamped on save.
  const [missedMax, setMissedMax] = useState<string>(String(policySource?.catchUp?.max ?? 3));
  const [retryOn, setRetryOn] = useState<boolean>(!!policySource?.retry);
  // Defaults match the recovery dialog: one retry, ten minutes later.
  const [retryAttempts, setRetryAttempts] = useState<string>(String(policySource?.retry?.attempts ?? 1));
  const [retryDelay, setRetryDelay] = useState<string>(String(policySource?.retry?.delayMinutes ?? 10));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [launchOptions, setLaunchOptions] = useState<LaunchOptions>(() => (task ?? seededTask)?.launchOptions ?? {});
  const launchGoal = [prompt, description, name].map(value => value.trim()).find(Boolean) ?? '';
  const previewKey = JSON.stringify([teamId, projectId, planSource, launchGoal, launchOptions]);
  const [launchValidity, setLaunchValidity] = useState<{ key: string; valid: boolean }>();
  const launchValid = launchValidity?.key === previewKey && launchValidity.valid;

  const isNew = task === null;
  const intervalMs = useMemo(() => parseEvery(every), [every]);
  const intervalValid = intervalMs !== null;
  const cronValid = useMemo(
    () => isValidCron(cron, tz.trim() || undefined),
    [cron, tz]
  );
  const cronPreview = useMemo(() => {
    if (cadenceMode !== 'cron' || !cronValid) return [];
    return nextCronRuns(cron, tz.trim() || undefined, 3, new Date());
  }, [cadenceMode, cronValid, cron, tz]);
  const cadenceValid = cadenceMode === 'cron' ? cronValid : intervalValid;
  const canSave = useMemo(
    () => !readOnly && name.trim().length > 0 && Boolean(projectId) && cadenceValid && (runAs === 'agent' || (Boolean(teamId) && launchValid)),
    [readOnly, name, projectId, cadenceValid, runAs, teamId, launchValid]
  );

  React.useEffect(() => {
    let active = true;
    void product.teams.list().then((nextTeams) => {
      if (active) { setTeams(nextTeams); setTeamsError(false); }
    }).catch(() => {
      if (active) { setTeams([]); setTeamsError(true); }
    });
    return () => { active = false; };
  }, []);

  const banner = (() => {
    if (seededTemplate) {
      return (
        <div className="scheduler-template-banner">
          <Sparkles size={14} />
          <span>
            Pre-filled from template <strong>{seededTemplate.name}</strong>{' '}
            <span className="scheduler-pill scheduler-pill--source">
              {sourceLabel(seededTemplate.source)}
            </span>
          </span>
        </div>
      );
    }
    if (seededTask) {
      return (
        <div className="scheduler-template-banner">
          <Copy size={14} />
          <span>
            Duplicating <strong>{seededTask.name}</strong> — change the name or
            project before saving.
          </span>
        </div>
      );
    }
    return null;
  })();

  const clampInt = (text: string, min: number, max: number) => {
    const n = parseInt(text, 10);
    return Math.max(min, Math.min(max, Number.isFinite(n) ? Math.round(n) : min));
  };
  const catchUpValue = (): ScheduleCatchUp | null =>
    missedChoice === 'original' ? null
      : missedChoice === 'all' ? { mode: 'all', max: clampInt(missedMax, 1, 10) }
        : { mode: missedChoice };
  const retryValue = (): ScheduleRetryPolicy | null =>
    retryOn ? { attempts: clampInt(retryAttempts, 1, 5), delayMinutes: clampInt(retryDelay, 1, 1440) } : null;
  const showPolicies = !readOnly && !task?.external;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      if (isNew) {
        const cadence =
          cadenceMode === 'cron'
            ? { cron: cron.trim(), tz: tz.trim() || undefined }
            : { every };
        const input: ScheduleCreateInput = {
          name: name.trim(),
          description: description.trim() || undefined,
          enabled: true,
          projectId,
          profile,
          kind: runAs,
          ...(runAs === 'team' ? { teamId, planSource, ...(Object.keys(launchOptions).length ? { launchOptions } : {}) } : {}),
          ...cadence,
          prompt: prompt.trim() || undefined,
          extraArgs: seededTemplate?.defaults.extraArgs ?? seededTask?.extraArgs,
          scope: scope === 'project' ? { projectId } : 'global',
          inboxLevel,
          autoCloseOnFinish,
          ...(userConfigMode === 'inherit' ? {} : { useUserConfig: userConfigMode === 'user' }),
          ...(parseRequiredMcps(requiredMcpsText).length > 0 ? { requiredMcps: parseRequiredMcps(requiredMcpsText) } : {}),
          group: scope === 'global' && group ? group : undefined,
          catchUp: catchUpValue(),
          retry: retryValue()
        };
        const result = await product.scheduler.create(input);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        upsertSchedulerTask(result.value);
        onSaved?.(result.value.id);
      } else {
        const isGlobalTask = !task!.source || task!.source === 'global';
        const cadence =
          cadenceMode === 'cron'
            ? { cron: cron.trim(), tz: tz.trim() || null }
            : { every };
        const result = await product.scheduler.update(task!.id, {
          name: name.trim(),
          description: description.trim(),
          projectId,
          profile,
          kind: runAs,
          teamId: runAs === 'team' ? teamId : null,
          planSource: runAs === 'team' ? planSource : null,
          launchOptions: runAs === 'team' && Object.keys(launchOptions).length ? launchOptions : null,
          ...cadence,
          prompt,
          inboxLevel,
          autoCloseOnFinish,
          useUserConfig: userConfigMode === 'inherit' ? null : userConfigMode === 'user',
          requiredMcps: parseRequiredMcps(requiredMcpsText).length > 0 ? parseRequiredMcps(requiredMcpsText) : null,
          catchUp: catchUpValue(),
          retry: retryValue(),
          ...(isGlobalTask ? { group: group || null } : {})
        });
        if (!result.ok) {
          setError(result.message);
          return;
        }
        onSaved?.(task!.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const disabled = readOnly;

  return (
    <form
      className="schedule-editor"
      data-testid="schedule-editor"
      aria-label={
        isNew
          ? seededTemplate
            ? `New schedule · ${seededTemplate.name}`
            : seededTask
              ? 'Duplicate schedule'
              : 'New schedule'
          : 'Edit schedule'
      }
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
        event.preventDefault();
        if (canSave && !saving) void save();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {banner}
      {readOnly ? (
        <p className="scheduler-readonly-note">
          Read-only — manage with Claude Code (e.g. /loop, or cancel from the session that created it).
        </p>
      ) : null}
      <div className="scheduler-form-field">
        <label htmlFor="sched-name">Name</label>
        <input
          id="sched-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus={!readOnly}
          disabled={disabled}
          placeholder="Morning standup digest"
        />
      </div>
      <div className="scheduler-form-field">
        <label htmlFor="sched-desc">Description <span className="scheduler-form-optional">(optional)</span></label>
        <input
          id="sched-desc"
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={disabled}
        />
      </div>
      <div className="scheduler-form-field">
        <label htmlFor="sched-run-as">Run as</label>
        <PopoverPicklist
          id="sched-run-as"
          ariaLabel="Run as"
          value={runAs}
          searchable={false}
          disabled={disabled}
          onChange={(nextRunAs) => setRunAs(nextRunAs as 'agent' | 'team')}
          options={[
            { value: 'agent', label: 'Agent' },
            { value: 'team', label: 'Squad' }
          ]}
        />
      </div>
      <div className="scheduler-form-row">
        <div className="scheduler-form-field">
          <label htmlFor="sched-project">Project</label>
          <PopoverPicklist
            id="sched-project"
            ariaLabel="Project"
            value={projectId}
            onChange={setProjectId}
            placeholder="Choose project"
            searchPlaceholder="Search projects"
            options={projects.map((project) => ({ value: project.id, label: project.name }))}
          />
        </div>
        {runAs === 'agent' ? (
          <div className="scheduler-form-field">
            <label htmlFor="sched-profile">Launch profile</label>
            <PopoverPicklist
              id="sched-profile"
              ariaLabel="Launch profile"
              value={shownProfileId(profile, descriptors)}
              searchable={false}
              onChange={(nextProfile) => setProfile(nextProfile as LaunchProfileId)}
              options={PROFILES.filter((row) => !isHiddenProfile(row, descriptors)).map((row) => ({ value: row, label: shownProfileLabel(row, descriptors) }))}
            />
          </div>
        ) : null}
      </div>
      {runAs === 'team' ? (
        <div className="scheduler-form-field">
          <label htmlFor="sched-team">Squad</label>
          <PopoverPicklist
            id="sched-team"
            ariaLabel="Squad"
            value={teamId}
            disabled={disabled}
            onChange={setTeamId}
            placeholder="Choose squad"
            searchPlaceholder="Search squads"
            options={teams.map((team) => squadPicklistOption(team))}
          />
          <p className="modal-hint">Runs this schedule as a durable squad job.</p>
          {teamsError ? (
            <p className="modal-error" role="alert">Could not load squads. Close and reopen this form to retry.</p>
          ) : teams.length === 0 ? (
            <p className="modal-hint">No squads available. Create one in Squads first.</p>
          ) : null}
        </div>
      ) : null}
      {runAs === 'team' ? (
        <div className="scheduler-form-field">
          <label htmlFor="sched-plan-source">Squad planning</label>
          <PopoverPicklist
            id="sched-plan-source"
            ariaLabel="Squad planning"
            value={planSource}
            searchable={false}
            disabled={disabled}
            onChange={(value) => setPlanSource(value as typeof planSource)}
            options={[
              { value: 'infer', label: 'Infer plan from goal' },
              { value: 'provided', label: 'Plan provided in goal' }
            ]}
          />
        </div>
      ) : null}
      {runAs === 'team' ? (
        <div className="scheduler-form-field">
          <SquadLaunchSettings teamId={teamId} projectId={projectId} goal={launchGoal}
            coordinationMode={planSource === 'provided' ? 'structured' : 'freeform'} value={launchOptions}
            onChange={setLaunchOptions} disabled={disabled} onValidityChange={(valid) => setLaunchValidity({ key: previewKey, valid })} />
        </div>
      ) : null}
      {isNew ? (
        <div className="scheduler-form-field">
          <label>Scope</label>
          <div className="scheduler-scope-picker" role="radiogroup">
            <label className={`scheduler-scope-option ${scope === 'global' ? 'is-active' : ''}`}>
              <input
                type="radio"
                name="sched-scope"
                checked={scope === 'global'}
                disabled={disabled}
                onChange={() => setScope('global')}
              />
              <div className="scheduler-scope-option-body">
                <span className="scheduler-scope-title">Global</span>
                <span className="scheduler-scope-hint">~/.zcc/schedules — visible across the app</span>
              </div>
            </label>
            <label className={`scheduler-scope-option ${scope === 'project' ? 'is-active' : ''}`}>
              <input
                type="radio"
                name="sched-scope"
                checked={scope === 'project'}
                disabled={disabled}
                onChange={() => setScope('project')}
              />
              <div className="scheduler-scope-option-body">
                <span className="scheduler-scope-title">Project</span>
                <span className="scheduler-scope-hint">
                  &lt;project&gt;/.zcc/schedules — checked in with the repo
                </span>
              </div>
            </label>
          </div>
        </div>
      ) : (
        <div className="scheduler-form-field">
          <label>Scope</label>
          <div className="scheduler-scope-readonly">
            <span className="scheduler-pill scheduler-pill--source">
              {scopeLabel(task, projects)}
            </span>
            <span className="scheduler-form-optional">
              Move the JSON file by hand to change scope.
            </span>
          </div>
        </div>
      )}
      {scope === 'global' && (
        <div className="scheduler-form-field">
          <label htmlFor="sched-group">
            Group <span className="scheduler-form-optional">(optional)</span>
          </label>
          <PopoverPicklist
            id="sched-group"
            ariaLabel="Group"
            value={group}
            onChange={setGroup}
            options={[
              { value: '', label: 'Ungrouped' },
              ...groups.map((item) => ({ value: item.id, label: item.name })),
              ...(group && !groups.some((item) => item.id === group)
                ? [{ value: group, label: `${group} (deleted)` }]
                : [])
            ]}
          />
          <p className="modal-hint">
            Sort this schedule into a Personal / Work bucket. Manage groups
            from the Groups button in the Scheduler header.
          </p>
        </div>
      )}
      <div className="scheduler-form-field">
        <label>Cadence</label>
        <div className="settings-scope-toggle" role="tablist" aria-label="Cadence mode">
          <button
            type="button"
            role="tab"
            aria-selected={cadenceMode === 'interval'}
            className={cadenceMode === 'interval' ? 'active' : ''}
            disabled={disabled}
            onClick={() => setCadenceMode('interval')}
          >
            Interval
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={cadenceMode === 'cron'}
            className={cadenceMode === 'cron' ? 'active' : ''}
            disabled={disabled}
            onClick={() => setCadenceMode('cron')}
          >
            Cron
          </button>
        </div>
        {cadenceMode === 'interval' ? (
          <>
            <input
              id="sched-every"
              type="text"
              value={every}
              onChange={(e) => setEvery(e.target.value)}
              placeholder="5m, 1h, 24h"
              disabled={disabled}
              className={every.trim() && !intervalValid ? 'is-invalid' : ''}
            />
            {every.trim() ? (
              intervalValid ? (
                <p className="scheduler-interval-feedback scheduler-interval-feedback--ok">
                  ≈ every {formatInterval(intervalMs!)}
                </p>
              ) : (
                <p className="scheduler-interval-feedback scheduler-interval-feedback--err">
                  Invalid format. Use units: <code>s</code>, <code>m</code>, <code>h</code>, <code>d</code> (e.g. <code>1h30m</code>).
                </p>
              )
            ) : (
              <p className="modal-hint">Minimum 1 minute. Examples: <code>5m</code>, <code>1h</code>, <code>1h30m</code>, <code>24h</code>.</p>
            )}
          </>
        ) : (
          <>
            <input
              id="sched-cron"
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="0 9 * * 1-5"
              spellCheck={false}
              disabled={disabled}
              className={cron.trim() && !cronValid ? 'is-invalid' : ''}
            />
            <input
              id="sched-tz"
              type="text"
              value={tz}
              onChange={(e) => setTz(e.target.value)}
              placeholder="Timezone (optional, e.g. Europe/Paris)"
              spellCheck={false}
              disabled={disabled}
              style={{ marginTop: 6 }}
            />
            {cron.trim() && !cronValid ? (
              <p className="scheduler-interval-feedback scheduler-interval-feedback--err">
                Invalid cron. 5 fields: <code>min hour day-of-month month day-of-week</code> (e.g. <code>0 9 * * 1-5</code> = weekdays at 09:00).
              </p>
            ) : cronPreview.length > 0 ? (
              <p className="scheduler-interval-feedback scheduler-interval-feedback--ok">
                Next: {cronPreview.map((d) => d.toLocaleString()).join(' · ')}
              </p>
            ) : (
              <p className="modal-hint">
                Wall-clock schedule. Note: fires only while the app is running — a slot missed while closed runs once on next launch.
              </p>
            )}
          </>
        )}
      </div>
      <div className="scheduler-form-field">
        <label htmlFor="sched-prompt">Initial prompt <span className="scheduler-form-optional">(optional)</span></label>
        <textarea
          id="sched-prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={8}
          disabled={disabled}
          placeholder="Passed to the spawned terminal as the initial prompt."
        />
        {!readOnly ? <ImprovePromptButton value={prompt} onChange={setPrompt} /> : null}
      </div>
      <div className="scheduler-form-field">
        <label>Inbox notifications</label>
        <div className="scheduler-scope-picker" role="radiogroup">
          {INBOX_LEVELS.map(({ value, title, hint }) => (
            <label
              key={value}
              className={`scheduler-scope-option ${inboxLevel === value ? 'is-active' : ''}`}
            >
              <input
                type="radio"
                name="sched-inbox-level"
                checked={inboxLevel === value}
                disabled={disabled}
                onChange={() => setInboxLevel(value)}
              />
              <div className="scheduler-scope-option-body">
                <span className="scheduler-scope-title">{title}</span>
                <span className="scheduler-scope-hint">{hint}</span>
              </div>
            </label>
          ))}
        </div>
      </div>
      <div className="scheduler-form-field">
        <label
          className="scheduler-checkbox-row"
          title={
            profile === 'shell'
              ? 'Only available for claude profiles — a shell has no "finished" signal.'
              : undefined
          }
        >
          <input
            type="checkbox"
            checked={autoCloseOnFinish && profile !== 'shell'}
            disabled={disabled || profile === 'shell'}
            onChange={(e) => setAutoCloseOnFinish(e.target.checked)}
          />
          <span>
            Auto-close when finished
            <span className="scheduler-form-optional">
              {' '}— close the terminal once Agent finishes responding
              (via a Stop hook). Otherwise the tab stays open.
            </span>
          </span>
        </label>
      </div>
      <div className="scheduler-form-field">
        <label htmlFor="sched-use-user-config">Claude config for this schedule</label>
        <PopoverPicklist
          id="sched-use-user-config"
          ariaLabel="Claude config for this schedule"
          value={userConfigMode}
          searchable={false}
          disabled={disabled || profile === 'shell'}
          onChange={(next) => setUserConfigMode(next as UserConfigMode)}
          options={USER_CONFIG_OPTIONS}
        />
        <p className="modal-hint">
          Use my Claude config lets this unattended run use your MCP servers, plugins and hooks (and their saved
          sign-ins) instead of the isolated config. Isolated never does. Use global setting follows Settings, Agents,
          Scheduled.
        </p>
      </div>
      {profile !== 'shell' && userConfigMode !== 'user' ? (
        <div className="scheduler-form-field">
          <label htmlFor="sched-required-mcps">
            Required MCP servers <span className="scheduler-form-optional">(optional)</span>
          </label>
          <textarea
            id="sched-required-mcps"
            rows={2}
            value={requiredMcpsText}
            onChange={(e) => setRequiredMcpsText(e.target.value)}
            disabled={disabled}
            placeholder="slack, github"
          />
          <p className="modal-hint">The run fails clearly if one of these isn't available in the isolated config.</p>
        </div>
      ) : null}
      {showPolicies ? (
        <>
          <div className="scheduler-form-field">
            <label>Missed runs</label>
            <p className="modal-hint">When a scheduled time passes while the computer sleeps or Zana is closed.</p>
            <div className="scheduler-scope-picker" role="radiogroup" aria-label="Missed runs">
              {missedRunChoices(cadenceMode, !isNew).map(({ value, title, hint }) => (
                <label key={value} className={`scheduler-scope-option ${missedChoice === value ? 'is-active' : ''}`}>
                  <input
                    type="radio"
                    name="sched-missed"
                    value={value}
                    checked={missedChoice === value}
                    disabled={disabled}
                    onChange={() => setMissedChoice(value)}
                  />
                  <div className="scheduler-scope-option-body">
                    <span className="scheduler-scope-title">{title}</span>
                    <span className="scheduler-scope-hint">{hint}</span>
                  </div>
                </label>
              ))}
            </div>
            {missedChoice === 'all' ? (
              <div className="schedule-policy-inline">
                <span aria-hidden>Up to</span>
                <input
                  id="sched-missed-max"
                  className="settings-input"
                  type="number"
                  min={1}
                  max={10}
                  aria-label="Missed runs to catch up"
                  value={missedMax}
                  disabled={disabled}
                  onChange={(e) => setMissedMax(e.target.value)}
                  onBlur={() => setMissedMax(String(clampInt(missedMax, 1, 10)))}
                />
                <span aria-hidden>missed times</span>
              </div>
            ) : null}
          </div>
          <div className="scheduler-form-field">
            <label>Auto-retry</label>
            <div className="scheduler-scope-picker" role="radiogroup" aria-label="Auto-retry">
              {RETRY_CHOICES.map(({ value, title, hint }) => (
                <label key={value} className={`scheduler-scope-option ${(retryOn ? 'on' : 'off') === value ? 'is-active' : ''}`}>
                  <input
                    type="radio"
                    name="sched-retry"
                    value={value}
                    checked={(retryOn ? 'on' : 'off') === value}
                    disabled={disabled}
                    onChange={() => setRetryOn(value === 'on')}
                  />
                  <div className="scheduler-scope-option-body">
                    <span className="scheduler-scope-title">{title}</span>
                    <span className="scheduler-scope-hint">{hint}</span>
                  </div>
                </label>
              ))}
            </div>
            {retryOn ? (
              <div className="schedule-policy-inline">
                <span aria-hidden>Up to</span>
                <input
                  id="sched-retry-attempts"
                  className="settings-input"
                  type="number"
                  min={1}
                  max={5}
                  aria-label="Retry attempts"
                  value={retryAttempts}
                  disabled={disabled}
                  onChange={(e) => setRetryAttempts(e.target.value)}
                  onBlur={() => setRetryAttempts(String(clampInt(retryAttempts, 1, 5)))}
                />
                <span aria-hidden>times, waiting</span>
                <input
                  id="sched-retry-delay"
                  className="settings-input"
                  type="number"
                  min={1}
                  max={1440}
                  aria-label="Minutes to wait between retries"
                  value={retryDelay}
                  disabled={disabled}
                  onChange={(e) => setRetryDelay(e.target.value)}
                  onBlur={() => setRetryDelay(String(clampInt(retryDelay, 1, 1440)))}
                />
                <span aria-hidden>minutes first</span>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
      {error && <div className="modal-error">{error}</div>}
      {!readOnly ? (
        <div className="schedule-editor-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={!canSave || saving}
            title={canSave ? platformShortcut('⌘+Enter to save') : 'Fix the errors above'}
          >
            {saving ? 'Saving…' : isNew ? 'Create schedule' : 'Save changes'}
          </button>
        </div>
      ) : null}
    </form>
  );
}
