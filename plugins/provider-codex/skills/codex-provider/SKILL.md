---
name: codex-provider
description: "Diagnose ZCC-specific Codex session controls, model acceptance, and durable goals."
---

# Codex provider

Codex supports structured plan requests, editing and rerunning eligible messages,
and compaction through the thread’s supported controls. Inspect the thread with
`zcc thread show <id> --json` before recovery actions, and use `zcc guide threads`
for the commands available in this build. Clearing a durable active Goal requires
provider confirmation.

In the thread composer, open the settings beside Send and look for **Speed**
below **Thinking**. Fast can cost more and applies from the next turn.
Choose Standard to clear a previous Fast selection. The picker respects
the provider settings and the model's advertised tiers. If Speed is missing,
check the selected machine's model catalog and whether the instance disables
non-default service tiers.

For tool discovery, check **Plugins → Codex provider → Settings**. Choose
**Adaptive reads** under **Project reads (experimental)** and enable **Load
tools on demand (experimental)** for the combined pilot in new threads.
Direct tools is the default. Use `schedule_list` for counts and
`schedule_runs` for run history. The Scheduler snapshot reads both sources.
Use `zana_execute` for large joins or Library filters when offered.
If a read is deferred and the client provides `ALL_TOOLS`, find the exact
qualified name and call it in the same execution when its arguments are
known. Inspect the schema if uncertain. Keep normal approvals for actions.

When a native plugin is available in standalone Codex but missing in Zana,
check the execution host’s `codex-plugin-exclusions.json` in the Zana data
directory (usually `~/.zcc`). Entries are exact `plugin@marketplace` IDs.
The default thread launcher reads this list when it starts Codex. Existing
processes keep their original catalog. No global Codex change is needed.

Unlisted model IDs are accepted by this provider; acceptance does not establish
account access. Select the actual execution machine in the thread composer when
inspecting its model catalog. `zcc machine provider-cli status <host-id> --json`
checks the host’s installed provider CLIs.

ZCC injects its lifecycle hooks into Codex's session-flags config layer (no file is written
to `~/.codex/config.toml`). Codex appends hooks per config layer, so user and project hooks
still run alongside ZCC's. For a local Codex binary ZCC has verified (a one-time probe per
path and version confirms Codex computes the same hook hashes), ZCC passes a `hooks.state`
override trusting only its own hooks, so user/project hooks keep their normal trust state. If
the probe is pending, fails or mismatches, and for every remote (SSH) launch, ZCC falls back to
the global `--dangerously-bypass-hook-trust`, which also skips the trust prompt for enabled
user/project hooks in that session.

Use the core CLI skill for command syntax and official Codex guidance for
upstream product behavior.
