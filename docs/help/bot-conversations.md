# Bot conversations and threads

Open a bot from the sidebar. Your messages appear on the right and bot messages on the left. In Advanced, select the information icon beside the title to see thread context, including the model and project when available. Each message you send from Bot Home starts a new thread in both Basic and Advanced. Your message stays in Home, and the bot answers in the side panel. Send follow-ups in that panel to keep them in the same thread. Home and replies use the bot’s configured location, so neither composer asks you to choose a machine or project. To return later, select the reply count beneath your original message.

On desktop, the empty composer takes one row while you read. Click or type to reveal its toolbar. A draft or attachment keeps the toolbar open. Press Escape in an empty editor to collapse it.

The Bots sidebar shows **Working** while the bot is answering in Home or any reply thread, running a background job, or handling an AI routine. You can switch conversations and still see which bots are busy.

Use the harness and model picker in the Home composer to choose which coding agent, such as Claude Code or Codex, answers your next message. It starts with the harness set in the bot’s settings. Your choice applies to the new thread only: Home and earlier threads keep their harness, and a thread’s own composer can change the model but not the harness. A reply to an update that already has a thread goes to that thread on its original harness. If the harness isn’t installed on the bot’s machine, Zana asks you to install it or pick another one before sending.

An update that needs a decision can show suggested replies. Choose **Draft a polite decline** or **Suggest meeting times** to start a reply in the update’s thread. For your own instructions, choose **Other…**. The main composer shows **Replying to** with the selected update. Type, attach files or use voice there. Sending opens the reply thread. Use **Cancel reply** to return to your previous Home draft. Choose **Other…** on the same update to resume an unfinished reply. Review the draft before approving any email. **Dismiss** hides the choices on this device without starting a thread or changing reminders. Choose **Undo** to bring them back.

To dig into a bot answer or a scheduled update, hover over it and choose **Reply in thread** beside the sender’s name. You can also tab to the toolbar. On touch screens, the toolbar is always visible. Use **Copy message** to copy the text, or open **More message actions** for options such as copying the message link, forking from the message, and actions provided by your installed plugins.

The side panel shows a short excerpt of the message you’re following up on. Use the standard thread composer to write your reply, attach files, or mention other context. The thread starts when you send your first reply. Select the reply count beneath the original message to reopen its thread. The count includes both your replies and the bot’s. In the side panel, choose **Jump to source message** to read the full answer in the main conversation.

Right-click a file tab in a bot reply, or focus it and press **Shift+F10**, to close that file, other files, files to either side, or all files. Chat stays open. Closing files only affects the current reply.

When you follow a file link in a reply or ask the bot to preview a file, it opens under that reply in the same side panel. The top row switches discussions. The number next to a discussion shows how many files it has open. Use the second row to switch between **Chat** and the files without losing your draft. Closing the selected file returns to **Chat**; closing the last file removes the second row. Bot Home omits the **Info** and **Changes** tabs.

Use **Save to memory** on a bot reply to review and edit it in **Memory** in Basic or the bot’s **Library** in Advanced before saving. In Bot Home, find the action under **More message actions**. Selecting it on a reply in the side panel opens that topic with the memory editor ready. Use Back to return to Home. Use **Add memory** to start a blank note. In Basic, open the **Files** tab to browse outputs from conversations and jobs. In Advanced, find Files in the Library.

## Run a bot on a remote machine

1. Open **Bots → New bot** or choose **… → Open bot profile → Settings → Project and access**. Expand **Add a bot host**. Select an installed provider to connect or reconnect, or choose **SSH machine** to add a machine. For Salesforce Workspaces, refresh the inventory if prompted, then choose **Reconnect** on your workspace. Foundry shows its operator setup command.
2. If the machine has no Project, choose **Add Project** and select a folder on the connected machine. Select **Done** to return to your draft. Search **Bot host** by machine, Project or hosting plugin and choose the intended pair. Confirm the Project and connection status, then save. Connecting a machine alone leaves the bot’s current location unchanged.
3. Open the bot in the sidebar as usual. For example, ask it to run the Project’s tests and report any failures. To repeat the check, add an **AI prompt** under **Routines**. You can leave the conversation while it works.

Machines from any hosting service appear once they are enrolled for execution and have a Project in this desktop. A hosting plugin can add its name to the list. If the name is missing, search by machine or Project. **Connected** confirms that Zana can reach the machine. [Autonomous scheduling](#keep-working-when-the-desktop-closes) requires a separate service on it.

Home, new discussions, background jobs and AI routines use the chosen checkout. Home and its background work have full access there. A discussion’s jobs and AI routines keep that discussion’s machine, provider and accepted permissions. Changing the bot’s Project or machine starts a new Home when the checkout changes. Previous chats stay in history. Wait for active work to finish before moving the bot.

**If the machine goes offline**, you can still read existing conversations. Reconnect before sending new work. Zana never switches a remote request to your computer. If an AI routine is due while its saved machine is offline, it shows **Waiting for machine to reconnect**. Zana runs one pending check when the machine returns, even if several intervals passed. Pause a waiting Home routine before moving the bot. If a launch failed after it might have started, check **Recent runs** before trying again.

By default your desktop starts scheduled work. Keep Zana open and the computer awake for those checks. A running remote agent can continue through a brief connection loss, but tools that need the desktop server can stall or fail.

## Keep working when the desktop closes

For the built-in Zana assistant, [set up failover](super-zana-failover.md) to share one queue across a laptop and up to two trusted backups. This requires an independent coordinator and separate grants on each device.

To let a personal bot start schedules and work on independent assignments with your laptop closed, [install a bot owner](bot-owner-installation.md) on the remote machine. The owner runs its own scheduler and execution service. A single installation can serve several bots. Leave the remote machine running and keep its service data and provider login on persistent storage.

1. Save the remote Project in the bot’s **Settings**. Finish any active work. Check the selected machine and the provider available there.
2. Under **Autonomous scheduling**, select **Enable autonomous scheduling** and review the machine and permissions before confirming. Wait for confirmation. Your saved schedules run on that machine until you turn the feature off. Set an explicit time zone for recurring schedules when the two machines use different clocks.
3. Use **Monitor → Independent task** to send an assignment that can continue after closing the desktop. Open **Monitor** again to read the result. Use Home and the side panel for normal interactive chats while connected. Closing the app does not turn an ordinary chat into an independent assignment.
4. After reconnecting, choose **Reconnect** to sync immediately, or let the background check pick up new results. The bot posts findings to the original Home or topic once. An archived or removed destination stays private. Open the remote history to check results that could not be delivered.

Automation uses the credentials, tools and permissions available to the remote service. Home routines have full access to the authorized checkout. An AI routine from a discussion keeps its accepted provider and permission mode. An independent assignment uses the owner’s provider defaults. Actions that require a person or a desktop-only integration may wait or fail. The service does not copy desktop credentials, files, memories or previous chats to the remote machine.

**If Run now loses its reply**, trying **Run now** again reuses the same request. If the outcome is still unclear, inspect the remote run and any external changes. Under **Review unconfirmed runs**, choose **Clear reviewed requests** only after reviewing those outcomes. Clearing requests starts no work. Your next manual run will be a new request.

**If an independent assignment loses its reply**, reopen Monitor. Zana keeps the original request when you restart the desktop. Retrying checks the same assignment. If the original work is already complete, review the result before clearing the request. Clearing it does not cancel anything running remotely.

**Change schedules safely.** If a change is pending, the previous schedule may still run. Reconnect to confirm the change. A failed handoff never instructs the desktop to take over automatically. To move a bot, change its provider or remove it, disable autonomous scheduling while the owner is reachable. Wait for the service to release its schedules. The bot retains its desktop history.

## Monitor and recover a bot

Open **Monitor** in the bot’s profile. Search the loaded list, filter by type, and load older threads or messages. The monitor shows retained Home conversations, topics, jobs, record threads and routine runs, including archived runs. Newer threads appear first. The remote section uses read-only transcripts. The monitor shows visible messages and final answers. It omits tool arguments and hidden instructions. Zana masks common credential formats in Monitor. Keep secrets out of conversation text. Legacy threads appear only when Zana can verify they belong to this bot. Reusing a deleted bot’s name does not restore its history. If the owner is unreachable, **Saved copy** shows when a previously viewed page last synced. A disconnected monitor cannot confirm that a task has stopped.

- **Machine offline** · Reconnect the machine in Zana. If needed, start the workspace in its provider and refresh the SSH login first.
- **Service stopped** · Use **Relaunch service** to start the installed service with its existing data. This does not power on a machine, reinstall it or reassign the bot. Automatic restart requires an available service manager and a persistent user session or suitable boot policy.
- **Interrupted run** · Inspect the transcript and resulting changes before retrying. When a scheduled launch is interrupted, Zana checks the saved thread before reporting its outcome. If it cannot confirm that the launch succeeded, it flags the run for review and does not repeat that occurrence. Future occurrences of a recurring schedule can still run.
- **Service identity changed** · Restore the original owner and authorized checkout. A new machine or replacement disk cannot claim the previous owner’s schedules by using the same name.

## Routine updates

A monitoring routine runs in the background. It doesn’t post when it starts or finishes, when there’s nothing new, or when a price check returns the same rates. You can still check its run history in **Routines**. Reminders and reports you explicitly schedule can repeat even when their content hasn’t changed.

A new finding appears as a post in Bot Home. If the routine recognizes a follow-up to the same finding, it adds a reply under that post. For example, a failed build and its recovery stay together. The reply count shows unread updates without opening the side panel. If the bot can’t safely match the original post, it posts the update separately. Routines scheduled inside a discussion keep their results there.

Temporary errors stay in run history. If you need to act, for example to sign in again, look for **Action required**. The bot won’t repeat the same alert on every failed check.

## Code Mode routines

To check a condition on a schedule, choose **Overview → Add routine → Action → Code Mode**. Pick a one-time date or a recurring schedule at least 15 minutes apart. Paste a JavaScript function body in **JavaScript**. Zana checks it against sample data before saving. Scheduled runs use snapshots of the other routines in that conversation. No model runs unless you explicitly configure a wake.

For example, post an update only when the number of failed routines increases.

```js
const rows = await tools.routines({})
const failures = rows.filter(row => row.status === "failed").length
const previous = load("failures") ?? 0
store("failures", failures)
if (failures > previous) return { post: failures + " routines need attention." }
```

- `tools.routines({})` returns the name, enabled state, latest status, last run time and last prices for each other routine here. `tools.clock({})` returns `now` and `dueAt` in epoch milliseconds. These are the only tools available. The program has no filesystem, network or credential access.
- Return nothing to stay quiet. Return `{ post: "…" }` to post up to 2,000 characters directly. Return `{ complete: true }` to stop repeating, optionally alongside a post or wake.
- Fill in **Instructions when woken** and return `{ wake: true }` to start a hidden AI routine with those saved instructions and the conversation's usual routine permissions. Home runs with full access. A topic keeps its saved authorization. A wake and a direct post cannot be combined.
- Each routine stores up to 4 KiB of JSON through `store(key, value)` and `load(key)`. Changing the code or wake instructions resets its state. Keep sensitive values out of code and state.
- Code Mode routines use desktop scheduling. Keep Zana running. They cannot be transferred to the remote Bot service or text-only continuity worker.

The CLI accepts `--kind program --code` and an optional `--prompt` for wakes. For example, this check stops after posting its first update.

```sh
zcc bots routine add scout --name "Watch failures" --cron "*/15 * * * *" --kind program --code 'if ((await tools.routines({})).some(r => r.status === "failed")) return { post: "A routine failed.", complete: true }'
```

## Gmail requests and follow-ups

If you have a **Gmail requests and follow-ups** routine in Zana Home, an important new request or a due follow-up creates one priority Inbox item per check. [Desktop notification settings](desktop-notifications.md) control banners. The Inbox notice omits email details. Open Zana Home for the summary and Gmail link.

A reworded summary of the same message stays quiet. If the routine supplies only a thread link, it needs a new message ID to alert again in that thread. Connection failures, permission problems and incomplete checks produce no new chat messages or Inbox alerts. Check **Overview → Routines → Recent runs** for errors. After a sign-in alert the routine waits a day before trying again automatically. Choose **Run now** after reconnecting to check immediately.

If a check loses access, **Reconnect Gmail** appears next to Zana’s name in Home and in **Overview → Routines**. It opens your connector’s Google Workspace controls. Sign in and allow agent access there. After a successful sign-in with agent access enabled, Zana checks Gmail again on the next minute tick. The warning clears after a successful check. For older connectors, choose **Run now** in **Overview → Routines**. If there’s no compatible plugin, only Routines shows setup guidance.

## Requests from connected plugins

A connected plugin can route a request to a bot in a local Project. Look for the first request in Bot Home and open its replies to see the result. Follow-ups from the same source discussion go to that topic, not to new conversations in the Projects sidebar.

Incoming requests default to **Accept edits**, which allows local file changes. If you approve **Full Access** in a connected plugin, new requests can also run commands without prompting. They use separate topics so existing conversations don’t gain permissions. Bot Home and other plugins keep their own settings.

If you archive the topic, change its permissions, or move or replace the bot, delivery may stop. Check the sending plugin’s status before resubmitting a request. Stop monitoring in that plugin to prevent new requests; this does not cancel work already submitted.
