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

With one machine, the expanded desktop sidebar lists projects directly under
**Projects**. Click the machine name in the header for its actions, or use **+**
to add a project on that machine. With multiple machines, the sidebar groups
projects by machine.

Under a remote machine, choose **Default Project** to start a chat on that
machine. The chat button and **View projects** use the same destination.
Select a named Project to open its Agents view, or select a conversation
under the Project to resume it. A new shell in an enrolled remote Project
opens on its machine in the registered folder.

In Advanced, the compact **Bots** heading leaves more room for the list.
Hover at the boundary between **Bots** and **Machines** (or **Projects**) to
reveal the resize grip. Drag it to give either list more room.
Both lists scroll independently with hidden scrollbars. The headers and project
filter stay visible. In both Basic and Advanced, scroll inside **Bots** to reach
the entire list without changing the pane height. Focus the divider and press **Up** or **Down** to resize
with the keyboard. When Bots is above Projects, **Home** shrinks Bots to one
visible row. Double-click the divider to reset it. Zana remembers the split for
each View on this device.
Select the **Bots** heading to collapse the list. To hide unpinned bots, choose
**Pinned only** in **Organize bots**, or select the pin button beside the
heading if your sidebar shows one. Each View keeps both choices when you open a
project or restart Zana.

In the sidebar, open **Organize projects** and turn on **Hide empty
projects** to hide projects with no visible threads or CLI agents. Zana remembers
your choice and keeps machine headings, Default Project, and your selected
project visible.

To archive a thread from a Project sidebar, open the three-dot menu beside
its name and choose **Archive**.

On desktop, **New Window** opens the current page in a separate window and
keeps the original open. **Back** from a Project returns to a cross-project view
in the same window.

## Basic and Advanced

Switch between **Basic** for conversations and **Advanced** for the full set of
tools using the controls at the top right. Hover over either button or Tab to
it to see the view name. On wider windows, the highlighted button also shows
its name. The down arrow opens **More controls**, including notifications and
appearance.

The sidebar highlights your current conversation. In Basic, use **Search everything**
to find messages, teammates and recent files. **Needs you** collects conversations
waiting for input. **Files** returns you to files you opened in recent chats.
See [Navigate in Basic](help/basic-view-home.md#navigate-in-basic).

In Basic, New Chat has a grid background with a subtle moving line. The grid stays static when reduced motion is enabled.

On desktop, Basic and Advanced use the same compact height for sidebar page
links. In Basic, project names appear below conversation titles. Hover between
**Bots** and **Conversations** to reveal the resize grip. Drag it, or focus it
and press **Up** or **Down**, to give either list more room. Double-click the
divider to reset the saved split.

Choose **Zana** in the Basic sidebar to return to your built-in super
agent’s conversation. The card is highlighted while that conversation is open.
Choose **New chat** under **Search everything** to start a separate conversation.
For help using the app, choose **Zana Helper** under **Bots**.

The conversation header shows Zana’s name and logo.
Hover over a message or focus its action buttons to see the compact toolbar.
The toolbar stays visible on touch screens. Choose **Reply in thread** on
an answer to draft a reply in the side panel. Select the reply count or
**View thread** to reopen the discussion. In Advanced, open projects from the
**Machines** tree.

Use **+** in the **Machines** header to connect another machine. If a workspace
provider is enabled, choose it from the connection methods. SSH and the installer
command are available alongside installed providers on desktop. Use **+** beside
an existing machine to add a folder, create one or clone a repository.

If a remote machine goes offline, give its connection time to recover. The
composer enables Send again when the machine reconnects. Use SSH setup only
for machines you access through SSH. Check the last message in a thread before
resending work that was interrupted.

When an agent finishes a browser activity, a globe and a short description
appear in the conversation. The caption describes the browser step. Check
the agent’s reply for the overall task result.

## Signing in with the desktop browser

Zana’s browser tabs and sign-in popups identify themselves as Zana Browser
and use the bundled Chromium engine with JavaScript enabled. If a site still
rejects embedded browsers, return to the page where you started and choose
**Open in external browser** to sign in there. That sign-in stays in your
external browser unless you import its cookies.

You and agents in all threads share one browser profile on this desktop.
If you sign in to a site or import cookies in **Settings → Browsers**,
agents can use that account in their own tabs. Signing out can affect every
tab. Agents still need an explicit handoff to control a tab you opened.
Local headless browser sessions use separate profiles.

Closing the last tab keeps cookies. When you quit Zana, session cookies
expire. Cookies with a future expiration date can survive a restart. A site
can still end your session or keep information only in the tab you closed.

Zana keeps your existing personal browser profile. If you previously signed
in only in an agent tab, you may need to sign in once in the shared browser.

Keep the page that starts sign-in visible while it loads. Zana opens the
sign-in popup in a new tab in the same panel so it can report back to the
original page. Hidden tabs cannot open popups, and their blocked requests
do not count toward the limit of three popups per tab in ten seconds.
If a site reports a blocked popup after several attempts, wait ten seconds
and try once more with the page visible.

## Custom views

Use **View** in the top bar to switch layouts. After an upgrade, **Default**
opens with your usual sidebar and tabs. Saved Views remain in the picker, and
Salesforce starter Views appear when their provider is installed. **Customize
view** opens the editor in the center. If a browser tab is open in the side
panel, closing the editor returns you to the same browser page.

Open **Manage Views** from the View switcher to see all built-in, plugin, and
personal Views, including hidden ones. The list marks the View currently open
and the one that opens on startup. Choose **Customize** on a row to edit its
layout while keeping the current View open. Saving or going back returns you to
the list.

The **Visible** or **Hidden** badge beside each View name shows its switcher
status. **Hide** removes a View from the switcher immediately. Use **Show** to
bring it back. Default is always visible. The row's **More actions** button offers
**Duplicate**, **Set as startup View**, and **Delete** for personal Views.
Deleting a personal View removes its layout. Your threads and records remain
available. Use **Browse templates** to discover additional Views.

On desktop, drag a page row or section heading to save the sidebar order for
the current View. In **Advanced**, you can also drag **New Chat** to a different
position. It stays visible, and moving it doesn't change your View's home page
or the **Basic** sidebar. In the editor,
drag a row by its handle in the **Order** column or use the move buttons in
either **Basic** or **Advanced**. In **Basic**, add pages from **Available to add** or
choose a **Basic home**. **Save view** applies changes from both tabs.

In an Advanced View, open **More → Customize view** and use **Available to add**
to find optional pages, including pages from other plugins. To take a shortcut
off the sidebar, right-click it and choose **Remove from View**. You can add it
again in the View editor. Use the **Plugins** hub to manage installed plugins.

You can also ask from a regular Zana thread. For example, say “Rename my Field
delivery View to FDE and hide it from the switcher.” The `views` tool finds the
View and saves the requested changes. The terminal equivalent is `zcc views`.

**Customize with AI** opens a thread in the right panel. Send a message or ask
a follow-up while you edit. The selected agent receives the current View
layout, eligible bot names, and local page names. Use **Review View changes**
on the reply and **Apply to editor** to update the draft, then **Save view**.
**Save view** and **Cancel** stay below the settings pane while the assistant is open.
On a phone or in a narrow window, close the panel to return to settings.

To build a personal page, turn on **Install plugins from a local folder** under
**Settings → Experimental**. Ask the agent to build the page, review the reply, and choose
**Build page**, and try the preview. Choose **Add to** your View or **Make
Basic home**, then **Save view** to keep that placement. Open the page and
use **Customize with AI** again to request an edit.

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

Open **Machine and project** to find **Recents** at the top of the picker.
It shows up to four locations where you last started a thread, newest first.
Search to find any available project, or on desktop select a machine to browse
its projects.

In an existing desktop thread in Advanced mode, the header shows the machine,
project and Git branch. Choose another location there to start a new thread.
The current thread stays where it is. Open **Thread context** for the full names.

As you scroll through a long reply, a pinned prompt shrinks to one line with
its attachment count. Click it to see the original message and attachments.
Press Escape or keep scrolling to return to the reply.

Click the follow-up field or start typing to reveal the full composer.
An unfinished draft keeps it open. With an empty draft, press Escape or
click outside to return to one line. When the checkout has changes, select
**Review** to open the diff or the file count to pick a specific file.

Hover over your message or tab to its toolbar to copy the text. Open **More message actions** to copy a link to the message, use an installed plugin action, or edit the message when the thread is idle.

Thread messages automatically align each Markdown block with its text
direction. Hebrew and English can appear in the same message, with list
markers and quote borders on the corresponding side. Code blocks stay
left-to-right.

You can write prices like `$50/month for compute and $5/month for storage`
directly in a message. For inline math, put dollar signs next to the formula,
as in `$2x + 1 = 5$`.

---

## Agents

The **Agents board** is the home base for orchestration: every running session
across every project, grouped by status — *needs you*, *working*, *idle*,
*done*. It's the answer to "which of my agents is stuck?" without tabbing
through terminals.

The gold badge on **Bots** counts working bot conversations, even when the
toggle is off. On a Project’s board, it counts only that Project’s conversations.
Select **Bots** to show or hide them. Conversations waiting for your input
stay in **Needs you** and don’t count as working.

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

On macOS and Linux, a terminal plugin such as Herdr can display a local CLI
Agent inside its usual tab. Open the agent from the project sidebar. Its first
pane shows the running harness and accepts input immediately. In Herdr, choose
**Split right** or **Split below** to open a shell beside it. You can switch
agents and return to the original prompt. Zana’s agent controls still operate
on that same process. If the plugin cannot attach, the tab opens the built-in
terminal.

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
Select a bot in the sidebar to open **Home**, its ongoing conversation. Send a message, file, or image to start a discussion. Click the reply count to read or respond in the side panel. On a post with no replies, use **Reply in thread** to start one.

Choose a Project when creating a bot or change it in **Settings → Project and access**. For a [remote bot](help/bot-conversations.md#run-a-bot-on-a-remote-machine), select a Project on a connected machine. Open Home and follow replies from the same sidebar.

A discussion uses its provider’s permission settings. Its background jobs and routine results return to that discussion. In Home, a new finding starts a post, and recognized updates to that finding arrive as replies without opening the side panel. Monitoring checks stay quiet when nothing changes. Scheduled reminders and requested reports still arrive as separate posts. See [Routine updates](help/bot-conversations.md#routine-updates).

Find **Routines** under **Activity** in Basic or **Overview** in Advanced. Set a one-time reminder or use an explicit time zone for recurring
work. Fixed reminders run without an AI turn. Start a turn in a topic before
scheduling AI work there so the routine can preserve the accepted turn’s execution
settings. A bot can start a saved routine from chat only while the current turn has
enough permission for that routine.

Open **Settings → Plugins → Bots → Vault** to manage saved items across bots. The **Vault** tab in a bot’s profile shows its shared items. In the item editor, switching off **All current and future bots** restores your individual selections for that edit.

Open the bot’s **Library** to see its memories and background jobs. Choose
**Add memory** to write a note, or choose **Save to memory** on a bot reply to
review and save that reply. You can search, correct, or forget memories owned by
that bot. Expand **Files** to choose a conversation or job and browse its saved
files. The desktop starts scheduled checks by default. To keep a bot working when the desktop closes, [enable autonomous scheduling](help/bot-conversations.md#keep-working-when-the-desktop-closes) on a prepared remote machine. Use **Monitor** to send independent assignments, review retained threads or relaunch a stopped service.

---
## Zana Helper

Open **Zana Helper** from the Bots panel and choose **Chat** for help using Zana or feedback on a prompt. It uses the provider selected for the conversation. If you already created a bot named Zana Helper, look for the built-in bot with a **(built-in)** suffix.

In Helper’s **Library**, choose **Browse Zana guides** to search offline. To control guide downloads, open **Settings → Plugins → Bots → Configuration** and adjust **Download Zana guide updates**. Newer compatible guides are downloaded in the background.

## Scheduler

The **Scheduler** runs recurring tasks — a nightly review, a periodic
dependency audit, a morning digest. Scheduled runs report into the Inbox
(folded as routine so they don't crowd the feed) and can notify you when they
find something worth surfacing.

Collapse the sidebar to give Scheduler more space in a narrow window.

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
