---
name: inline-vis
description: Render interactive HTML directly in a reply or show an HTML or Markdown file inside the conversation. Use when the user should see a visualization without opening a separate tab first.
---

# inline-vis

## Remote conversations

If the host identifies a remote chat as the controlling surface, the user cannot see Zana's desktop panels or inline visualization UI. Do not follow the desktop presentation steps below. Return useful text through the configured conversation delivery tool; use a supported remote artifact or authenticated web-preview link only when available. Do not claim that a local file path, localhost URL, or desktop panel was shown to the remote user. Hidden browser automation and file creation for your own work remain available. A desktop handoff must be opened by the user in Zana.


## Small interactive pages

Use a top-level `inline-vis` fenced block for self-contained HTML in an assistant reply. No file or tool call is needed. Close the fence to run the page. Use four backticks if the HTML contains triple backticks.

````text
```inline-vis
<button onclick="this.textContent = 'Done'">Try it</button>
```
````

Inline the CSS, scripts and data. Use CSS variables such as `--background`, `--foreground`, `--border`, `--muted-foreground` and `--chart-1` through `--chart-6` with fallback colors. Use natural content height. Avoid viewport-height layouts in a frame that sizes to its contents. Use labeled controls, keyboard support and accessible text for charts.

## Saved pages and documents

For a deliverable the user can reopen, save a UTF-8 HTML or Markdown file in thread storage, or use the workspace when the file belongs in the project. Emit one directive on its own line outside a code fence. Use a relative path. Choose the matching source.

```text
::inline-vis{source="thread-storage" file="reports/result.html"}
::inline-vis{file="docs/summary.md" height="360"}
```

The optional height is an integer from 80 to 2000 pixels. HTML fits its content up to that limit. Long Markdown cards expand in place. Keep files under 5 MiB. Prefer self-contained pages. Raw JSX needs bundling. Avoid secrets, external dependencies and assumptions about cookies or local storage. The page runs in an isolated frame.

Use `::doc` for Library cards. Use `preview_file` when the user asks for a side-panel preview. The older `::vis` form is supported.
