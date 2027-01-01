Give your bot a name and a role. Choose a starter role or write your own. Other bots, threads and the CLI can message its **Home**.

Bots are always available. In the sidebar’s **Bots** section, choose **New bot** to create your first bot. Pinned bots appear first. Use a bot’s row menu to pin or unpin it. In a custom view, these pins belong to that view. **Organize bots** lets you show only pinned bots or open the full directory.

## What you get

- **Conversations.** Select a bot in the sidebar and send a message to start a discussion. Click a reply count to continue that discussion in the side panel. A new topic uses the personality saved when you create it and the provider’s permissions on the chosen machine.
- **Routines.** Schedule a one-time reminder with a date and time, or choose a recurring schedule and time zone. Routines created in a topic report back there. Fixed reminders and price checks use zero model calls and can recur every ten minutes. AI routines can recur every fifteen minutes and report new results. Expand **Recent runs** to check delivery. A missed one-time reminder runs when Zana is next running.
- **Webhooks.** Choose **Webhook** when adding a routine from a bot’s Overview. Send an event from a script or GitHub and the bot posts a text report from the fields you select. Use `zcc bots webhook` to configure and inspect them from the CLI.
- **Background jobs.** A bot can delegate independent work to a hidden thread. It returns its result to the conversation that requested it. A request ID lets the bot recover an existing job after a lost acknowledgement. Home and topics can check their own jobs with `bot_job_status`. An already-open conversation can use `zcc bots job status <child-thread-id> --file <relative-path> --json` to read the same result.
- **Memory and files.** Open **Library** to review and correct memories, remember a completed reply, or open a file from its producing conversation. File browsing and reviewed memory use the matching desktop and Memory plugin versions.
- **Connected accounts.** Ask for a calendar check, a Gmail search or a Slack lookup. The bot discovers tools through the integrations enabled on your machine. Each integration determines the accounts and actions it can access.
- **Agent tools.** Use `bot_list`, `bot_send`, `bot_create` and `bot_routines`. Bots also have role-specific tools for jobs and replies.

## Gmail in Zana Home

If you use **Gmail requests and follow-ups**, choose **Reconnect Gmail** in Home or Routines after a disconnect to open your connector’s sign-in controls. Without a compatible connector, setup guidance appears only in Routines.

## Code Mode checks

In **Overview → Add routine**, choose **Code Mode** to run a small JavaScript check without a model turn. Inspect other routines here with `await tools.routines({})`, remember up to 4 KiB of JSON with `load` and `store`, and return `{ post: "A routine failed." }` for a direct update. Return `{ complete: true }` to stop repeating. Only `{ wake: true }` starts an AI run, using the saved **Instructions when woken**. Code Mode uses desktop scheduling and a minimum recurring interval of 15 minutes.

```sh
zcc bots routine add scout --name "Watch failures" --cron "*/15 * * * *" --kind program --code 'if ((await tools.routines({})).some(r => r.status === "failed")) return { post: "A routine failed.", complete: true }'
```

## A ten-minute Bitcoin update

Ask your bot “Every ten minutes, post Bitcoin in USD and CHF.” The bot can set up one **Price check**. Each run fetches Coinbase exchange rates and posts one line. Percentages compare with the last successfully delivered price for each currency. The first update establishes the baseline.

In the profile, choose **Add routine → Action → Price check** and **When → Every 10 minutes**. To convert an existing AI prompt, open its **More actions → Edit routine** and change its action and schedule. The CLI equivalent for a new routine is:

```sh
zcc bots routine add scout --name "Bitcoin price" --kind price --asset BTC --currencies USD,CHF --cron "*/10 * * * *"
```

## Vault

Open **Settings → Plugins → Bots → Vault** to manage the whole Vault, or open **Vault** in a bot’s profile to see items shared with that bot. When editing an item, you can switch between individual bots and **All current and future bots**. Switching back restores your individual selections until you save or cancel. Zana uses this device’s protected key storage. If you created a Vault with a passphrase, enter it once in the desktop app to migrate your existing items.

Save a login, card or contact and choose the bots that may use it. Select **All current and future bots** to share an item with every bot. Editing a saved login or card lets you replace its secret fields. A bot’s main thread can use `bot_vault_list` to read its shared contacts and identify masked logins and cards. Passwords, card numbers, expiry dates and security codes are write-only.

## How it works

In **New bot** or **Settings → Project and access**, expand **Add a bot host** to connect through a plugin or SSH. Choose **Add Project** for a new checkout. Return to the form with **Done**, then select **Bot host**. Search by machine, hosting plugin or Project. Each option selects both a machine and a registered Project. Choosing **Project** directly uses the new Project’s default machine. Check the machine name and status. Changing the checkout of an idle bot starts a new Home and keeps the earlier chat in history.

A bot can be reached from any Project. Home and jobs started in Home run with **full** access. New chats and reply threads use the bot’s configured Project and machine. A topic’s jobs and AI routines keep its original checkout, provider and permissions.

With desktop scheduling, keep Zana’s server running to start scheduled work. When a saved machine is offline, existing chats remain readable. Reconnect to send a message. A scheduled AI check waiting for that machine runs once when it reconnects, even after several missed intervals. Zana never sends the work to another machine automatically. Fixed reminders and price checks run on the server that owns the schedule.

For the built-in Zana assistant, [set up failover](../../docs/help/super-zana-failover.md) to share one queue across a laptop and up to two trusted backups. This requires an independent coordinator and separate grants on each device.

For unattended work, [install a bot owner](../../docs/help/bot-owner-installation.md) on the remote machine, then enable **Autonomous scheduling** in your bot’s **Settings**. It runs your schedules and independent assignments while the desktop is closed. **Monitor** shows retained threads and archived runs, lets you send an independent task, and offers **Reconnect** or **Relaunch service** when needed. Check the last sync time on saved pages. Review interrupted actions before retrying them.

Start one turn in a new topic before scheduling AI work there. The saved routine keeps that turn’s execution permissions when the topic changes mode later. Fixed reminders can be created immediately. For recurring schedules with an explicit time zone, a time skipped by daylight saving is skipped for that day, and a repeated local time fires at its first occurrence.

Home and each topic can check their own background assignments with `bot_job_status`. An empty completion notice triggers one check of the child’s actual state. The bot waits for a running child’s next notification. Where the host supports file listing, the check can verify exact deliverable paths in the child’s thread storage.

In a conversation that was open before the tool became available, its shell exposes the same check through `zcc bots job status <child-thread-id> --file reports/brief.pdf --json`. The originating conversation supplies the caller identity automatically.

Click a bot in the sidebar to open its Home conversation. Send a message or a follow-up in the main composer and read the answer there. Independent updates appear in the same conversation. Hover over a bot answer or update, or tab to its speech-bubble button, and choose **Continue in thread** to open a draft in the side panel. On touch screens, the button is always available. Sending the first reply starts the thread. Choose **View thread** under the original message to return to it. Sending a message or running a routine can also create the thread. Opening or messaging a bot restores its archived thread, or creates a new one if its thread was deleted. A bot can run at most 3 background jobs at once, and keeps the last 50 job records.

## Zana Helper

Zana Helper comes with Bots. Open **Bots → Zana Helper → Chat** to open its main conversation for answers about Zana or feedback on a prompt. Use the chat composer to paste a screenshot or choose **Attach files**. Open **Library → Browse Zana guides** to search guides offline.

Guide updates load in the background from `raw.githubusercontent.com` when you browse or search the guides. Downloaded guides may describe features added after your installed version. The request fetches a public catalog and sends no conversation text or project data. To stop these checks, turn off **Download Zana guide updates** in **Settings → Plugins → Bots → Configuration**. Bundled and previously downloaded guides remain available offline. Use **Read** to open a guide's source in your browser.

Zana Helper is provisioned once the Default Project is available and starts with that project’s provider settings. Chat sends the messages you submit, including pasted prompts and attachments, to the provider and model selected for the conversation. Manage **Provider and model**, **Project and access**, and **Danger zone** in the bot’s **Settings**. Like other bots, it runs with full access in its selected project. Its chat offers two Bots tools for guide search and listing bots. Deleting it from **Danger zone** stops its routines and lets you choose whether to archive or keep its threads.

## Choose a bot provider

For a bot you created, open **Bots**, select the bot, and go to **Settings → Provider and model**. An explicit provider takes effect when a new conversation starts. **Project default** follows the CLI agent default for the bot’s project. Without a project override, find it under **Settings → Configuration → AI Harness → Defaults → Default for CLI agents**.
