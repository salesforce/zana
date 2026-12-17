Start a thread, pick Claude Code, and let it work in your repository from ZCC. The plugin drives the Claude Code CLI on the host machine. It streams the agent's work into the ZCC timeline.

## What you get

- Permission modes `accept-edits`, `auto`, and `full`, plus a plan action in the composer.
- Reasoning levels from Low to Max, plus Ultracode, which turns on multi-agent workflow orchestration.
- Checkpoint forks, manual compaction, and native questions from the agent.
- Claude Code skills and CLAUDE.md files from your home directory and project.
- Health, usage, and install status for Claude Code on each host, with an install or update action.

## Settings

- `Claude Code memory`: let Claude Code read and write its auto-memory.
- `Claude Code sandbox`: enabled by default for Accept Edits and Approve for me.
  Turn it off to use Claude Code's own command approvals and sandbox settings.
  Changes apply on the next turn and preserve the conversation.
- `Disable provider subagents`: hide the native Task tool so the agent delegates through ZCC.
- `Disable Workflow tool`: hide the native Workflow tool.
- `Claude in Chrome`: start Claude Code with the browser tools.

## Requirements

- Install the Claude Code CLI (`claude`) on the host machine. The plugin can run the installer for you.
- Sign in with `claude` on that machine. ZCC reads the sign-in state to show account and plan.
- `Claude in Chrome` needs the Chrome extension and a claude.ai login on the host.

## Behaviour changes

The Claude CLI now starts with an allowlisted environment, not a copy of everything Zana can see. It keeps identity, locale, proxy and TLS settings, tool-family variables, and its own `ANTHROPIC_*`, `CLAUDE_*` and cloud-credential families. Secret-looking variables such as `GH_TOKEN`, `NPM_TOKEN` and Slack tokens are no longer passed from Zana's own environment. When names are withheld, the plugin logs one line per distinct set, with names only and never values: "Claude child env: withheld <NAMES>". To restore one, open Settings, Harness, API keys and environment, and add the variable there; provider environment overrides are applied after the filter. The same names are also shown in the thread as a provider warning (once per distinct set per thread) and in health, usage and model-list failure messages. Tool-family variables such as `KUBECONFIG`, `DOCKER_*`, `PYTHON*`, `VIRTUAL_ENV`, `CONDA_*` and `HOMEBREW_*` are passed through unless their names look secret. The filter applies to the Claude provider bridge only; other harness providers and the Claude CLI Agent terminal are unchanged.
