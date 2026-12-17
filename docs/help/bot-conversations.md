# Bot conversations and threads

Open a bot from the sidebar. Each message you send from Bot Home starts a new thread in both Basic and Advanced. Your message stays in Home, and the bot answers in the side panel. Send follow-ups in that panel to keep them in the same thread. Home and replies use the bot’s configured location, so neither composer asks you to choose a machine or project. To return later, select the reply count beneath your original message.

To dig into a bot answer or a scheduled update, hover over it and choose **Reply in thread** beside the sender’s name. You can also tab to the toolbar. On touch screens, the toolbar is always visible. Use **Copy message** to copy the text, or open **More message actions** for options such as copying the message link, forking from the message, and actions provided by your installed plugins.

The side panel shows a short excerpt of the message you’re following up on. Use the standard thread composer to write your reply, attach files, or mention other context. The thread starts when you send your first reply. Select the reply count beneath the original message to reopen its thread. The count includes both your replies and the bot’s. In the side panel, choose **Jump to source message** to read the full answer in the main conversation.

When you follow a file link in a reply or ask the bot to preview a file, it opens under that reply in the same side panel. The top row switches discussions. The number next to a discussion shows how many files it has open. Use the second row to switch between **Chat** and the files without losing your draft. Closing the selected file returns to **Chat**; closing the last file removes the second row. Bot Home omits the **Info** and **Changes** tabs.

Use **Save to memory** on a bot reply to review and edit it in the bot’s **Library** before saving. In Bot Home, find the action under **More message actions**. In the Library, **Add memory** starts a blank note and **Files** lets you browse outputs from conversations and jobs.

## Routine updates

A monitoring routine runs in the background. It doesn’t post when it starts or finishes, when there’s nothing new, or when a price check returns the same rates. You can still check its run history in **Routines**. Reminders and reports you explicitly schedule can repeat even when their content hasn’t changed.

A new finding appears as a post in Bot Home. If the routine recognizes a follow-up to the same finding, it adds a reply under that post. For example, a failed build and its recovery stay together. The reply count shows unread updates without opening the side panel. If the bot can’t safely match the original post, it posts the update separately. Routines scheduled inside a discussion keep their results there.

Temporary errors stay in run history. If you need to act, for example to sign in again, look for **Action required**. The bot won’t repeat the same alert on every failed check.

## Gmail requests and follow-ups

The built-in Zana assistant includes an enabled **Gmail requests and follow-ups** routine. Connect and enable **Google Workspace** in **Salesforce Internal Connectors**. The desktop Google Calendar connection alone doesn’t provide Gmail access. Without the connector plugin, scheduled checks skip the AI run. After reconnecting, use **Run now** to check immediately.

While Zana is running, the routine checks for new inbox mail every 15 minutes. Each check uses your configured AI provider to review messages and related threads. The first check covers up to 15 minutes of new mail. Zana summarizes important requests in Home and offers to draft a reply. Choose **Reply in thread** to review the draft, dismiss the reminder or ask for a different time. Approve the specific reply and recipients separately before sending.

Zana checks for a reply before reminding you once, normally two hours before a stated deadline or at 10 AM the next weekday when there’s no precise deadline. The routine uses the host’s time zone unless you set another one. It skips automatic reminders when the deadline is less than 30 minutes away.

To stop monitoring, click **Zana** at the top of the conversation, open **Overview → Routines** and switch off **Gmail requests and follow-ups**. This clears its tracked message IDs and pending follow-ups. Existing chat history and reminders you scheduled separately remain. Turning it back on starts a fresh window. To remove the routine permanently, choose **More actions → Delete**. Upgrades preserve existing Gmail routines and leave deleted routines removed.

## Requests from connected plugins

A connected plugin can route a request to a bot in a local Project. Look for the first request in Bot Home and open its replies to see the result. Follow-ups from the same source discussion go to that topic, not to new conversations in the Projects sidebar.

Incoming requests default to **Accept edits**, which allows local file changes. If you approve **Full Access** in a connected plugin, new requests can also run commands without prompting. They use separate topics so existing conversations don’t gain permissions. Bot Home and other plugins keep their own settings.

If you archive the topic, change its permissions, or move or replace the bot, delivery may stop. Check the sending plugin’s status before resubmitting a request. Stop monitoring in that plugin to prevent new requests; this does not cancel work already submitted.
