# Keeping Zana responsive

## Opening Zana and switching between conversations

The tabs and sidebar share the initial list of conversations in each window. Zana refreshes the list after a reconnection and reconciles changes that arrived while the list was loading.

The main window loads conversations, the scheduler, Plugins, Follow-ups and Goals when you open those screens. It loads the terminal renderer when the first session needs it. In a split layout, a hidden conversation keeps its draft and pauses its conversation and approval reads. Restoring the pane refreshes its contents. If two visible panes show the same approval, they share one subscription.

## Finding files

Quick Open and the command palette’s `@` mode share the project’s file list. On larger projects, a background worker ranks matches while you type. When the cached list is more than 30 seconds old, reopening search refreshes it. If a newly created file is missing, reopen search after that interval.

Searching file contents is separate. Editing the query or closing the search panel cancels the previous scan in that window. The search reads a limited number of files at once and preserves the original result order. Existing limits still apply, including 8,000 indexed files, 1 MiB per file for content search and 500 matches in total.

In a Markdown preview, Find reuses the current matches when you press Enter or Shift+Enter. It scrolls to the matching text, including a line near the end of a long code block.

## Measuring startup

At launch, Zana starts loading the local server’s code while the host initializes. The server waits for the host identity before receiving its startup configuration and opening the project data. The app still waits for the existing connection checks before requesting the window.

For contributors, the built Electron test in `e2e/bb-performance.spec.ts` attaches `startup-stages.json`. Times are milliseconds on the main process’s performance clock. Compare consecutive marks to separate shell setup, recovery, services and connection establishment. Since the two processes overlap, the interval from `host-ready` to `server-ready` measures only the remaining wait for the server. Compare `runtime-start` to `runtime-ready` for the combined time. The last mark records the window request. Use Chromium’s first contentful paint and the first editable input separately to measure what users see.

Run performance comparisons against the same build configuration and the same data. A new database index for open tasks is built once during the upgrade. Large local histories can make that first opening slower than later launches.
