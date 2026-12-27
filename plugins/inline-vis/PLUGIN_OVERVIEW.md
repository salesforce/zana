Show interactive HTML and Markdown directly in assistant replies. Ask Codex or Claude to “make a small interactive chart in an inline-vis block” or “save this report in thread storage and show it inline.”

## HTML in a reply

A fenced block labeled `inline-vis` becomes a sandboxed page once the block closes. It needs no file. Use **Show code** or **Copy** to inspect or reuse the source. The page follows the app theme and fits its content between 80 and 2000 pixels.

## Files

Use a relative path in a message directive. The default source is the workspace. The older `::vis` name also works.

```text
::inline-vis{file="charts/out.html" height="480"}
::inline-vis{source="thread-storage" file="reports/summary.md"}
```

Use **Refresh** after editing a file, **Open** to view it in the side panel, or **Show more** to expand a long Markdown document. An explicit height caps HTML and sets the collapsed height for Markdown.

The plugin reads UTF-8 HTML and Markdown up to 5 MiB, subject to host read limits. Inline previews can embed local images, stylesheets and scripts. Keep pages self-contained for portability. Scripts run in an isolated frame without access to the parent document or its storage.
