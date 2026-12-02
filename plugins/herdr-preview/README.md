# Herdr for Zana

Open **Herdr** in the sidebar and choose a registered local project. Each local project also has a **Herdr** tab. Start **SF Pi + shell** for a two-pane workspace, or **Shell only** for a single terminal. The starter runs your installed `pi` executable. Install the Salesforce extensions in that Pi profile to use SF Pi tools. Reopening the same project resumes its workbench. Choosing **SF Pi + shell** again restores a missing pane and preserves the surviving terminal.

## Herdr in Agents

In **Agents**, click **Herdr view** to open a native Herdr workbench across the work area. Its sidebar shows one space per registered Zana project, with running CLI agents in Herdr’s **agents** section. Each agent has a tab in its project space. Zana CLI sessions and existing agents from local Herdr workbenches appear together. Conversation threads appear in Board and List.

Click a project under **spaces** to switch workspaces. Click an agent or its tab to type in the running process. Herdr can zoom an agent or add a shell beside it. The monitor’s search and Scheduled controls filter the native agent list. Selecting a project’s own Agents page scopes the workbench to that project. An empty space shows its status.

In a Herdr workbench, use the pane controls to split right, split below, zoom or restore the focused pane, and change the terminal theme. The full **Herdr** project tab also includes the pane browser, chat actions and additional terminals.

From the Zana checkout, run `node e2e/herdr/run.mjs --agents-view` to verify a native Herdr agent and Zana CLI agents from two projects in an isolated desktop. The test selects agents in place and checks input against their original terminals.

## CLI agent terminals

On macOS and Linux desktops with terminal replacement support, opening a local CLI agent displays its running terminal inside Herdr. The first agent tab uses the existing Zana session, including its prompt, output and current process. Split right or below to open a project shell alongside it. The controls use your Herdr key bindings, including a remapped prefix. Drag native tabs and divider handles to rearrange the workbench. The palette button uses the shared Zana terminal theme.

The plugin uses a local Herdr binary and Python 3's standard PTY module. Zana opens its regular terminal if either is unavailable. Moving among views preserves the workbench. Closing the last view starts a five-minute window to reopen the same splits, after which the plugin closes its auxiliary shells. Zana continues to own the agent process.

To verify the agent view in a built Zana checkout, run `node e2e/herdr/run.mjs --agent-terminal --screenshots` from the checkout root. The test opens installed Codex and Pi binaries with a disposable home, types into Pi, and opens a companion shell. Set `HERDR_E2E_CODEX_BIN` or `HERDR_E2E_PI_BIN` to select a particular executable.

## Working with panes

- Drag a tab label along Herdr’s tab bar. Drop on the left or right half of another tab to place it before or after that tab. Drag a space up or down in Herdr’s sidebar to reorder spaces.
- Drag the border between two panes to resize them. To swap the focused pane with a neighbor, press `Ctrl+B`, release, then press `Shift+H`, `Shift+J`, `Shift+K` or `Shift+L` for left, down, up or right.
- **Split right** and **Split below** add a shell beside the focused pane. **Zoom pane** and **Restore panes** toggle its size. Right-click inside the live workbench for Herdr’s mouse menu, or press `Ctrl+B`, release, then `?` for keyboard help.
- **Pane browser** shows the tab's actual layout and lets you search panes and filter by status. Select a pane to preview its output. **Open pane** focuses that terminal in the live workbench.
- **Follow pane** opens a read-only view that updates as output arrives. Use the side panel to keep it beside a Zana thread.
- **Use in chat** puts selected text, or recent output when there is no selection, in an editable draft. A source reference identifies the pane. You choose when to send it.
- When a Herdr agent reports a blocked state, the project Inbox gets an **Open pane** link. Each distinct wait for input produces one entry. On desktop versions that support plugin links in Markdown, clicking it opens the pane browser at the original terminal.
- **New terminal** opens an ordinary project shell. Choose the workbench again in the terminal picker to return to Herdr. The terminal honors Zana's font size and color palette.

Mouse gestures are enabled by default. If you previously turned them off in Herdr, set `mouse_capture = true` under `[ui]` in your Herdr configuration to turn them back on.

## Appearance

Select **Theme** in Herdr to change colors, even before opening a terminal. On a narrow screen, look for the palette icon. The pane browser and read-only follower offer the same picker. Your choice also updates other Zana terminals and **Settings → Terminal → Appearance**. **Auto** follows the app’s light or dark appearance. Choosing a named palette such as **Nord** applies it to terminal output even when the app uses a different appearance. The live terminal, pane preview and read-only follower update as you change the palette or font size. The surrounding buttons and sidebar use the app’s colors.

New managed workbenches use Herdr’s `terminal` theme by default, which lets Herdr draw pane borders and labels with the host’s ANSI palette. For a persistent Herdr-specific override, set `[theme]` in your personal Herdr configuration. The workbench honors explicit names, custom colors and light/dark pairs. An already-attached external or demo session keeps its own configuration. [Herdr theme configuration](https://herdr.dev/tui/docs/configuration/#theme)

## Local installation

Install Herdr 0.9.5 and Python 3 on your local macOS or Linux host. The plugin uses your installed `herdr` executable. The optional SF Pi starter also requires `pi` on the host. The plugin uses a distinct Herdr session for each registered project. Terminal settings and pane state belong to that session. Attaching through the plugin keeps your running shells available when you leave the page.

In a Zana build that includes this plugin, install it with

```sh
zcc plugin install builtin:herdr-preview
```

For development, enable **Settings → Development → Bundled plugin development**, then run the following commands from the Zana checkout. The path install tracks the source while the development watcher rebuilds and reloads it.

```sh
pnpm install --frozen-lockfile
zcc plugin build plugins/herdr-preview
zcc plugin install path:./plugins/herdr-preview
zcc plugin dev plugins/herdr-preview
```

Third-party notices for the renderer and parser ship in [licenses](licenses/). The plugin includes a build of xterm 6.0.0 that keeps tracking a held mouse button when Herdr refreshes its mouse settings on focus or resize. To regenerate it after editing `vendor/xterm-mouse.patch`, run `node plugins/herdr-preview/scripts/build-xterm.mjs` from the Zana checkout, then rebuild the plugin. Run `pnpm exec vitest run plugins/herdr-preview/scripts/xterm-mouse.test.mjs` from the same checkout to check dragging, text selection and release of a held button.

To attach an existing local demo, a private `trial.json` beside the plugin can specify absolute `binary`, `config` and `socket` paths, `terminalProjectId` and the optional `terminalSessionId`. A private binary override is also supported on its own. Keep machine-specific paths outside shared plugin sources.

[Herdr keyboard reference](https://herdr.dev/tui/docs/keyboard/) · [Herdr CLI reference](https://herdr.dev/tui/docs/cli-reference/)

## Electron verification

With Herdr, SF Pi (`pi`), and a built Zana checkout installed locally, run `node e2e/herdr/run.mjs` from the checkout root. The test uses a private Zana home and two disposable Herdr projects. It drags tab labels, space labels and a split divider with the mouse, then reopens the same terminal with a shortened output history and reorders its tabs again. It also checks splits, zoom, painted text contrast, exact-pane focus, read-only following, a selection draft, a blocked-agent Inbox link, the live SF Pi starter, and palette changes across the workbench, browser and follower. Set `HERDR_E2E_BIN` for a Herdr executable outside PATH. Add `--build` for a fresh host build or `--screenshots` to attach screenshots to Playwright’s normal test artifacts. To check an older signed desktop, set `ZCC_E2E_EXECUTABLE_PATH` and add `--legacy-host` if that version predates clickable plugin links in Inbox Markdown.
