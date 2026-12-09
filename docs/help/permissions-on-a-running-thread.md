# Permissions on a running thread

You can change a thread's permissions while it is running. Use the permission picker in the composer and choose **Accept Edits**, **Approve for me** or **Full Access**. Zana applies the change to the live thread and tells you what happened. The chip shows **Applying…** until the provider confirms.

## What each change does to in-flight work

- **Widening to Full Access.** Zana asks you to confirm in a system dialog, outside the app window: "Switch to Full Access? The agent will run commands and edit files without asking." If an approval is waiting, it adds "The approval waiting now will be cancelled." The confirmation button is "Switch to Full Access"; Cancel is the default, and cancelling leaves the thread exactly as it was, with no error. Any approval that is waiting is cancelled. The agent can retry under the new mode. The transcript says, for example, "Permissions changed to Full Access. 1 pending approval was cancelled."
- **Narrowing** (for example Full Access to Accept Edits). Zana stops the current step first and fails closed: if the stop fails, the narrower mode is still the one in force. A question or plan approval waiting on the stopped step is dismissed with it. The chip shows the new mode, and the detail says "Current step stopped. Send a message to continue."
- **Restart required.** Some providers cannot widen a running turn. Claude Code going from Accept Edits to Full Access shows **Needs restart**. Zana asks you to confirm first: "This stops the current step and discards its unfinished output, then continues with Full Access. Your messages and files stay." The button is "Restart and apply". While you decide, the earlier "needs restart" message waits, so there is one question on screen.

## Picker states

| State | What you see | What it means |
|---|---|---|
| Applying | **Applying…**, picker disabled | Waiting for the provider to confirm. You cannot change the mode again until this settles. If a mode is already applied, it still follows that mode until confirmation. |
| Applied | The new mode, for example **Full Access** | The provider confirmed. If the change cancelled approvals, one line says so and the transcript records it. |
| Applied, interrupted | Mode with "Current step stopped. Send a message to continue." | A narrowing change stopped the current step. |
| Restart required | **Needs restart** | Needs a confirmed restart of the step. See above. |
| Applies on your next message | **Applies on your next message** | The provider or host cannot change a live thread. Nothing is sent now. The mode you picked is used from your next message. |
| Approval pending, no live support | **Resolve the approval first** | Same as above, but an approval is waiting. Approve or deny it, then choose again. |
| Applied next turn | Mode with "(next turn)" suffix, e.g., **Accept Edits (next turn)** | An agent narrowed its own thread. The new mode takes effect at the next turn and the current turn keeps running. No banner is shown; screen readers announce "Takes effect at the next turn." |
| Offline | **Offline** | "Host is offline or updating. Choose again when it's back." Zana does not retry on its own. |
| Failed | **Unconfirmed** (or the old mode name) | The change did not apply and the old mode stays. For a failed restart the reason is "Couldn't resume with new permissions". |
| Limited by host | **Limited by host** | "This host allows up to [mode name]." |
| Unconfirmed | **Unconfirmed** | A neutral chip shown until the provider's first acknowledgement, for example after a host restart. On a phone the chip is hidden so the composer keeps room for Send; screen readers still announce it. |
| Cannot change now | **Can't change now** with an error | "This agent can't change permissions while it is running." Some providers do not support live changes and have no fallback behavior. |

## Good to know

- **Default permissions apply to new threads only.** Changing **Settings → Composer → Default permissions** does not touch threads that already exist. Change a running thread from its own picker.
- **Terminal CLI Agents** choose their permissions when they start and cannot change them while running. To use a different mode, start a new CLI Agent and pick the mode in its launcher. This page's picker, states and restart card apply to Modern threads only.
- **Pi runs Full Access only.** Its picker offers no other mode, so there is nothing to change on a running Pi thread.
- **Agents can only narrow their own thread.** An agent can ask for a more restrictive mode on its own thread, never a wider one. The change takes effect at the next turn, and its current turn is not interrupted.
- **Queued messages use the current mode.** A message waiting in the queue runs under the thread's mode at the moment it is delivered, not the mode it was queued under. Narrowing cannot slip through the queue, and widening applies to waiting messages. If a change is still applying, the queue waits for it to settle. A message is never dropped.
- **One change at a time.** The picker is disabled while a change applies. A second change from the CLI, an agent or another window or device is refused with `settings_applying`. Try again after the first settles.

## For plugin authors: the `threadSettings` capability

A provider bridge opts in to live permission changes with the optional `threadSettings` capability. It defaults to `false`. A bridge that does not advertise it is never sent the request, and its threads use the "Applies on your next message" behavior above. The SDK ACP kit (`@zana-ai/zcc-plugin-sdk/provider-bridge/acp`) reports `threadSettings: false` (unsupported).

Import the request schema from the provider-bridge entry point:

```ts
import { threadSettingsParamsSchema } from '@zana-ai/zcc-plugin-sdk/provider-bridge';
```

`threadSettingsResultSchema` is exported alongside it. The `thread/settings` request is available from the first `@zana-ai/zcc-plugin-sdk` release that exports these schemas. The in-tree package is at 0.1.0, and older SDKs do not export them, so require that release or newer. A host that predates the command answers `unknown_command`, and Zana falls back to the next-message behavior.

See also: [Extensions SDK reference](../extensions-sdk-reference.md) (provider bridges and spawn permission modes).
