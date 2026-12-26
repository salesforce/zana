# Plugins that write to an agent's prompt

Some plugins can add text to the message box of one of your CLI agents, for example to turn dictation into a prompt. A plugin must declare this access, and you see it on the plugin's page before you install or enable it:

- **Add text to agent prompts** puts text in the message box. Nothing is sent until you press Enter.
- **Send messages to agents** lets the plugin send a message, but only after you approve that exact text each time.

## Insert and send

**Insert** adds the text where your cursor is in the box, which is the end of an empty box. If your cursor is in the middle of text you typed, the inserted line can land in the middle of it. It never replaces or clears your own text, and it never presses Enter. If you had started typing, the plugin is told so and can choose to wait.

**Send** types one line and presses Enter for you. First Zana opens an approval sheet showing the plugin name, the agent, the Project and the full text, with hidden or unusual characters shown as visible escapes. The plugin cannot change what the sheet says. Choose **Approve** to send it. **Deny** or closing the sheet sends nothing. If you do not answer within 2 minutes, nothing is sent. Approval covers one message only; Zana never remembers it.

## Why a send is refused

Zana refuses to send while you have typed or inserted text in the box that you have not sent yet, because the plugin's line would be added to yours. Press Enter or clear the box (Ctrl-C), then try again. A send or insert is also refused while the agent is working or waiting on a permission question, while you are typing, and while the session is reconnecting. The plugin shows an error and can retry.

## Supported agents

Insert and send work with Claude Code agents. Other agents, including Codex and OpenCode, refuse both, because Zana cannot reliably tell all of their menus from an idle prompt. While inserted text waits in the box, Zana's own automated messages to that agent are held back, so nothing sends your text without your approval. Text that starts with `!`, `/`, `#`, `@` or a tab, or is just `?`, is also refused as a precaution (inserts skip this check when you already have text in the box), and text containing control or hidden characters is refused.

Long inserted text can appear in the box as a collapsed note such as "[Pasted text +N lines]". That is how the agent displays a paste and it varies by agent.

## Where it is not available

Sending needs the Zana desktop app, because the approval sheet is a desktop window. On the web, on mobile and on headless servers, plugins cannot send and should hide the option. Plugins on a connected remote machine work through the desktop app.

## Limits

A plugin can insert up to 16,000 characters per call and send up to 2,000. Zana also limits how often one plugin can write, so a runaway plugin cannot flood a session.

## Record of writes

Zana keeps a log of every write attempt (inserts, sends, approvals, denials and refusals). It records which plugin, agent and Project, the length and a fingerprint of the text, and the result. It never stores the text. There is no screen for it yet; the file is `cli-agent-prompts/audit.jsonl` in your Zana data folder (`~/.zcc` by default), and it rotates automatically. It is for troubleshooting, not tamper-proof.

## Turn it off

Installing a plugin does not grant this access unless its manifest asks for it, and you can disable the plugin at any time. To block all plugins from writing to agent prompts, an administrator can set `pluginCliAgentWrites` to `"off"` in the Zana config file or start Zana with `ZCC_PLUGIN_CLI_AGENT_WRITES=off`.
