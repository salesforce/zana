# Bot conversations and threads

Open a bot from the sidebar. Each message you send from Bot Home starts a new thread in both Basic and Advanced. Your message stays in Home, and the bot answers in the side panel. Send follow-ups in that panel to keep them in the same thread. Home and replies use the bot’s configured location, so neither composer asks you to choose a machine or project. To return later, select the reply count beneath your original message.

The Bots sidebar shows **Working** while the bot is answering in Home or any reply thread, running a background job, or handling an AI routine. You can switch conversations and still see which bots are busy.

Use the harness and model picker in the Home composer to choose which coding agent, such as Claude Code or Codex, answers your next message. It starts with the harness set in the bot’s settings. Your choice applies to the new thread only: Home and earlier threads keep their harness, and a thread’s own composer can change the model but not the harness. A reply to an update that already has a thread goes to that thread on its original harness. If the harness isn’t installed on the bot’s machine, Zana asks you to install it or pick another one before sending.

An update that needs a decision can show suggested replies. Choose **Draft a polite decline** or **Suggest meeting times** to start a reply in the update’s thread. For your own instructions, choose **Other…**. The main composer shows **Replying to** with the selected update. Type, attach files or use voice there. Sending opens the reply thread. Use **Cancel reply** to return to your previous Home draft. Choose **Other…** on the same update to resume an unfinished reply. Review the draft before approving any email. **Dismiss** hides the choices on this device without starting a thread or changing reminders. Choose **Undo** to bring them back.

To dig into a bot answer or a scheduled update, hover over it and choose **Reply in thread** beside the sender’s name. You can also tab to the toolbar. On touch screens, the toolbar is always visible. Use **Copy message** to copy the text, or open **More message actions** for options such as copying the message link, forking from the message, and actions provided by your installed plugins.

The side panel shows a short excerpt of the message you’re following up on. Use the standard thread composer to write your reply, attach files, or mention other context. The thread starts when you send your first reply. Select the reply count beneath the original message to reopen its thread. The count includes both your replies and the bot’s. In the side panel, choose **Jump to source message** to read the full answer in the main conversation.

When you follow a file link in a reply or ask the bot to preview a file, it opens under that reply in the same side panel. The top row switches discussions. The number next to a discussion shows how many files it has open. Use the second row to switch between **Chat** and the files without losing your draft. Closing the selected file returns to **Chat**; closing the last file removes the second row. Bot Home omits the **Info** and **Changes** tabs.

Use **Save to memory** on a bot reply to review and edit it in the bot’s **Library** before saving. In Bot Home, find the action under **More message actions**. In the Library, **Add memory** starts a blank note and **Files** lets you browse outputs from conversations and jobs.

## Routine updates

A monitoring routine runs in the background. It doesn’t post when it starts or finishes, when there’s nothing new, or when a price check returns the same rates. You can still check its run history in **Routines**. Reminders and reports you explicitly schedule can repeat even when their content hasn’t changed.

A new finding appears as a post in Bot Home. If the routine recognizes a follow-up to the same finding, it adds a reply under that post. For example, a failed build and its recovery stay together. The reply count shows unread updates without opening the side panel. If the bot can’t safely match the original post, it posts the update separately. Routines scheduled inside a discussion keep their results there.

Temporary errors stay in run history. If you need to act, for example to sign in again, look for **Action required**. The bot won’t repeat the same alert on every failed check.

## Gmail requests and follow-ups

If you have a **Gmail requests and follow-ups** routine in Zana Home, an important new request or a due follow-up creates one priority Inbox item per check. [Desktop notification settings](desktop-notifications.md) control banners. The Inbox notice omits email details. Open Zana Home for the summary and Gmail link.

A reworded summary of the same message stays quiet. If the routine supplies only a thread link, it needs a new message ID to alert again in that thread. Connection failures, permission problems and incomplete checks produce no new chat messages or Inbox alerts. Check **Overview → Routines → Recent runs** for errors. After a sign-in alert the routine waits a day before trying again automatically. Choose **Run now** after reconnecting to check immediately.

If a check loses access, **Reconnect Gmail** appears next to Zana’s name in Home and in **Overview → Routines**. It opens your connector’s Google Workspace controls. Sign in and allow agent access there. Opening the controls alone grants no access. If there’s no compatible plugin, only Routines shows setup guidance.

## Requests from connected plugins

A connected plugin can route a request to a bot in a local Project. Look for the first request in Bot Home and open its replies to see the result. Follow-ups from the same source discussion go to that topic, not to new conversations in the Projects sidebar.

Incoming requests default to **Accept edits**, which allows local file changes. If you approve **Full Access** in a connected plugin, new requests can also run commands without prompting. They use separate topics so existing conversations don’t gain permissions. Bot Home and other plugins keep their own settings.

If you archive the topic, change its permissions, or move or replace the bot, delivery may stop. Check the sending plugin’s status before resubmitting a request. Stop monitoring in that plugin to prevent new requests; this does not cancel work already submitted.
