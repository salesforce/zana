Give an agent a name, a personality and a schedule. A bot is one persistent thread that anyone can talk to: you, other threads, or the CLI.

Bots are always available. In the sidebar’s **Bots** section, choose **New bot** to create your first bot.

## What you get

- A **Bots** panel. Create a bot, chat with it in its main thread, edit its routines, see its background jobs, and change its personality. Click the bot’s name at the top of its thread to open its profile, routines, library and settings beside the chat.
- **Routines.** Price checks and fixed messages post a result directly in the main chat. They can run every ten minutes and use zero model calls. Choose an AI prompt for tasks that need reasoning. These run at most every fifteen minutes and queue while the bot is busy. All schedules use five-field cron in host local time and run while the host is running. Expand **Recent runs** on a routine to check delivery or see a failure.
- **Background jobs.** For heavy work, the bot starts a hidden thread with `bot_job_start`. When the job finishes, its final answer is posted back to the bot, so the bot's thread stays readable.
- **Memory.** Each bot saves and searches `zcc memory` with its own tag (`bot:<id>`).
- **Agent tools** in every thread: `bot_list`, `bot_send`, `bot_create` and `bot_routines`. Bots also get `bot_reply` and `bot_job_start`.
- **CLI:** `zcc bots list | show | create | update | delete | send | routine`.

## A ten-minute Bitcoin update

Ask your bot “Every ten minutes, post Bitcoin in USD and CHF.” The bot can set up one **Price check**. Each run fetches Coinbase exchange rates and posts one line. Percentages compare with the last successfully delivered price for each currency. The first update establishes the baseline.

In the profile, choose **Add routine → Action → Price check** and **When → Every 10 minutes**. To convert an existing AI prompt, open its **More actions → Edit routine** and change its action and schedule. The CLI equivalent for a new routine is:

```sh
zcc bots routine add scout --name "Bitcoin price" --kind price --asset BTC --currencies USD,CHF --cron "*/10 * * * *"
```

## Vault

Open **Settings → Plugins → Bots → Vault** to manage the whole Vault, or open **Vault** in a bot’s profile to see items shared with that bot. Zana uses this device’s protected key storage. If you created a Vault with a passphrase, enter it once in the desktop app to migrate your existing items.

Save a login, card or contact and choose the bots that may use it. Select **All current and future bots** to share an item with every bot. Editing a saved login or card lets you replace its secret fields. A bot’s main thread can use `bot_vault_list` to read its shared contacts and identify masked logins and cards. Passwords, card numbers, expiry dates and security codes are write-only.

## How it works

In a bot's **Settings → Project and access**, choose **Machine** when the Project has a checkout on more than one enrolled machine. The selected machine runs its chat, background jobs, and AI routines. If it goes offline, try again when it reconnects. Changing the machine of an idle bot opens a new chat and keeps the earlier chat in history.

Bots are global. The project you set only decides where the bot's threads run. If you don't set one, the Default Project is used. Each bot runs with **full** permissions, including its background jobs.

Click a bot in the Basic sidebar to open its main thread. The first click creates an empty chat. Sending a message or running a routine can also create the thread. Opening or messaging a bot restores its archived thread, or creates a new one if its thread was deleted. A bot can run at most 3 background jobs at once, and keeps the last 50 job records.

## Zana Helper

Zana Helper comes with Bots. Open **Bots → Zana Helper → Chat** to open its main conversation for answers about Zana or feedback on a prompt. Use the chat composer to paste a screenshot or choose **Attach files**. Open **Library → Browse Zana guides** to search guides offline.

Guide updates load in the background from `raw.githubusercontent.com` when you browse or search the guides. Downloaded guides may describe features added after your installed version. The request fetches a public catalog and sends no conversation text or project data. To stop these checks, turn off **Download Zana guide updates** in **Settings → Plugins → Bots → Configuration**. Bundled and previously downloaded guides remain available offline. Use **Read** to open a guide's source in your browser.

Zana Helper is provisioned once the Default Project is available and starts with that project’s provider settings. Chat sends the messages you submit, including pasted prompts and attachments, to the provider and model selected for the conversation. Manage **Provider and model**, **Project and access**, and **Danger zone** in the bot’s **Settings**. Like other bots, it runs with full access in its selected project. Its chat offers two Bots tools for guide search and listing bots. Deleting it from **Danger zone** stops its routines and lets you choose whether to archive or keep its threads.

## Choose a bot provider

For a bot you created, open **Bots**, select the bot, and go to **Settings → Provider and model**. An explicit provider takes effect when a new conversation starts. **Project default** follows the CLI agent default for the bot’s project. Without a project override, find it under **Settings → Configuration → AI Harness → Defaults → Default for CLI agents**.
