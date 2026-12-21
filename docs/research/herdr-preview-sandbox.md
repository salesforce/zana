# herdr-preview and the plugin sandbox (#1214 PR 6)

Decision (2026-12-21): herdr-preview stays a reviewed sandbox exception. It is not confined, and its exception text says so. This note records why, what was rejected, and the route for a future plugin that needs the same capability.

## Why a confined herdr-preview protects little

- The herdr socket API takes commands. `layout.apply` accepts a pane `command` (`plugins/herdr-preview/workbench.mjs`, the `pi` starter), and `pane.split` and `agent.focus` go over the same socket.
- `agent-pty.py client|relay` is a PTY relay into the herdr TUI. Input is keystrokes into a shell-capable terminal, and `pi` is an agent with shell tools.
- A confined worker that can reach the socket or the relay can therefore run commands as the user. Sandboxing the relay JavaScript would not remove that.

## What the worker needs today

| Need | Where | Effect under a HOME-hiding profile |
|---|---|---|
| Find `herdr`, `python3`, `pi` on PATH plus `~/.local/bin`, Homebrew, `/usr/local/bin`, `/usr/bin` | `workbench.mjs` `findExecutable` | `realpath`/`stat`/`access` on HOME paths are denied |
| Herdr config copy, `~/.config/herdr`, `~/.local/state` | `workbench-config.mjs` | HOME read and write denied |
| Socket dir `/tmp/zcc-herdr-<uid>` | `workbench.mjs` `shortConfigRoot` | `/tmp` write |
| Unix socket connect to the session socket | `herdr-socket.mjs` | Works under the legacy profile; unproven with a grant and `net: false` |
| Agent terminals and fleet: `spawn(python3 ... agent-pty.py / fleet-host.py)` with piped stdio | `agent-workbench.mjs`, `fleet-workbench.mjs` | Children inherit the worker profile, so the herdr server and every pane it starts would be confined |

## Options considered

- **Move spawning to `api.process.spawn`.** Not possible: that API discards child output and has no stdin.
- **Fixed path grant.** `python3` may be a pyenv shim, `pi` lives in a tool directory and herdr's location is user-chosen. `exec` entries resolve at spawn time, not per call.
- **User-chosen read and exec grant.** Needs broad HOME read for a plugin that launches arbitrary shells, and panes would stay confined.
- **Host-side process service (6a/6b).** A bundled-only host API that runs a frozen list of binaries outside the worker profile and hands the worker a handle. It fixes the confined-children problem, but it does not fix the exec-primitive problem above, so it was not built.
- **Keep the reviewed exception (chosen).** No code, honest consent text. At PR 8 the unconfined plugins are browser-automation, the agent-CLI providers, storage-retention and herdr-preview, and PR 8 and the release note must say so.

## Route for a future plugin

Confinement needs a host socket proxy with a closed method set for the socket and the relay (as in #1257), not a byte bridge. If a host process service is revisited, the review found these requirements:

- The launch table (binary names, argv template, parameter schema) lives in code keyed by plugin id, not in a re-read manifest. Fix #1256 before or inside that work.
- Resolve binaries from a fixed search list (no host `PATH`), skip directories not owned by root or the user or that are group or world writable, resolve pyenv shims to the real interpreter, and spawn the canonical path.
- The host creates temp directories (0700, outside worker write roots); the worker gets an opaque id, not a path. Build a minimal environment from scratch and strip `PYTHON*`, `PYENV_*`, `DYLD_*`, `LD_*`.
- Bound the bridge (credit-based flow control, a per-plugin budget, independent directions), give each launch a state machine (`starting`, `live`, `closing`, `dead`), and treat helper stdin EOF as "kill everything you started".
- The service would run in the server `utilityProcess`, so verify it through the built app and add a plain-Node test for standalone hosts.

## Still unproven

- Whether Seatbelt `net: false` also denies unix-socket `connect` (the legacy profile does not).
- Whether bubblewrap `--unshare-net` keeps the socket reachable through a `/tmp` bind.
- A real herdr run under enforce for named sessions, agent terminals and fleet.
