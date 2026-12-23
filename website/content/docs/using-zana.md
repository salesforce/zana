# Using Zana

Once you've [installed the app and spawned your first
agent](/docs/getting-started/), this guide covers the day-to-day surfaces — the
ones you'll live in as you scale from one session to a fleet.

ZCC uses a **three-column layout**: the **sidebar** (projects and global
surfaces) → a **list pane** (what's inside the selected surface) → the
**main pane** (threads, terminals, and panels). Everything below is reachable
from the sidebar.

In the **Machines** sidebar, open **Organize projects** and turn on **Hide empty
projects** to hide projects with no visible threads or CLI agents. Zana remembers
your choice and keeps machine headings, Default Project, and your selected
project visible.

To archive a thread from a Project sidebar, open the three-dot menu beside
its name and choose **Archive**.

On desktop, **New Window** opens the current page in a separate window and
keeps the original open. **Back** from a Project returns to a cross-project view
in the same window.

---

## New Chat

**New Chat** is the home composer. Pick a launch mode, then describe the work:

- **Thread** *(default)* — a conversation with the selected harness in the
  project you pick. This is the usual path for day-to-day work.
- **CLI Agent** — a real PTY running the native CLI, with the same tools and
  permissions as a standalone terminal.
- **Squad** — launch a saved Squad of Personas against the project when
  the work benefits from parallel roles. See [Start using Squads](/docs/squads-start/).

The composer also picks the environment (Work locally, a new or existing
worktree, or personal scratch). See [Environments](#environments).

---

## Agents

The **Agents board** is the home base for orchestration: every running session
across every project, grouped by status — *needs you*, *working*, *idle*,
*done*. It's the answer to "which of my agents is stuck?" without tabbing
through terminals.

On macOS or Linux with Herdr and Python 3 installed, add **Herdr** from Plugins
or run `zcc plugin install builtin:herdr-preview`. Click **Herdr view** (the
split-pane icon) in Agents. Herdr opens across the work area. Its native
sidebar lists only projects with a running CLI agent under **spaces**. When a
project’s last agent exits, its space disappears. Choose a space to see its
tabs, or click a session under **agents** to type in its existing terminal.
Use the tab bar to switch agents within a project. The monitor’s search
narrows the native agent list. A project’s Agents page shows its own running
agents. Conversation threads appear in Board and List.
In the **Herdr** project tab, select a pane in the live workbench to follow
its output or use a selection in a chat draft.

Herdr is not confined by the plugin sandbox. It runs terminals, so it can run
commands as you, and the Plugins hub lists it as a reviewed exception. Install it
only if you want that.

From the board you can:

- **Jump to** any session's terminal in one click.
- **Star** an agent to pin it — starred agents are never reclaimed by
  auto-close-idle.
- **Close** a session when its work is done.

A **CLI Agent** tab is a real harness PTY, so the native Claude Code, Cursor,
OpenCode, Codex, or Pi workflow remains available inside Zana. **Threads** are
the default conversation surface from New Chat.

### Edit your last message

With an empty thread composer focused, press **Ctrl+Up** (**Cmd+Up** on macOS).
If messages are waiting in the queue, the newest queued message opens in its
editor. Otherwise the last message you sent opens for editing while the agent
is idle. Saving it rewinds the thread and resends it, as **Edit message** does;
providers that cannot rewind show their error. While the agent is busy and
nothing is queued, a notice explains why nothing opened. Plain Up and Down
still step through earlier prompts.

### Environments

A launch picks an **environment** — the directory the agent actually writes in.
The composer picker on a local git project offers:

- **Work locally** — the registered project folder. Palette, Inbox, shell, and
  remote launches use this default. Squad launches have their own launch policy:
  they can use the Project checkout, an existing worktree, or a generated shared
  worktree.
- **New worktree** — a managed git worktree on `zcc/<name>-<id>`, created under
  `~/.zcc/worktrees/<environmentId>/<repoName>`. Optional **Base branch**
  defaults to the server's policy (usually `main`/`master`). The main checkout
  is left untouched.
- **Existing worktree** — attach another agent to an existing ready worktree.
- **Personal scratch** — a non-git folder under
  `~/.zcc/personal-workspaces/<environmentId>`.

Remote SSH projects can only use **Work locally**. This slice does not create
managed worktrees over SSH.

Thread environments and Squad launch policy are separate. A thread's environment
is its working directory. A Squad chooses its location through effective launch
settings, shown with their sources in its launch preview.

Leftover folders under `~/zcc-worktrees` (the previous desktop mint path) stay
on disk as unmanaged checkouts. New worktrees are not created there.

Two optional files in the source repo customize a new worktree:

- **`.worktreeinclude`** — gitignore syntax. Matching untracked files (for
  example `.env`) are copied into the new worktree. Symlinks are not followed
  and tracked files are never overwritten.
- **`.zcc-env-setup.sh`** — runs after the worktree is created. A non-zero exit
  rolls the worktree back and the thread does not start.

From the agent detail panel you can commit, squash into the local default
branch, and open a PR against `gh` on the host.

### Keeping the fleet tidy

Two optional automations (both **off by default**, toggled under the Agents
rail and in Settings) help a large fleet manage itself:

- **Auto-close-idle** — closes a non-background agent after it has sat idle for
  a configurable number of minutes (CLI Agents only). Starred agents,
  background or scheduled runs, delegating agents, the foreground agent, and
  job-team orchestrators and workers are always spared. A parked question is
  preserved as a follow-up before the close, so nothing is lost.
- **Overseer** — a lightweight supervisor mode. Start with *dry-run* to see
  what it would do before letting it act.

### Keep finished CLI agents on the board

**Settings > Agents > After an agent finishes > Keep finished CLI agents on
the board** is **off by default**. Turn it on and a finished CLI Agent stays in
**Done** until you **Archive** or **Dismiss** it. Opening the card continues it, as opening a Modern thread
does, by relaunching the same conversation.

- A finished card's right-click menu offers **Open**, which continues the
  conversation, and no separate **Restart**.
- Closing the tab or choosing **Close with follow-up** keeps the card.
- **Archive**, **Dismiss**, and dragging the card to **Done** (after 60
  seconds) remove it from the board. It stays in History.
- **How long cards stay.** Two pickers under the switch set the limits, per
  Project:
  - **Keep last**: **None**, 5, 10, 20, or 50 finished cards.
  - **Keep for**: 1, 3, 7, 14, or 30 days, or **No age limit**. The age counts
    from when the agent finished, and a resumed agent starts a fresh window.
    It is unavailable while **Keep last** is **None**, since nothing is kept.
  The pickers are unavailable while the switch is off. Turning the switch on
  for the first time sets **20** cards and **7 days**. If you already had it
  on before these pickers existed, you keep the earlier behaviour: **50**
  cards and **No age limit**.
- A card that passes a limit leaves the board; this applies to the board only.
  The conversation stays in History. When a change would remove cards that are
  on the board now, Zana tells you how many and asks before removing them.
- Cards survive quitting and relaunching Zana. Agents that finish by
  themselves, and agents still running when you quit, come back in **Done**
  and **Open** resumes them. A conversation shows one card, not one per resume.
- **Agents reopen when you start Zana.** Open CLI Agents in local projects
  reopen on the same conversation the next time you start Zana, up to 20 per
  launch. Zana shows a **Restoring N of M** banner on the Agents board
  and a chip in the title bar while it works, then a summary you can dismiss.
  Your tabs and active Project do not change, and reopened agents start as read.
  An agent stays a **Done** card with a one-line reason when it was not
  reopened:
  - it failed to start (the card shows the error);
  - it has no saved conversation to resume;
  - the Project's permissions are now broader than when the agent was open,
    or the agent is not a Claude or Codex one (only those two can have their
    permissions compared, so the others always stay in **Done**);
  - the Project asks for approval before launching agents (open the card to
    approve);
  - its working folder is no longer available;
  - it could not be reopened for another reason;
  - it was over the limit of 20 (no reason is shown).
- Reopening applies to a normal quit only. Crashes, force-quits and reboots are
  not covered, remote projects are not reopened, and neither are shells,
  scheduled runs or background runs.
- **Dismiss** also forgets the saved session. Turning the setting off leaves
  existing cards in place; it only stops new agents being kept.
- Quitting with the setting on says open CLI agents in local projects will
  reopen on the same conversations the next time you start Zana, and that
  shells and background runs are not reopened.
- Modern threads already stay until you archive them, so this setting applies
  to CLI Agents only.

**Not to be confused with** the closing controls: Auto-close idle agents, Agent
self-close (MCP), Agent close-idle-peers (MCP), and Close wrap-up decide who or
what closes an agent. This setting decides what a finished CLI agent leaves
behind.

### Where the Agents settings live

- **Idle, closing & follow-ups** (formerly "Idle handling & follow-ups") holds
  the timer settings, **Auto-close idle agents** and **Stop idle Modern
  threads** (formerly "Stop idle thread sessions"), and the MCP settings,
  **Agent self-close** and **Agent close-idle-peers**.
- **After an agent finishes** holds **Confirm before quitting** (moved here)
  and **Keep finished CLI agents on the board**. The confirm-quit help also
  explains that open CLI Agents reopen on the same conversation the next time
  you start Zana.
- **Agent automation** now holds only **Agent launch-squad**.

---

On macOS and Linux, a terminal plugin such as Herdr can display a local CLI
Agent inside its usual tab. Open the agent from the project sidebar. Its first
pane shows the running harness and accepts input immediately. In Herdr, choose
**Split right** or **Split below** to open a shell beside it. You can switch
agents and return to the original prompt. Zana’s agent controls still operate
on that same process. If the plugin cannot attach, the tab opens the built-in
terminal.

## Inbox

The **Inbox** is the single place agents talk to *you*. Rather than scrolling
each terminal, agents push here when they:

- finish an analysis or a multi-step task (often linking a report doc),
- hit a decision only you can make,
- get blocked on an error, or
- want to summarize an outcome.

**Reply inline.** When an entry is a question, your answer routes straight back
to the waiting agent as if typed at its prompt — you never have to find the
right terminal. Unanswered questions sit on the landing page and in a pinned
band at the top of the Feed.

**Feed and Saved.** The list has two tabs: the live **Feed**, and **Saved**
(durable snapshots you bookmark from a report). Flagged deliverables
(`report: true`) stay in the Feed with a Report badge; turn on the **Reports**
filter to see only those. Ideas live in the Library, not here.

**Signal vs. noise.** The feed keeps high-value items (reports, questions, goals)
inline as solo rows, and folds high-volume routine events (scheduled runs,
auto-closed agents, heartbeats) into collapsible per-project sections so they
can't bury what matters.

**AI Summary.** A card on the landing page digests recent activity into a few
lines. Open Inbox with nothing selected to generate or refresh it; it also
regenerates on a throttle while that landing is open and the inbox has changed.

---

## Squads

A **Squad** is a saved group of agents, led by an **Orchestrator**, that works
on one goal together. Each member is a **Persona**: a reusable role with its
own model, prompt, and tools. Instead of spawning and briefing several agents
by hand, you describe the goal, pick a Squad and a Project, and launch it.

Zana ships five built-in Squads: Research, Design, Debug, Delivery, and Review.
You can edit them, copy them, or build your own from the **Squads** page in
Settings.

- [Start using Squads](/docs/squads-start/) — your first Research Squad run.
- [Choose a Squad](/docs/squads-catalogue/) — what each built-in Squad is for.
- [Ways to start a Squad](/docs/squads-launch/) — composer, conversations, Goals, Schedules, and the CLI.
- [Watching a Squad](/docs/squads-watch/) — progress, questions, and recovery.
- [Personas and custom Squads](/docs/squads-customize/) — edit or build your own.

---

## Goals & Follow-ups

These two surfaces capture work that outlives a single session:

- **Goals** — autonomous objectives. You state an outcome; the app pursues it
  across multiple agent turns, surfacing progress and decisions to the Inbox.
- **Follow-ups** — durable parked questions. When an agent genuinely needs a
  human and the session might end first, the question is parked here and
  **survives restarts**. You answer when you're ready; it doesn't get lost in
  scrollback.

---

## Plugins for tickets and more

Core does not ship a project ticket board. The Agents board is about *session
state*, not sprints. Install workflow plugins from the **Plugins** hub (for
example **tasks**, or a GUS/Tickets plugin) when you want a persistent work
list that agents can claim. Browse official and community catalogs from
**Plugins → Browse**. See the [Plugins overview](/docs/extensions/).

On an enabled plugin's Settings page, use **Ask an agent** to open a chat in the
right panel. On wide windows, the settings stay beside the chat. Setup actions
can open the panel with a draft so you can review the prompt before sending it.

---

## Scheduler

The **Scheduler** runs recurring tasks — a nightly review, a periodic
dependency audit, a morning digest. Scheduled runs report into the Inbox
(folded as routine so they don't crowd the feed) and can notify you when they
find something worth surfacing.

---

## Settings worth knowing

- **Theme** — light and dark are both first-class; the toggle lives in the nav.
- **Agents** — idle and closing timers, what a finished CLI agent leaves on the
  board, and the auto-close-idle and Overseer switches with their thresholds.
  See [Keep finished CLI agents on the board](#keep-finished-cli-agents-on-the-board).
- **Feed-noise classifier** *(optional)* — a small background helper that
  demotes ambiguous routine reports into the folded "Routine" section. Off by
  default.
- **Machines** — pair another computer so projects and threads can run there.
  See [Using Zana on multiple machines](/docs/multiple-devices/). SSH remotes
  stay a separate path.
- **Plugins** — the top-level **Plugins** hub (not a Settings page) installs
  from the marketplace and manages what's installed. This is ZCC's catalogue,
  not Claude Code's `~/.claude/plugins`. See the
  [Plugins overview](/docs/extensions/).

### Settings search

The search box at the top of Settings finds every control on every Settings
page, not just page names: it matches labels, help text, option names, curated
synonyms ("dark" finds Theme) and the current value of a setting (search part of
a path you set and the field comes up, shown as "Current: …"). Plugin-defined
settings, keyboard shortcuts, paired machines and harness catalogues are
included. Results are ranked, so an exact name comes before a loose match, and
small typos still work (`tmxu` finds tmux). Pick a result to jump straight to
that row: it scrolls into view, pulses briefly and takes focus, opening a
collapsed Advanced block or the right Harness tab on the way. In the command
palette (Cmd/Ctrl+P), the **Settings** scope searches the same index; in
**All** it adds a short Settings section. Secrets are never indexed: tokens,
passwords, API keys, connect codes and any plugin setting marked secret can't be
found by their value, and values never leave the app.

---

## Where to go next

- **[Getting started](/docs/getting-started/)** — if you skipped the five-minute
  setup.
- **[Using Zana on multiple machines](/docs/multiple-devices/)** — enroll a
  host daemon on another computer.
- **[The `zcc` CLI](/docs/cli/)** — drive ZCC from the command line.
- **[Build your first plugin](/docs/extensions-quickstart/)** — extend the
  cockpit in TypeScript.
