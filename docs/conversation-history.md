# Conversation history

Choose **History** in the sidebar to open a full page alongside the navigation. From the global sidebar, History starts with all projects. From a project sidebar, it starts with that project selected.

Use the sidebar to go elsewhere or **Back** to return to the previous page. When you open a conversation and come back, History restores the tab, search and filters. Changing filters replaces the current navigation entry, so Back skips those changes. Search text stays out of the URL.

## Find and preview a conversation

Choose **Threads** or **CLI Agents**. History groups recent conversations under **Today** and **Yesterday**, then by date in your local time zone. Each result shows the harness and project. A thread can also show a short excerpt of the latest reply. **Archived** marks threads you can read without restoring.

- Use the project picker to narrow either list. In **Threads**, filter by **Unarchived** or **Archived**. History keeps your project, search text and thread status when you switch tabs.
- Search shows ranked results with dates beside the titles. Threads search titles and saved messages, with title matches first. CLI Agents search titles. A highlight marks the first occurrence in each matching title, excerpt or preview message. **Clear search** returns to date groups.
- Select a result to read it. With focus on a result, use **↑** and **↓** to preview neighboring conversations. On a narrow screen, **Results** returns to your place in the list. Reading a preview starts no process.
- Choose **Retry preview** after a read failure. **Refresh history** reloads the current filters and clears the selection. Use it if a desktop snapshot expires.

## Continue work

- **Threads** includes archived and unarchived conversations. Choose **Open conversation** to see the full timeline. When a result includes a matching message, opening it jumps to that message, even if it falls outside the preview. Choose **Restore conversation** to continue an archived thread. A destroyed environment remains readable but cannot be restored. Previews use the latest 20 timeline segments, omit tool payloads and delegated threads, and label shortened history.
- **CLI Agents** lists local conversations from supported harnesses in registered projects. Expand **Harness support** to check preview and resume availability. **Resume conversation** opens the exact saved provider session in its original project. Remote CLI history is unavailable.
- The CLI launcher keeps eight recent conversations and links to **Browse all history**.

Closing a tab does not erase its native transcript. History is reconstructed from the thread database and provider stores, so it survives application restarts. The application does not invent a fresh conversation when a selected native session is missing: it reports the problem.

## Persistence and scope

Thread history reads `threads` and `thread_events` from the product database through `GET /api/v1/threads/history`. Hidden automation threads are excluded. Pages contain 40 rows; title/message search is parameterized and treats SQL wildcard characters literally. Restore uses the existing unarchive endpoint and rejects destroyed environments.

Desktop CLI history uses window-owned, expiring snapshots. Rows expose opaque handles. Main resolves the original registered project and canonical path again before preview or launch. Provider-native IDs and filesystem paths are never accepted from the renderer. Preview/resume revalidates the native transcript's project membership.

Claude JSONL files and Codex rollout JSONL files remain the source of truth. `conversation-index.json` in the app data directory is a metadata-only cache, written atomically and serialized; it contains no transcript bodies. It is capped at 10,000 entries, scans use bounded reads and concurrency, and a corrupt cache can be rebuilt. Codex human-input events avoid using injected context as conversation titles. OpenCode uses its native SQLite database read-only through the runtime-specific SQLite binding.

Each snapshot expires after ten minutes. Global scans cover up to 64 registered local projects and retain the newest 10,000 collected rows; selecting a project scopes the scan directly. An unreadable project does not hide the results from other projects. Previews are limited to 500 text messages, 64,000 characters per message and roughly one million characters total; JSONL reads additionally stop at 4 MiB. The UI labels shortened previews. Tool payloads and system messages are omitted.

## Verification

Focused tests cover filters, pagination, stale responses, restored navigation, transcript parsing, missing/cross-project sessions, native-store symlinks, cache reconstruction, reader failures, and exact resume validation. `e2e/conversation-history.spec.ts` runs against built Electron with an isolated HOME. It checks archived-thread search/read/restore/follow-up, large native previews, app restart and exact Codex resume arguments. The fixture disables bundled skill injection so it exercises history independently of skill catalog changes.

Run the live mode/reasoning suite followed by live Memory retrieval for changes affecting launch/resume, as required by `AGENTS.md`. OpenCode launch changes also require its deterministic launch-boundary spec and live agent-picker check. These attach checks require the appropriate running app, plugins and native harness configuration; a preflight return is not successful verification.
