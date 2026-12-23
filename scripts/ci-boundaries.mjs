import { existsSync } from 'node:fs';

/** Conservative ownership map: changed production seams run their real app tests. */
export function boundarySpecs(paths) {
  const specs = new Set();
  const add = (...names) => names.forEach(name => specs.add(`e2e/${name}.spec.ts`));
  for (const path of paths) {
    // Dependency preparation must prove Electron and both standalone browsers.
    if (/check-electron-linux-deps|^\.github\/workflows\/(ci|release)\.yml$/.test(path)) add('contextual-help', 'mobile-composer-layout');
    // A changed test must verify itself, including CI-only regression repairs.
    if (/^e2e\/[^/]+\.spec\.ts$/.test(path) && existsSync(path)) specs.add(path);
    if (/^(apps\/|packages\/|plugins\/|e2e\/|scripts\/.*(electron|e2e|build)|electron\.vite|package\.json|pnpm-lock)/.test(path)) add('smoke');
    if (/threads|thread-view|agent-runtime|provider-bridge|provider-(acp|codex)|host-hub|control-sdk/.test(path)) add('thread-plan-ux', 'thread-refresh-progress', 'provider-bridge-framing', 'thread-loading');
    if (/plugin-host-artifact|plugin-service|build-plugin-host|prepare-plugin-runtime|before-pack-plugins|provider-(acp|codex|claude-code)|electron-builder|release\.yml/.test(path)) add('packaged-provider-startup');
    if (/plugin-recovery|plugin-service|DevelopmentView|before-pack-plugins|release\.yml/.test(path)) add('development-recovery');
    if (/thread-peer-|host-peer-tools|peer-tool-|peer-tools-api|cli-peer-delivery|PeerMessage|peer-message|deferred-thread-messages/.test(path)) add('thread-peer-communication');
    if (/conversation-(pruning|output|history-maintenance)/.test(path)) add('thread-history-pruning');
    if (/inbox|feed-categories/.test(path)) add('inbox-read-persistence');
    if (/plugins\/tasks\//.test(path)) add('tasks-bb-parity', 'mobile-tasks');
    if (/terminal|pty|runtime-host-environment/.test(path)) add('terminals', 'terminal-view-navigation');
    if (/monaco|editor|App\.tsx/.test(path)) add('thread-diff-workbench', 'renderer-resource-budget');
    if (/timeline|thread-store|renderer-resource-budget/.test(path)) add('renderer-resource-budget');
    if (/job-team|execution-routing|execution-service/.test(path)) add('job-team-launch-ui', 'cli-agent-job-team-run', 'modern-owner-job-team-run');
    if (/harness\/|(?:^|\/)pty\.ts$/.test(path)) add('job-team-launch-ui', 'cli-agent-job-team-run', 'modern-owner-job-team-run');
    if (/control-plane|control-client/.test(path)) add('plugin-authoring-live', 'job-team-launch-ui', 'cli-agent-job-team-run', 'modern-owner-job-team-run');
    // OBL-004: the native tool policy relay, hook route and runtime channel. 2.3.4 shipped
    // denying every Claude PTY tool call because no spec drove this path.
    if (/native-tool|harness\/(claude\/hooks|codex\/provider)|services\/mcp\/mcp-server|utility-entry|runtime-supervisor|fixtures\/plugins\/platform-hooks-probe/.test(path)) add('native-tool-policy-pty', 'platform-hooks-probe-fixture');
    if (/enroll-runtime|machine-auth|desktop-host-enrollment|enroll-host-utility|utility-entry|runtime-supervisor|static-host/.test(path)) add('desktop-enrollment-port-churn', 'runtime-recovery');
    // #421: StopFailure hook, resume service, wiring, IPC and the Settings section.
    if (/harness\/claude\/(hooks|interaction-hooks)|followups\/api-error-resume|api-error-resume-wiring|ipc\/api-error-resume|ApiErrorResumeSection/.test(path)) add('api-error-resume');
    // #416: a Squad engineer that stops on an API error is nudged, restarted, then handed to the user.
    if (/services\/execution\/(worker-api-error-recovery|service|store|projection)\.ts|squad-worker-restart|worker-api-error-recovery-wiring|api-error-resume-wiring|harness\/claude\/interaction-hooks|ExecutionJobDetails/.test(path)) add('job-team-api-error-recovery');
    if (/build-plugin-(app|server)\.ts/.test(path)) add('plugin-authoring-live');
    if (/^(?:plugins\/agent-sounds\/|apps\/app\/src\/plugins\/(?:agent-activity|PluginContentScriptsHost)\.|packages\/plugin-sdk\/src\/(?:app-contract|app)\.ts$)/.test(path)) add('sound-studio-plugin');
    if (/^(?:apps\/desktop\/src\/native\/agent-sound|apps\/app\/src\/views\/settings\/(?:AgentSoundSettings|NotificationsSettingsView)|apps\/app\/src\/plugins\/notification-sounds|packages\/domain\/src\/notification-sounds)/.test(path)) add('agent-notification-sounds', 'custom-notification-sounds');
    if (/^(?:apps\/app\/src\/plugins\/(?:notification-sounds|PluginContentScriptsHost)|apps\/app\/src\/views\/settings\/NotificationsSettingsView|packages\/plugin-sdk\/src\/(?:app-contract|internal\/plugin-app-collector))/.test(path)) add('notification-sound-providers');
    if (/plugins\/design-docs\/src\/server\/(sync-store|peer-protocol)|(?:^|\/)isolated-plugin-runtime|e2e\/fixtures\/peer-design-docs-worker/.test(path)) add('peer-data-boundary');
    // The bundled Slack plugin and the Connect/Slack service it talks to had no owner: neither Slack spec ran in CI, so the
    // diagram render path (`imageRetries`) was covered only by a local run.
    if (/^(?:plugins\/slack-bridge-2ff2\/|website\/(?:connect|slack)\/|e2e\/fixtures\/slack-diagram-browser)/.test(path)) add('slack-builtin', 'slackbot-mcp');
    // #860: `sdk.cliAgents` state cache, fan-out, feed, the main-side re-seed and the probe plugin.
    if (/services\/cli-agents\/|plugins\/plugin-cli-agents|agent-status-reseed|runtime-product-events|product-event-forwarder|fixtures\/plugins\/cli-agents-probe|plugin-sdk\/src\/testing\/fake-cli-agents/.test(path)) add('plugin-cli-agents');
    // #860: resume validation (main ownership gate, host-daemon history index, HTTP route) is only exercised by this spec.
    if (/resume-session-validation|cli-agents-api|cli-agent-ops|native-conversation-index|provider-session|resume-session-id/.test(path)) add('cli-agents-http-resume');
    if (/opencode/.test(path)) add('opencode-launch-boundary');
    if (/desktop-browser/.test(path)) add('desktop-browser-broker');
    if (/mobile-relay|mobile\/|mobile-/.test(path)) add('mobile-shell', 'mobile-relay-upload');
    if (/services\/scheduler\/|components\/scheduler\/|views\/scheduler\/|schedule-health|schedule-skipped|ipc\/scheduler\.ts|scheduler-resume-run/.test(path)) add('scheduler-self-healing', 'scheduler-overview', 'scheduler-detail', 'scheduler-cron', 'scheduler-resume-latest-run');
    if (/squad-proposal|squad-worktree-runtime|squad-session-lifecycle|SquadEditor|team-store|TeamComposer|register-teams-mcp-tool|InboxDetail|(?:^|\/)AgentLauncher\.tsx|ExecutionJobDetails|modern-team-launch-tools|ipc\/execution-board|services\/execution\/(store|projection|source-policy|source-registry)/.test(path)) add('squad-proposal-flow', 'job-team-launch-ui');
    if (/squad-proposal|squad-worktree-runtime|squad-session-lifecycle|SquadEditor|team-store|TeamComposer|register-teams-mcp-tool|InboxDetail|(?:^|\/)AgentLauncher\.tsx|ExecutionJobDetails|modern-team-launch-tools|ipc\/execution-board|services\/execution\/(store|projection|execution-mcp-tool)/.test(path)) add('squad-proposal-flow', 'squad-direct-report', 'job-team-launch-ui');
    // Owner report-back: the service, the MCP server that carries execution.start, and the notifier/report text.
    if (/services\/execution\/service\.ts|services\/mcp\/mcp-server|squad-proposals\/(notifier|report)/.test(path)) add('squad-direct-report');
    // Close with follow-up crosses the main/renderer seam: the summary, its failure reasons and the toast (#352).
    if (/followups\/(close-summary|wrap-up-close|session-summary-text)|lib\/close-idle-agents|claude-cli-provider|main-claude-binary|wrap-up-close-wiring|threads\/thread-wrap-up/.test(path)) add('close-with-follow-up-needs-you', 'close-with-follow-up-wrap-up');
    // #532: route timing seams. Back stalled for seconds, and a project window's route lock can loop.
    if (/apps\/app\/src\/(main\.tsx|lib\/split-layout\/|views\/thread-detail\/SplitThreadArea|hooks\/useRouteSync|lib\/app-navigate|components\/ProjectScopedNav)/.test(path)) add('project-back-navigation', 'app-routing', 'settings-search');
    if (/execution-source-picker|ipc\/execution-board|services\/execution\/source-registry|team-launch-support|TeamComposer|team-composer-sources/.test(path)) add('squad-source-retry');
    if (/scripts\/ci-|\.github\/(?:workflows\/ci\.yml|actions\/)/.test(path)) add('smoke');
  }
  return [...specs].sort();
}
