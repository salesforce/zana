---
name: zcc-preview
description: Open a file in Zana's thread side-panel preview. Use whenever the user asks you to open, show, or preview a file — a report, diagram, config, or source file. Never open files in Cursor, VS Code, or via the open/cursor/code CLI. Prefer Read only for your own inspection.
---

# zcc-preview — visible file preview

## Remote conversations

If the host identifies a remote chat as the controlling surface, the user cannot see Zana's desktop panels or inline visualization UI. Do not follow the desktop presentation steps below. Return useful text through the configured conversation delivery tool; use a supported remote artifact or authenticated web-preview link only when available. Do not claim that a local file path, localhost URL, or desktop panel was shown to the remote user. Hidden browser automation and file creation for your own work remain available. A desktop handoff must be opened by the user in Zana.


Use **`preview_file`** to open a file in this thread's right-hand **preview**
tab so the user can look at it. This is a show-the-user action, not a substitute
for `Read`.

When the user says "open this file", call `preview_file`. Do **not** open the
file in Cursor, VS Code, or with `open` / `cursor` / `code` — those leave this
app.

`Read` stays the tool for **your** inspection. Do not preview every file you
touch — only files the user should see.

## Tool

| Tool | Use |
| --- | --- |
| `preview_file` | Open (or focus) a side-panel preview tab. `path` is relative to the project. Optional `source` is `workspace` (default) or `thread-storage`. Optional `lineNumber` is 1-based. In Modern threads only, optional `view: "changes"` opens the thread's **Changes** view on that workspace file's diff instead of the file. |

The tool is scoped to **this** thread. You cannot open a file in another
thread's panel.

## Workflow

1. Write or locate the file (`Write` / `Read` / `Glob`).
2. Call `preview_file` with that path when the user should see it.
3. Keep talking in the thread — the preview is a side panel, not a reply.

## Showing what changed

Only Modern threads support **Changes**. Omit `view` for CLI Agents and
`thread-storage` files. Requesting changes for thread storage is rejected.
Without an attached environment, a workspace file opens as a normal preview.

The **Changes** view is closed by default. When the user asks what you changed,
or should review a diff before continuing, call `preview_file` with
`view: "changes"` and the most relevant changed file. Do not open it after
every edit.

## When not to use this

- You only need the contents yourself → `Read`.
- You wrote or updated a **Library** document with `library_write` → emit `::doc{path title}` (library-curator). Do not `preview_file` a `.zcc/library` path.
- You want to surface a durable deliverable in the inbox → `inbox_push` with `docs`.
- You want the user to see a web app, dev server, or endpoint → use the **in-app browser side panel** (`zcc-browser`, `zcc guide browser`). A simple URL preview uses `zcc browser create --url <url> --reveal` with the discovered host/instance/generation and current thread; it does not require the Browser Automation plugin. Use that plugin for scripted interactions.

Keep web previews inside Zana unless the user explicitly requests an external
browser. Do not launch Chrome or the OS default browser with `open`, `xdg-open`,
or `start`. Disable development-server auto-open options such as `--open`.
If in-app browsing is unavailable, explain the limitation and provide the URL.
The legacy `browser_open` MCP tool has been retired.
