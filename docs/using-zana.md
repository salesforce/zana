# Using Zana

Once you've [installed the app and spawned your first
agent](/docs/getting-started/), this guide covers the day-to-day surfaces — the
ones you'll live in as you scale from one session to a fleet.

ZCC uses a **three-column layout**: the **sidebar** (projects and global
surfaces) → a **list pane** (what's inside the selected surface) → the
**main pane** (threads, terminals, and panels). Everything below is reachable
from the sidebar.

Use **View → Toggle Full Screen** to enter or leave full screen in the
current desktop window. The shortcut is **Control+Command+F** on macOS
and **F11** on Windows and Linux.

The expanded desktop sidebar uses narrow gutters to give names more room.
Drag its right edge to resize it.

Use **View → Toggle Full Screen** to enter or leave full screen in the
current desktop window. The shortcut is **Control+Command+F** on macOS
and **F11** on Windows and Linux.

With one machine, the expanded desktop sidebar lists projects directly under
**Projects**. Click the machine name in the header for its actions, or use **+**
to add a project on that machine. With multiple machines, the sidebar groups
projects by machine.

In the sidebar, open **Organize projects** and turn on **Hide empty
projects** to hide projects with no visible threads or CLI agents. Zana remembers
your choice and keeps machine headings, Default Project, and your selected
project visible.

## Basic and Advanced

Switch between **Basic** for conversations and **Advanced** for the full set of
tools using the controls at the top right. Hover over either button or Tab to
it to see the view name. On wider windows, the highlighted button also shows
its name. The down arrow opens **More controls**, including notifications and
appearance. On desktop, the sidebar and main pane sit just below the title bar
in both views.

The **Settings** gear in the Basic sidebar opens Preferences in Advanced.

In either view, a neutral highlight marks the conversation open in the sidebar.
In Basic, use the **Conversations** menu to switch layouts. **Quiet list** shows
named projects beneath their conversation titles. **By project** groups the
conversations under collapsible project headings.

Conversation headers omit **Default Project**. In Advanced, open **Thread
context** for the full project and machine details.

## Custom views

Turn on **Settings → Experimental → Custom views** to choose a view from the
top bar. In **Customize view**, the **Advanced sidebar** and **Available in
Basic** sections sit side by side and stack when the editor is narrow. In the
Advanced column, use **On sidebar** to reorder or remove pages, bots, and project
sections. Search **Available to add** to find more items. In the Basic column,
choose shortcuts and set the Basic home page. Each eligible page can appear in
Basic, Advanced, both, or neither. Changing the Advanced sidebar does not remove
its Basic shortcut. **Default for new windows** is next to the save controls.

**Customize view** opens in the center panel. Select **Customize with AI** in
the editor or **Ask an agent** on the right to open the Agent tab. You can ask
the agent to rename the view, choose a home page, reorder or hide sidebar items,
or pin bots. Review its proposal and select **Apply to draft** to update the form.
**Undo AI changes** restores the previous draft while it is still current.
**Save view** keeps the edits. **Cancel** returns to the previous page and
discards the draft.

In Advanced, expand **Bots** alongside **Machines** and **Projects**. In Basic,
expand **Bots** above **Conversations**. In a custom View, check **Show Bots in
Basic** to add that list and open the full Bots page from **Organize bots**.
In Basic, **Search chats and bots** searches both lists and opens collapsed
sections while you type. In Advanced, use **Filter bots** to search the Bots
list. Select a bot’s name to open its channel or its star to pin or unpin it.
Pinned bots stay at the top under every sort. With Custom views enabled, each view
keeps its own pins. Use **Edit view pins** in the Bots menu or **Customize
view** to manage those pins and their order. **Reset to suggested pins** replaces
the View’s custom pin list with the bots installed plugins recommend for that
View. Select **Save view** to keep the change.

To run a Bot when another app sends an event, add a [webhook routine](./bot-webhooks.md).

### Bot channels

Each bot has a channel with one post per conversation. Use the standard thread
composer to write a message, add any attachments or references, and select
**Send**. The bot’s answer appears
in that post’s thread. Use the thread composer for follow-up questions and the
channel composer for a new topic.

Routine updates can also start a thread. Open the thread from the update to
ask about it. Select **Open as thread** at the top of the side panel to
continue the same conversation in the main view. You can return to it from
the original post. If the bot has an existing chat, **Earlier
conversation** opens that history.

In Basic, use the chevron on **View shortcuts** to collapse or reopen your
selected pages.

If a view needs a plugin, its setup screen offers **Open plugin** and
**Back to Engineering**. You can collapse or reopen the sidebar from that screen.

To build a personal page, open **Build or edit a plugin page** in the editor and
describe what you need. You could ask for a launch checklist with a completion
counter.
Select **Build page** and try it in the preview. **Add to** your view adds the
page to the interface you’re using. **Make Basic home** adds the page to Basic
and makes it Basic’s home. Select **Save view** to keep that placement. Open
the same page and use **Build or edit a plugin page** again to request an edit.

Turning off Custom views restores standard navigation and keeps your saved views.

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

Thread messages automatically align each Markdown block with its text
direction. Hebrew and English can appear in the same message, with list
markers and quote borders on the corresponding side. Code blocks stay
left-to-right.

---

## Agents

The **Agents board** is the home base for orchestration: every running session
across every project, grouped by status — *needs you*, *working*, *idle*,
*done*. It's the answer to "which of my agents is stuck?" without tabbing
through terminals.

On macOS or Linux with Herdr and Python 3 installed, add **Herdr** from Plugins
or run `zcc plugin install builtin:herdr-preview`. Click **Herdr view** (the
split-pane icon) in Agents. Herdr opens across the work area. Its native
sidebar lists Zana projects under **spaces** and their running CLI sessions
under **agents**. Choose a space to see its tabs, or click an agent to type in
its existing terminal. Use the tab bar to switch agents within a project.
The monitor’s search narrows the native agent list. A project's Agents page
opens just that project's space. Conversation threads appear in Board and List.
The full **Herdr** project tab includes the pane browser and chat actions.

From the board you can:

- **Jump to** any session's terminal in one click.
- **Star** an agent to pin it — starred agents are never reclaimed by
  auto-close-idle.
- **Close** a session when its work is done.

A **CLI Agent** tab is a real harness PTY, so the native Claude Code, Cursor,
OpenCode, Codex, or Pi workflow remains available inside Zana. **Threads** are
the default conversation surface from New Chat.

On macOS and Linux, a terminal plugin such as Herdr can display a local CLI
Agent inside its usual tab. Open the agent from the project sidebar. Its first
pane shows the running harness and accepts input immediately. In Herdr, choose
**Split right** or **Split below** to open a shell beside it. You can switch
agents and return to the original prompt. Zana’s agent controls still operate
on that same process. If the plugin cannot attach, the tab opens the built-in
terminal.

### Split a project terminal

In Advanced on desktop, open the project’s **Terminals** tab or a project shell.
Choose **Split right** or **Split below** in its header. Zana starts another shell in the same project.
Each pane accepts its own input and keeps its scrollback. You can split any
shell again until the workspace has eight panes. Drag a divider to resize it,
or focus the divider and use the arrow keys.

Choose **Maximize pane** to work in one shell and **Restore pane** to return.
**Close pane** removes the pane from the layout and keeps its shell available
in the project sidebar.

### Open threads in a split

Right-click a thread card and choose **Open in split…**. The mini-map shows
the current pane layout. Hover or focus an edge to preview the destination,
then choose it to place the thread. You can also choose an empty pane. With a
card focused, press Shift+F10 to open its menu.

When the board shares the workspace with another pane, clicking a thread
card opens the conversation in a centered modal. Press Escape or close the
modal to return to the same card, filter, and scroll position.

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
- Cards are bounded by a safety cap of about 50 per Project.
- Cards survive quitting and relaunching Zana. Agents that finish by
  themselves, and agents still running when you quit, come back in **Done**
  and **Open** resumes them. A conversation shows one card, not one per resume.
- **Dismiss** also forgets the saved session. Turning the setting off leaves
  existing cards in place; it only stops new agents being kept.
- Quitting with the setting on says running agents stay on the board and can
  be reopened when you relaunch Zana.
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
  and **Keep finished CLI agents on the board**.
- **Agent automation** now holds only **Agent launch-squad**.

---

## Desktop browser sign-ins

Tabs you open in Zana’s side panel and tabs opened by desktop browser automation
share one browser profile. Persistent sign-ins and site data carry over to new
tabs and are available after you restart Zana. To bring a sign-in from another
browser on this computer, open **Settings → Browsers** and import its cookies.

Zana reuses your existing personal browser profile. If you signed in only in
an older agent tab, sign in again once in the shared profile. Headless browser
automation starts with a fresh profile for each session.

---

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

## Personal bots

Open **Bots** in the sidebar and choose **New bot** to set up a personal assistant.
**Home** is the bot’s ongoing conversation. Use **New chat** under **Conversations**
to keep a task in a named topic on this machine. A topic uses its local provider’s
permission settings. Its background tasks and routine results return to that topic.

In **Routines**, set a one-time reminder or use an explicit time zone for recurring
work. Fixed reminders run without an AI turn. Start a turn in a topic before
scheduling AI work there so the routine can preserve the accepted turn’s execution
settings. A bot can start a saved routine from chat only while the current turn has
enough permission for that routine.

Open the bot’s **Library** to browse files from its conversations and background
jobs or review saved memories. You can search, correct, or forget memories owned
by that bot. The app and the local host need to be running for scheduled checks.

---
## Zana Helper

Open **Zana Helper** from the Bots panel and choose **Chat** for help using Zana or feedback on a prompt. It uses the provider selected for the conversation. If you already created a bot named Zana Helper, look for the built-in bot with a **(built-in)** suffix.

In Helper’s **Library**, choose **Browse Zana guides** to search offline. To control guide downloads, open **Settings → Plugins → Bots → Configuration** and adjust **Download Zana guide updates**. Newer compatible guides are downloaded in the background.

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
