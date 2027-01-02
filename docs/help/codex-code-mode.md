# Code Mode for Codex

Open **Plugins → Codex provider → Settings** and choose **Project reads (experimental)**. Start a new Codex conversation after changing the selection. Existing Codex threads and their forks retain their original tool list. If you turn off a runner and an older conversation tries to use it, the call is refused. Start a fresh thread to get the new list.

| Project reads | What Codex can use |
| --- | --- |
| Direct tools | The usual tools. This is the default. |
| Direct tools and programs | The usual tools plus `zana_program`. Codex can combine reads, process the results and return a short answer. |
| Programs only for supported reads | Eligible reads go through `zana_program`. Actions, essential tools and unsupported reads stay available separately. |
| Direct tools and snapshots | The earlier `zana_execute` experiment filters a fixed Library or Scheduler snapshot with synchronous JavaScript. |
| Adaptive reads | Keeps the available Scheduler and Library lists visible. Offers a read-only snapshot for larger filters and joins. |

**Load tools on demand** is independent and off by default. It groups eligible tools in `zana_tools` for native discovery. Important tools such as the question and workflow tools stay visible. Zana checks the Codex version, provider and model catalog before deferring definitions. If it cannot verify support in two seconds, it uses the ordinary list. Discovery can reduce the first prompt and add requests later. The 128-tool session limit still applies.

These controls apply to Codex conversations. CLI Agents and the Claude Code, OpenCode and Pi providers retain their normal tool interfaces. [Code Mode Bot routines](bot-conversations.md#code-mode-routines) use the shared runtime independently.

## Exclude a native Codex plugin on one machine

For Zana Codex threads, you can keep a native plugin installed and exclude it when the thread starts its Codex process. In the execution machine’s Zana data directory, create `codex-plugin-exclusions.json`. The usual path is `~/.zcc/codex-plugin-exclusions.json`. A host configured with `ZCC_DATA_DIR` or `ZCC_CENTER_DIR` uses that directory instead.

Use a JSON array with the exact plugin and marketplace identifiers from the Codex configuration. For example, `["example-tools@my-market"]` excludes one plugin. The list supports up to 64 entries and 8 KiB. Names may contain letters, digits, underscores and hyphens. Invalid lists are ignored. Use this preference to reduce startup context, never as a security boundary.

This applies to the entire native plugin, including any skills, agents or MCP servers it contributes. Standalone Codex, CLI Agents, other providers and Zana’s own plugins keep their existing settings. Custom app-server launchers manage their own arguments. The host never edits Codex’s configuration. Running processes keep the catalog they started with.

To use the plugin again, remove its entry or set the array to `[]`, then open a new thread. Excluding a plugin does not delete its files.

## Try Adaptive reads

1. In **Plugins → Codex provider → Settings**, choose **Adaptive reads** under **Project reads (experimental)**.
2. Turn on **Load tools on demand (experimental)** to defer other eligible tools. Leave it off to keep the full tool list and still use snapshots.
3. Start a new Codex thread. Ask “How many schedules are enabled?” and then “Which enabled schedule has the most unresolved runs?”

With both settings enabled, the first question can use `schedule_list` directly. The second can use `zana_execute` to join schedules and open runs. A Scheduler snapshot requires both `schedule_list` and `schedule_runs`. A Library snapshot requires `library_list`. These three reads stay visible whenever the host supplies them. The mode never grants additional access.

For other read-only tools, compatible Codex clients receive guidance to find an exact match and call it in one execution when the arguments are known. Codex can still request the schema separately. The agent chooses how to answer. Actions retain their usual permission checks and approvals.

To return to the default, select **Direct tools**, turn off **Load tools on demand**, and start a new thread. These settings are part of the Codex provider. No additional CLI flag or SDK method is required.

## Try a program

Ask “Which enabled schedule has the most unresolved runs?” or “Find the paths of Library notes tagged idea.” The agent can use `api()` for available groups, `api("scheduler")` for method details, and `await tools.schedule_list({})` to perform a read. Each program is an async JavaScript function body. For example, this program returns a ranked list only if the run history is complete.

```js
const [list, page] = await Promise.all([
  tools.schedule_list({}),
  tools.schedule_runs({ limit: 100 })
])
if (page.truncated) return { incomplete: true, total: page.total }
return list.schedules.filter(s => s.enabled)
  .map(s => ({ name: s.name, open: page.rows.filter(r => r.scheduleId === s.id).length }))
  .filter(s => s.open > 0)
  .sort((a, b) => b.open - a.open)
  .slice(0, 5)
```

For a simple count, use just `schedule_list`. The older Scheduler snapshot always loads schedules and open runs together.

| Group | Data available to programs |
| --- | --- |
| `library` | `library_list` returns document paths, titles, summaries and tags. |
| `scheduler` | `schedule_list` returns id, name and enabled status. `schedule_runs` returns up to 100 open runs in the default seven-day window. Filter by schedule IDs or reason codes. |
| `inbox` | `inbox_search` returns headers and pagination status. Use `query`, `limit` and `before`. |
| `pull_requests` | When PR Monitor offers it, `pr_monitor_list` returns the tracked PR summaries visible to the regular tool. |
| Other plugins | The tool owner must declare an eligible read. Available operations depend on the session. |

The host supplies identity and applies normal tool policy for plugin reads. Programs cannot request a different thread or project. The QuickJS guest has no direct filesystem, network, process, or credential access. A plugin read can reach the same service as its direct counterpart. Mutations such as retries, launches and messages use the normal action paths.

Each active session runs one program at a time. A program may make 12 calls, with up to four concurrent, and has a 15-second wall limit and a 10-second limit per host read. Each guest execution burst has a 150 ms interrupt budget. Limits include 16,384 source characters, 32 MiB of guest memory, 2 MiB of input, 8 KiB of result JSON and 64 KiB of JSON state. The guest runs on the provider bridge thread. Cancelling a wait cannot undo an operation already started by another service.

Use `store(key, value)` and `load(key)` for small values within an active session. State resets when the bridge session is recreated. Failed and incomplete reads do not commit changes to that state. A response with `partial: true` identifies the reads that may be incomplete. Narrow the query before trusting a count. A failed call supplies no answer.

The synchronous snapshot alternative has a 4,096-character source limit, 1 MiB of input, 16 MiB of guest memory and 8 KiB of result JSON. Its Library variable is `docs`. Its Scheduler variables are `schedules` and `runs`.

## Repeat the comparison

From the repository root, run `node --import tsx scripts/compare-codex-tools.mjs --live 1 programs` under Node 22 with a signed-in Codex CLI. This uses model quota. Each repetition runs four prompts in direct, simulated compact, mixed and program-only configurations with neutral instructions. Omit `programs` to repeat the older snapshot experiment, which encouraged the snapshot tool.

The fixture uses 20 schedules, 100 open runs and 80 documents. Only synthetic reads are implemented. The compact tag filter and grouped count parameters exist only in the benchmark. Each JSON line records correctness, actual tool calls, reply bytes, elapsed time and reported token usage. Compare uncached and cached input separately. This exercises the provider adapter with fixture data, independently of desktop settings and live services.

## Duplicate skill entries

When a new Codex thread starts, Zana checks for matching single-file copies in the machine’s shared agent skills folder. If a Zana plugin copy has the same name and identical file contents as a skill in the thread’s managed snapshot, Codex can hide the shared copy for that session. Neither file is changed. Direct Codex sessions and other providers keep their existing catalogs.

Zana skips this optimization for existing native skill rules, manual skills, linked files, additional resources, different versions, and clients that cannot confirm their settings. A new thread checks the current files again.
