# Getting started

Install Zana, open a folder, and give your agent a task.
Watch the short **How To** videos on the [Getting started page](https://zana-ide.com/docs/getting-started/#how-to-heading)
or find the same videos inside Zana.

## 1. Install Zana

[Download Zana](https://zana-ide.com/download/) for macOS or Windows and open the app.

You need **Node.js 20 or newer** (22+ recommended), **Git**, and at least one
supported agent CLI: Claude Code, Cursor, OpenCode, Codex, or Pi. If the CLI
runs in your terminal, you can use it in Zana.

## 2. Add a project

Click **Add project** in the sidebar and choose your folder. Each project
keeps its threads, terminals, and files together.

## 3. Start a thread

Open **New Chat**. On desktop, the composer appears in the center of the pane.
Choose your project and agent, and describe what you want done. Follow the
conversation in the thread and check the **Inbox** for reports and questions.

Zana refreshes an agent's model list in the background. For OpenCode and
Cursor-style agents, where listing models starts a short-lived agent session,
the list refreshes about once an hour, using a quick command-line listing when
the agent offers one so no session is created. That listing only updates which
models exist; **Reload models** in **Settings → AI Harness** runs a full probe
that also refreshes reasoning levels and modes. Click it if a new model or its
options are missing.

## Try Glass Mode on macOS

Open **Settings → Experimental** and turn on **Glass Mode** to give the desktop sidebar, docks, and split panes a floating glass appearance. Glass Mode is off by default, and switching it on updates open desktop windows immediately.

## Keep exploring

- [Watch the How To videos](https://zana-ide.com/docs/getting-started/#how-to-heading) — your first project, Squads, mobile access, and Agentforce.
- [Using Zana](/docs/using-zana/) — the full guide to projects, agents, and the Inbox.
- [Connect another computer](/docs/multiple-devices/) — remote hosts need Node.js 22+.
- [Browse plugins](/extensions/) — add tools for the way you work.
