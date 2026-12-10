# Getting started

Install Zana, open a folder, and give your agent a task.
Watch the short **How To** videos on the [Getting started page](https://zana-ide.com/docs/getting-started/#how-to-heading)
or find the same videos inside Zana.

## 1. Install Zana

[Download Zana](https://zana-ide.com/download/) for macOS or Windows and open the app.

You need **Node.js 20 or newer** (22+ recommended), **Git**, and at least one
supported agent CLI: Claude Code, Cursor, OpenCode, Codex, or Pi. If the CLI
runs in your terminal, you can use it in Zana.

Claude threads, in both Modern and CLI Agent tabs, run the `claude` command
you installed. Zana does not include its own copy of Claude Code. If Zana can't
find `claude`, the Claude provider shows **Not installed** with an **Install**
action. Install [Claude Code](https://claude.com/claude-code), or point Zana
at an existing install: enter the full path of the `claude` binary in the
Claude binary field in Settings, or set `ZCC_CLAUDE_CODE_EXECUTABLE` to it and
restart Zana. Both tab types use a full path from Settings; the environment
variable takes precedence. A bare command name in Settings applies to CLI
Agent tabs only, so Modern tabs keep looking for `claude` on your PATH. If you
use a different agent, Zana does not check for Claude when it starts.

Modern tabs need Claude Code **2.1.337 or newer**. They talk to the CLI over
an interface Anthropic does not document, so Zana only supports versions it has
tested. CLI Agent tabs run the `claude` terminal app itself and have no minimum
version. A daily automated check runs the newest Claude Code release against
Zana, so a breaking release is found quickly.

## 2. Add a project

Click **Add project** in the sidebar and choose your folder. Each project
keeps its threads, terminals, and files together.

## 3. Start a thread

Open **New Chat**, choose your project and agent, and describe what you want
done. Follow the conversation in the thread and check the **Inbox** for
reports and questions.

Zana refreshes an agent's model list in the background. For OpenCode and
Cursor-style agents, where listing models starts a short-lived agent session,
the list refreshes about once an hour, using a quick command-line listing when
the agent offers one so no session is created. That listing only updates which
models exist; **Reload models** in **Settings → AI Harness** runs a full probe
that also refreshes reasoning levels and modes. Click it if a new model or its
options are missing.

## Keep exploring

- [Watch the How To videos](https://zana-ide.com/docs/getting-started/#how-to-heading) — your first project, Squads, mobile access, and Agentforce.
- [Start using Squads](/docs/squads-start/) — put a group of agents on one job, then watch and review the result.
- [Using Zana](/docs/using-zana/) — the full guide to projects, agents, and the Inbox.
- [Connect another computer](/docs/multiple-devices/) — remote hosts need Node.js 22+.
- [Browse plugins](/extensions/) — add tools for the way you work.
