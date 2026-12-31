# Caveman

Caveman is an optional Zana plugin for reducing the command output an agent reads. It offers short replies, a filter for piped output and local usage statistics. It never runs a command on your behalf or changes the model, permissions, reasoning effort or required checks.

## Start with one Project

1. Install **Caveman** from Plugins. Use the Zana CLI from the same build as the app.
2. Open **Settings → Plugins → Caveman** and choose a Project.
3. Select **Concise** for the single instruction “Answer concisely.” Choose **Compact** to also teach the agent to pipe noisy output through Caveman. Each Project starts **Off**.
4. In Compact, try **Tests**, **Logs**, **Search** or **Diff**. Switch between **Summary** and **Original**. Pasted text stays in the preview panel and does not contribute to usage.
5. Start a new visible, top-level Codex thread. After it runs a command, click **Refresh** in Caveman.

The original Light and Balanced settings and their CLI aliases map to Concise. Choose Compact explicitly to start filtering. Open threads keep the instructions they received at launch. Off immediately stops collection. After a plugin reload or restart, start a new thread. CLI Agent terminals, child threads, forks, plugin-launched or hidden conversations and other providers do not receive the rule.

## Filter before the model reads the result

Only an explicit pipe filters output. An agent can choose to use the pipe when Compact is enabled. The host’s normal tool completion notifications arrive after the model has received the output, so unpiped commands are unaffected.

These examples are for Bash or Zsh in a Compact thread. Use `pipefail` so a failed command still makes the pipeline fail. Use `2>&1` when both output streams need filtering. The filter cannot see the preceding process’s exit status. It never infers success from a partial log.

```sh
set -o pipefail
pnpm test 2>&1 | zcc caveman compact tests --zcc-stdin
cat build.log | zcc caveman compact logs --zcc-stdin
rg -n 'retry' src | zcc caveman compact search --zcc-stdin
git diff | zcc caveman compact diff --zcc-stdin
```

From an operator shell outside a thread, include `--project <project-id>` before `--zcc-stdin` and on recovery commands. The CLI needs the running desktop control socket. A remote shell without that connection cannot use this filter. Input must be UTF-8 text without NUL bytes, at most 1 MiB, 100,000 lines and 144 KiB after gzip. A pipe that exceeds these limits fails. Save important output to a private file first if you need a durable copy. Never rerun a side-effecting command just to inspect output.

- **Tests** keeps failures, warnings, nearby context and totals while dropping repeated passing output.
- **Logs** collapses identical lines with a count and prioritizes diagnostic lines. Numbers down the left are original line numbers.
- **Search** prioritizes the first matches per file in numbered search output.
- **Diff** prioritizes file and hunk headers, renames, conflicts, binary changes, untracked paths and security-sensitive edits. A summary cannot replace a complete review.

Short results pass through intact. For larger results, the summary body is limited to 5,600 UTF-8 bytes. Its header reports lines omitted, clipped lines and any priority lines that did not fit. Always inspect the original if information is missing. The original remains available even if the preview stripped terminal colors.

## Retrieve omitted details

Run the `zcc caveman show <id>` command printed with a shortened result. Use the same Project and, for thread calls, the same thread and execution host. Each response returns up to 16,000 UTF-16 code units without splitting a surrogate pair. Copy the next offset printed on stderr to request the next page.

```sh
zcc caveman show <id> [offset] --json
zcc caveman show <id> --lines 12-18 --json
```

Line ranges are one-based and inclusive. Use a smaller range or the offset form for long lines. JSON preserves exact line endings. Concatenate each `text` field and stop when `next` is null. Plain-text CLI output may add a terminating newline. Short output has no recovery reference. Keep IDs private. The plugin retains up to 16 originals in memory across Projects for at most ten minutes of access. Capacity pressure can evict them sooner. Leaving Compact, clearing history or reloading the plugin removes access. Archived and deleted threads lose their recovery entries when the lifecycle event arrives.

## Usage and privacy

Do not pipe secrets. The CLI sends explicitly piped data to the selected plugin over the local control channel. Compression is not encryption or redaction. The filter never writes originals into the plugin database. Ordinary shell and provider histories may still include the displayed summary or retrieved text.

The **Input compression** panel shows bytes in, bytes returned by the plugin and bytes retrieved separately. These in-memory counters reset when leaving Compact, clearing history or reloading. The preview excludes the CLI footer. Byte reductions are not measured token or billing savings.

**Observed usage** shows the latest cumulative totals for threads observed in the last 30 days, capped at 10,000 summaries across Projects. Earlier usage in a long thread can be included. Fresh input excludes cached input. Output includes reasoning. Missing or decreasing counters may leave a thread incomplete. A snapshot can lag a turn. Only the 512 most recently admitted sessions are tracked in memory.

Expand **Tool activity** for counts, reported sizes, duration, failures and cancellations. A zero size means an empty result. An unknown size means the host supplied no size. Notifications are best effort. Codex reports commands and file changes separately. Shell searches and tests count as commands. Other names are discarded. Older summaries appear as **Earlier observations**.

The local database contains Project and thread IDs, rule version, mode, time and numeric counters. It stores no commands, prompts, replies or result text. To erase records, expand **Measurement details**, choose **Clear history** and approve the Project in the desktop sheet. This stops tracking open sessions but leaves the mode unchanged. Select Off and disable or uninstall the plugin to stop using it.

## CLI controls

```sh
zcc caveman status
zcc caveman on
zcc caveman mode concise
zcc caveman mode compact
zcc caveman stats --json
zcc caveman off
```

`on` selects Compact. Stats and status return the same Project summary. History clearing requires the desktop approval sheet. There is no cross-plugin mutation API.
