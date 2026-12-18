export interface GuideChapter {
  id: string;
  title: string;
  content: string;
}

export const remoteThreadUsage = `zcc thread spawn --remote-target ID --revision SHA256 --request-id UUID --prompt TEXT
  [--machine UUID | --continue-from UUID | --fork-from UUID]

Submit a billable run to the paired destination for this Project. Use zcc machine
providers and zcc machine preflight --target ID to review the destination and
revision. Save a new request UUID before submitting. The returned id is a remote run ID:
use zcc automation wait RUN_ID --target ID, not zcc thread wait. Do not combine
--remote-target with --project, --remote, --host or --environment.

With a Compute CLI grant, optionally choose one source on the same target:
  --machine UUID        Attach to an available reservation from zcc machine reserve.
  --continue-from UUID  Start a new run using a previous run's paused checkout.
  --fork-from UUID      Apply a previous run's saved patch to a fresh checkout.
Use the reservation or prior run ID for the source, not the new request ID.
If the source is unavailable, the command does not retry without it.`;

export const automationUsage = `Remote automations (installed remote-work command, paired Project, CLI grant):
  zcc automation create --request-id UUID --revision SHA256 --prompt TEXT (--at ISO | --cron EXPR --timezone ZONE)
  zcc automation list
  zcc automation show SCHEDULE_ID
  zcc automation update SCHEDULE_ID --request-id UUID --revision SHA256 [--prompt TEXT] [--at ISO | --cron EXPR --timezone ZONE]
  zcc automation pause|resume SCHEDULE_ID
  zcc automation run SCHEDULE_ID --request-id UUID --revision SHA256
  zcc automation runs [SCHEDULE_ID]
  zcc automation delete SCHEDULE_ID --request-id UUID
  zcc automation wait RUN_ID [--timeout SECONDS]

Add --target ID to select a paired destination (required for multiple pairings).
An enrolled destination uses a fresh worktree unless its operator pinned an existing
Thread. Check the target description before sending a prompt into existing history.
Use --json for structured output. Review zcc machine providers and preflight
before scheduling billable work. Use a new request UUID per change, save it
before sending, and reuse it only for an identical retry on the same target.
Create requires a one-time ISO timestamp or a cron expression and time zone.
Update changes the prompt or timing without changing the pause state. Run queues
an extra occurrence; pass its runId to wait (1–180 seconds, default 30). Inspect
the returned phase. Runs with a schedule ID shows retained history, even after
deletion; without one it lists all visible runs. Pause stops future occurrences,
not active work. Delete requires a paused or completed schedule.`;

export const GUIDE_CHAPTERS: readonly GuideChapter[] = [
  {
    id: 'overview',
    title: 'Overview',
    content: `zcc is the command-line interface to Zana Command Center.

Core concepts:

- Project — a registered repository. Threads belong to a project.
- Thread — a single agent conversation. The fundamental unit of work.
- Machine — an execution host (this laptop or an enrolled remote).
- Terminal — a persistent PTY, distinct from an agent thread.
- Plugin — in-process extension that can add a zcc verb, skills, and UI.

Prefer --json when command output will drive follow-up work.
Run zcc guide <chapter> for command details.

Chapters: threads, projects, machines, terminals, plugins, automations, agent-configuration, environments, browser, connect, assets.

Live control (attach to a running app, no Playwright): zcc thread spawn and zcc agent launch share @zana-ai/zcc-control. Operator launches are untagged. Flags: thread --provider --model --acp-mode --reasoning-level --permission-mode; agent --execution-state --model-level --role (XOR model-level) --wait. zcc agent wait|reply|stop drive a CLI Agent. zcc browser instances|tabs|create|acquire|connection|release|reveal|capture|close|import-sources share the same client (pnpm live:browser). zcc live cleanup --stale janitors tagged [zcc-live:<runId>] test sessions. See docs/control-sdk.md.
`
  },
  {
    id: 'connect',
    title: 'Shared previews',
    content: `Share an existing HTTP dev server using your private Connect account.

  zcc connect expose 5173 [--host <name-or-id>] [--json]
  zcc connect shares [--json]
  zcc connect unexpose 5173 [--host <name-or-id>]

Run these operator commands from a host shell. In a Modern thread use the
share_preview tool; its machine comes from the authenticated thread.
Enable Remote access and choose a browser address first. Shares last eight
hours; expose renews them. Stop removes all leases on that machine/port.
Enrolled execution machines need compatible desktop, daemon and Connect versions.
Open desktop previews in the in-app browser; give the private URL for phone access.
`
  },
  {
    id: 'assets',
    title: 'Shared Project Assets',
    content: `A project manager opens Manage access → Project access → Agent access, names a key, and chooses Read files or Read, publish, and comment. Supply the key as ZCC_ASSET_TOKEN through the agent’s secret environment. Each key works for one shared Project and expires after 30 days. Run from a shell or agent with access to Connect. A local checkout and a running desktop are optional.

  zcc assets project --json
  zcc assets list [--directory <folder>] --json
  zcc assets show <file-id> [--version N] --json
  zcc assets history <file-id> --json
  zcc assets download <file-id> [--version N] --out <new-local-file>
  zcc assets publish ./brief.pdf --path sales/brief.pdf --json
  zcc assets revise <file-id> ./brief.pdf --expected-version 1 --json
  zcc assets comment <file-id> --version 2 --body "Reviewed for the account team"

Use list to get file IDs. History lists each version’s author, timestamp, size and SHA-256. Download verifies the checksum and creates a new file. For an edit, pass the version you read. On a conflict, inspect the latest version before retrying. A job retrying a large upload can reuse the same --request-id UUID with the same bytes and expected version. The default Connect origin is https://zana-ide.com. For self-hosted Connect, set ZCC_ASSET_ORIGIN to the trusted deployment that issued the key.`
  },
  {
    id: 'threads',
    title: 'Threads',
    content: `zcc thread is the primary agent surface.

  zcc thread list [--project <id>]
  zcc thread spawn --project <id> --prompt "..." [--host <id>] [--environment <uuid>] [--remote] [--provider <id>] [--model <id>] [--acp-mode <mode>] [--reasoning-level <level>] [--permission-mode <mode>] [--wait]
  zcc thread show <id>
  zcc thread log <id>
  zcc thread tell <id> "..."
  zcc thread wait <id> [--timeout 20m] [--until turn|quiet]
  zcc thread background list|stop <id> [itemId...] [--force]
  zcc thread stop <id>
  zcc thread fork|archive|unarchive <id>
  zcc thread open <id> [--file PATH] [--source workspace|thread-storage] [--line N]
  zcc thread interactions <id>
  zcc thread notifications <id> [inherit|all|input-only|muted]

${remoteThreadUsage}

Default wait (--until turn) returns on idle/error even if a background Bash
(npm run dev) is still running. Use --until quiet to wait until
activity.activeBackgroundCommandCount is 0.
thread notifications shows or sets how much a thread may notify your phone (muted sends nothing; input-only only
questions and failures; a muted parent caps its children). Defaults: zcc settings general notificationDefaultLevel|notificationChildLevel <level>;
child threads follow notificationChildLevel, not the default.
zcc run and zcc agent send are deprecated aliases for spawn and tell.
Give spawned threads a clear objective, constraints, deliverable, and what to report back.
`
  },
  {
    id: 'projects',
    title: 'Projects',
    content: `  zcc project list
  zcc project show <id>
  zcc project create --path <absolute-path> [--host <id>]
  zcc project source list <project-id> [--json]
  zcc project source default <project-id> <source-id> [--json]
  zcc project source add <project-id> --machine <host-id> --path <absolute-path> [--json]
  zcc project source remove <project-id> <source-id> [--json]
  zcc project shared list
  zcc project shared default <source-id>
  zcc project shared spawn --default "<prompt>"
  zcc project shared read <source-id> <relative-path>
  zcc project shared spawn <source-id> "<prompt>"
  zcc project shared status|resume <source-id> <thread-id>
Shared commands require a dedicated ZANA_CHECKOUT_CLIENT file and private port forwarding.
They return JSON and never fall back to the local Project. Spawn may incur charges.
  zcc project files <id> [--query <text>] [--host <id>] [--environment <id>]
  zcc project branches <id> [--host <id>] [--environment <id>]
  zcc project content <id> <relative-path> [--host <id>] [--environment <id>] --json
  zcc project write <id> <relative-path> --environment <id> --source <source-id> --sha256 <revision> --text <replacement>
Read first. Use location.sourceId and sha256 from that read. Keep the same host or environment on write.
With no selector, files, content and branches follow the original checkout.
  zcc project skills <id>
  zcc project processes list <id>
  zcc project processes kill <id> --pid <pid>

zcc projects ls remains as an alias of project list.
Use machine list and project list to find IDs. Register an existing checkout on
the connected machine, not a local path on the CLI client. Checkouts share a
Project identity, not files. Use the source ID from source list to unregister
an idle extra checkout. Removal does not delete files or move running work.
`
  },
  {
    id: 'machines',
    title: 'Machines',
    content: `  zcc machine list
  zcc machine show <id>
  zcc machine connect --project <project-id> [--json]
  zcc machine connect --ssh <alias> [--user <user>] [--json]
  zcc machine repair <host-id> [--json]
  zcc machine join-code
  zcc machine rename <id> <name>
  zcc machine remove <id>
  zcc machine provider-cli status|install <id> [provider]

Connect installs or reconnects over SSH from the primary computer. Install is an
alias for connect. Repair preserves the registered machine identity and explicitly
allows replacement of stale enrollment. Main validates the target and handles
credentials. These commands return stages and redacted logs, and exit nonzero if
the machine does not connect. Use machine show to verify the resulting status.

Paired remote controller (separate from enrolled hosts):
  zcc machine providers
  zcc machine preflight --target ID
  zcc machine create|reserve --request-id UUID --revision SHA256 --target ID
  zcc machine list --remote --target ID
  zcc machine show RUN_ID --remote --target ID
  zcc machine suspend|resume|reconcile RUN_ID --target ID

Review provider capabilities and the destination revision before creating or
resuming billable compute. Keep the original request ID if a reply is lost.
`
  },
  {
    id: 'terminals',
    title: 'Terminals',
    content: `Use zcc terminal for long-running PTYs (dev servers, watches). Use zcc thread for agents.

  zcc terminal list [--project <id>] [--environment <uuid>] [--remote]
  zcc terminal create --project <id> [--title ...] [--command ...]
  zcc terminal create --environment <uuid> --remote --command "npm run dev"
  zcc terminal run --environment <uuid> --remote --timeout 5m -- npm test
  zcc terminal show|inspect|output|wait <id> [--remote]
  zcc terminal send <id> --text "..."
  zcc terminal close <id>
  zcc terminal preview expose|unexpose <port> --environment <uuid> --remote
  zcc terminal preview shares --environment <uuid> --remote

Use a ready environment on the connected Zana server. --remote refuses primary
execution rather than falling back. Use --project to scope discovery on large
catalogues. Previews share a private host port, not an authenticated process.
Only the operator shell can change these shares; agents use share_preview.

Prefer --command for long-lived servers you may inspect or stop. A thread that
"starts the app" usually leaves a background Bash instead; detect with
zcc thread show --json (activity) or zcc thread background list.
zcc term is a deprecated alias.
`
  },
  {
    id: 'plugins',
    title: 'Plugins',
    content: `  zcc plugin new <name> [--app]
  zcc plugin install <source>
  zcc plugin list|dev|reload|logs|run ...
  zcc plugin dev --once        One rebuild + reload; nonzero on failure
  zcc marketplace ls|add|refresh|remove

plugin reload and plugin dev use product HTTP (ZCC_SERVER_URL) and do not need the control socket.
Contributed verbs appear as zcc <name> and in the generated plugin-commands skill.
Core command names always win. Combined plugin output is capped at 1MiB.
Writing a plugin? Use the zcc-plugin-authoring skill.
New scaffolds include AGENTS.md and LIVE_TEST.md. Open the plugin in running ZCC,
exercise its primary action, and observe a source edit after reload. Backend health
is checked by reload/dev; a successful command does not verify the rendered UI.
`
  },
  {
    id: 'automations',
    title: 'Automations',
    content: `${automationUsage}

The desktop Scheduler is separate. Read and edit it with:

  zcc schedule ls
  zcc schedule get <id> --json
  zcc schedule update <id> --patch '{"prompt":"New prompt","extraArgs":["--effort","high"]}'
  zcc schedule update <id> --patch-file /path/to/patch.json
  zcc schedule reload <id> --json
  zcc schedule run-now <id>
  zcc schedule enable|disable <id>
  zcc team launch --team <id> --project <id> --goal "..." [--mode structured|freeform] [--plan-file <path>] [--dry-run] [--wait]
  zcc team status|wait|answer|stop <id>
  zcc team ls

  Prefer these CLI verbs over writing JSON into ~/.zcc/schedules. The zcc-center skill is a file-format appendix only.
`
  },
  {
    id: 'agent-configuration',
    title: 'Agent configuration',
    content: `Inside a Zana agent terminal the app sets ZCC_SESSION_ID. Mutating live ops then return FORBIDDEN_AGENT (exit 5), except a host-stamped orchestrator which may spawn and close workers.

  zcc skill list
  zcc skill show <id>
  zcc skill install-cli-skills
  zcc skill cli-skills-status

  zcc settings show
  zcc settings general injectProductGuidance false
  zcc settings general injectBundledSkills false
  zcc settings general disabledBundledSkills '["zcc-cli"]'

install-cli-skills copies the zcc-cli skill onto each machine's ~/.claude/skills and ~/.agents/skills so agents outside ZCC can drive the CLI.
Settings writes apply to subsequent launches only.
`
  },
  {
    id: 'environments',
    title: 'Environments',
    content: `Provision or reuse a registered Project environment without starting a thread:

  zcc environment list --project <id> [--host <id>]
  zcc environment show <uuid> --project <id> [--host <id>]
  zcc environment create --project <id> [--host <id>] [--remote] [--kind worktree|personal|unmanaged] [--branch-slug <slug>] [--base-branch <branch>]
  zcc environment attach --project <id> [--host <id>] [--remote]
  zcc environment attach --project <id> --host <id> --folder <relative-directory> --json
Use the returned id with --environment for project files, branches, content, terminal create and thread spawn.
  zcc environment reuse <uuid> --project <id> [--host <id>] [--remote]
  zcc thread spawn --project <id> --environment <uuid> --remote --prompt "Review the checkout"

Create defaults to an isolated worktree. Branch flags apply only to worktrees. Attach uses the registered checkout; attach with an ID means reuse. Use --json for the registration or list of registrations. Reuse and spawn infer the host from the ready registration; --host must match. Add --remote to require a connected non-primary host with a registered Project checkout. SSH Projects do not support explicit reuse.

Inspect live checkout state (show without --project is an alias for status):

  zcc environment status <id>
  zcc environment diff <id>
  zcc environment diff-files <id>
  zcc environment pull-request <id>
  zcc environment processes list <id>
  zcc environment processes kill <id> --pid <pid>
`
  },
  {
    id: 'browser',
    title: 'Browser',
    content: `zcc browser is the experimental core API for automation integrations controlling ZCC desktop tabs. The Browser Automation plugin adds its own script/session commands; another plugin can use the same core connection independently.

For a user-visible web app, dev server, or endpoint preview, use the in-app side panel by default. Use create with --url and --reveal, or reveal an existing tab. Do not launch Chrome or the OS default browser unless the user explicitly requests it. Disable dev-server auto-open options such as --open. If the desktop backend is unavailable, explain that and provide the URL instead of silently opening an external browser. Simple URL previews do not require a browser plugin.

Start with \`zcc browser instances --host <host-id> --json\`. For every tab/control operation provide \`--host <host-id> --instance <instance-id> --generation <generation> --thread <thread-id>\`. The browser host can differ from the agent host. Never infer an active desktop window.

- \`tabs\`: list native tabs and their control state.
- \`create [--url <http(s)-url>] [--reveal]\`: create an automation tab that uses the desktop browser's shared sign-ins. The default opens a hidden about:blank tab.
- \`acquire <tab-ids...> --controller <label> [--ttl-ms <ms>] [--allow-personal]\`: acquire exclusive tab control. Open the side panel and select the first tab when the owning thread is focused, or the next time the user opens that thread. Default expiry is five minutes, maximum thirty minutes. Personal tabs require the explicit handoff flag.
- \`connection <lease-id> --output <new-file>\`: write private connection JSON with mode 0600 on the CLI host. The loopback WebSocket endpoint is usable only on the browser host. Pass it privately to an integration worker; never expose it through a shared port or chat output.
- \`release <lease-id>\`: revoke automation while keeping tabs open.
- \`reveal <tab-id>\`: open the side panel and select the existing native tab. If its thread is not focused, this happens the next time the user opens that thread; reveal never switches threads.
- \`capture <tab-id> --output <new-file>\`: save a bounded JPEG to the CLI host without focusing the tab.
- \`close <tab-id>\`: explicitly close that native tab.
- \`watch\`: print changed tab snapshots every two seconds until interrupted.

Cookie import copies signed-in sessions from a browser on the desktop host into ZCC's shared desktop browser profile. These two commands take \`--host\`, \`--instance\`, and \`--generation\`.

- \`import-sources\`: list importable browsers (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Arc, Firefox, Safari).
- \`import-cookies --from <source-id> --profile <directory>\`: copy that profile's cookies for use by manual and agent-opened desktop tabs. Existing commands with \`--into personal\` still work.

All commands support JSON output. In plugin code use \`zcc.sdk.experimental_desktopBrowsers\`. Stop/Take over revokes native control; stopping the owning thread also releases its server control leases.

Use \`zcc file read <path> --host <id> [--root <path>] --json\` to fetch screenshots and other files from the browser host.

Cloud browsers are not supported. Headless Chrome on an enrolled host belongs to the Browser Automation plugin.
`
  }
];

export function renderGuide(chapter?: string): { id: string; title: string; content: string } {
  if (!chapter) {
    const overview = GUIDE_CHAPTERS.find((row) => row.id === 'overview')!;
    return overview;
  }
  const match = GUIDE_CHAPTERS.find((row) => row.id === chapter || row.id === chapter.replace(/_/g, '-'));
  if (!match) {
    const known = GUIDE_CHAPTERS.map((row) => row.id).join(', ');
    return {
      id: 'unknown',
      title: 'Unknown chapter',
      content: `Unknown guide chapter '${chapter}'. Try: ${known}\n`
    };
  }
  return match;
}
