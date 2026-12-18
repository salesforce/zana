# Share remote work and choose permissions per run

Start with a private Project. Create a room for a task, share it with named members and decide which actions each person needs. One person can combine several permissions. Project access, room membership and machine access are separate checks.

| What someone needs to do | How to grant it |
| --- | --- |
| Read shared progress, comment and inspect a published patch | Give `review` or `run` access and share the room |
| Direct the agent’s current turn | Include `steer` in `set-controls` |
| Respond to agent questions | Include `answer` |
| Allow once or deny a supported request | Include `approve` |
| Start their own agent on the shared machine | Use `invite-peer` separately |
| Manage room membership | The room owner controls sharing |
| Start or stop the main run and delegate live controls | The current driver controls the run. [Hand it off](remote-work-controller.md#pass-a-dedicated-team-machine-to-a-teammate) when work finishes |

**A Project work grant of `run` can incur charges.** Its holder can start independent rooms. Delegating live controls requires this grant. Dedicated machine runs also require the operator to allowlist the member’s machine grant. A member with steering rights can affect the agent’s work even without approval rights.

## Share from Zana Desktop

**Share** opens a separate conversation beside your private thread. Your teammate sees the shared title, the optional message and the activity in that shared thread. Your original conversation stays private. Sharing does not copy files, expose a terminal, grant machine access or start a paid run. The CLI and web console call a shared thread a *room*.

### Connect each person

1. [Configure a team destination](remote-work-controller.md#bind-one-team-destination). Each person needs their own registered Project, [named Connect work grant](remote-team-invites.md), private client file and working tunnel. Use matching versions of the controller and [Remote work plugin](remote-work-controller.md#pair-a-cli-client).
2. In **Plugins → Remote work → Settings**, paste your own private client file into **Team client JSON**. Keep it out of chats, screenshots and source control. Team sharing works independently of the personal **Device key** and the delegated **CLI key**. Leave the latter empty unless you intend to grant local callers access.

### Bring a teammate into a conversation

1. Open a private thread in the connected Project. In Advanced mode choose **Share** in the thread header. Starting a shared thread requires run access.
2. Enter a public title, or deliberately choose **Use private thread title**. Pick a Project member by name and account. Add up to 200 characters explaining what you need. Include enough context for someone who has never seen the private chat.
3. Choose **Review sharing**. Check the destination, account, title and message in the desktop approval window. Choose **Share thread** to create the conversation and give that member access together. If a grant changes during review, refresh and review again.
4. Your teammate opens **Shared threads** in their Project, from the Project menu or through **Remote work → Open shared threads**. They can reply with **Comment**. You can read their reply alongside your private conversation.
5. Choose **Share** again in the original thread to return to its linked conversation. The plugin keeps the most recent 100 links locally. On another device or after replacing a grant, look in **Shared threads** for conversations you still have permission to read.

### Manage work and access

- In a thread side panel, choose **+ → More tools… → Shared threads** to browse other conversations. Use **← Threads** in a narrow panel. Search by title or select **Queue**. **Older activity** and **Latest** move through the history.
- Choose **+** by search to create a separate thread. Select **Use a shared machine** only if you need a persistent checkout and your grant allows it. Use **Share** or **Members** to add people to an existing thread. **New members can read earlier shared activity**, including prompts and results. Removing someone stops their parallel work.
- The driver can use **Access** to grant individual controls for this run or allow a parallel thread separately. **Run details** lets the driver stop the run or remove the next queued instruction.
- **Comment** sends a message to people. **Ask agent** starts or queues work that may incur charges. Desktop messages are limited to 200 characters. Use the CLI for longer instructions, answering questions, deciding agent approvals, starting a parallel thread or handing off the machine.

A visible conversation checks for updates about every four seconds. If activity changes during editing, read it before keeping your draft. **Hide** clears this panel and its drafts. It leaves other panels and your saved connection intact. To disconnect, remove the team client from settings and close the tunnel. An administrator can revoke the grant.

### Recover after a connection drops

A temporary tunnel or Connect outage hides shared activity. Keep the panel open. Zana keeps unsent comments, agent instructions and share form fields in memory. It automatically checks access again while the panel is visible. Choose **Refresh** to check sooner. Zana never sends a draft on reconnect.

- When the same account and grant return, check the conversation. If someone changed the thread, read the updates before choosing **Keep draft for this version**.
- If your last action lost its confirmation, Zana checks the controller for the original request ID. **Change confirmed** means the controller recorded your edit. You do not need to send it again. A submitted run may still be queued or running.
- If you see **Change unconfirmed**, inspect activity first. An identical retry of the most recent unresolved action in this panel goes through approval again with the original request ID. Editing the request or submitting another action can start a separate operation.
- **Hide**, closing the panel, changing destinations, losing access or reaching session expiry can discard drafts. They are never saved to disk for offline recovery.

For [CLI access](remote-work-controller.md#grant-access-and-sign-in), configure the private tunnel port and **CLI key** only on a trusted client. The desktop’s **Team client JSON** alone does not give agents access. Save the UUID you generated before submitting each edit. To check delivery, run the following command.

```sh
zcc remote-work team receipt "$ROOM" "$REQUEST_ID" --json
```

When checking creation, use the creation request ID for both arguments. The check is read-only. It requires the original grant and current room access. A `confirmed: false` result does not establish failure. The edit may still be in flight, or it may predate receipt support. Check `team open` and retry only the identical command with the original ID. Receipts cover shared thread edits such as creation, comments, membership changes, run submission and queuing. Live interactions and parallel agent commands have their own status checks.

## Prepare once

1. Set up the [private controller and Connect grants](remote-work-controller.md#bind-one-team-destination). Each person [accepts a named invitation](remote-team-invites.md) and uses their own private tunnel and client. Check overlapping grants across teams.
2. For parallel threads, configure a [dedicated team machine](remote-work-controller.md#pass-a-dedicated-team-machine-to-a-teammate) with `reuse: "checkout"`, `fork: "patch"` and the permitted run grant IDs under `team.machineGrants`. Set `team.peerLimit` to the number of parallel agents the machine can support, from 0 through 8. Zero disables parallel threads and is the default. The optional `warmMinutes` setting defaults to zero.
3. Use matching controller, product, host daemon (protocol 56) and provider builds with synchronized clocks. Drain existing peers before upgrading or downgrading. Enable `team.execution` only after verifying the environment, trust boundary and costs. Restart the controller after configuration changes.
4. On each client, run `zcc remote-work team people --json`. Check the identity, work grant, machine access, expiry, target and usage. The examples assume one target. Add `--target ID` when needed.

Use a separate UUID for each new request, including the initial room and run. Generate these with `zcc remote-work id --json`. **Before each edit**, read the current `version` and run ID with `team open`. If an acknowledgement is lost, check history and retry only the identical request with its original ID. For stale versions reread the room before deciding on a new edit.

## Create and share from the CLI

Use a fresh request ID as `ROOM` and the recipient’s account ID from `team people` as `MEMBER`. The message is optional. This command shares immediately without the desktop confirmation or a link to a private thread. It does not run an agent.

```sh
zcc remote-work team create "$ROOM" 'Mobile review' "$MEMBER" 'Could you verify the setup steps on mobile?' --json
zcc remote-work team open "$ROOM" --json
```

To create a thread for yourself first, omit both the recipient and message. Use a different request ID for the machine example below.

## Start and watch

Use your own title and instructions. For example, a team can prepare a release guide while a colleague works on translations.

```sh
zcc remote-work team create-machine "$ROOM" 'Release preparation' --json
zcc remote-work team share "$ROOM" "$VERSION" "$SHARE" "$MEMBER" --json
zcc remote-work team run-machine "$ROOM" "$VERSION" "$RUN" 'Draft a guide from the release notes.' --json
zcc remote-work team open "$ROOM" --json
```

Repeat `share` with a fresh request ID for each additional member. For a conversation without a dedicated shared filesystem, use `create` and `send` instead of `create-machine` and `run-machine`.

Members can use the [private web page](remote-team-web.md) or `zcc remote-work team watch "$ROOM" --json`. Save `team.cursor` and pass it after the room ID to resume. A true `team.hasMore` means another batch is already pending. Use `--once` for one batch. The standalone `rw` command always returns one batch. One watch per room and grant can be in flight. The stream samples assistant previews, phase and room actions. If `team.gap` is true, replay is older than the last 256 entries. Use `open` and `history` for recorded actions. Expired live previews cannot be reconstructed. Comments go to members only.

## Choose live controls

Wait for `running` or `waiting`. The driver can grant just the actions a member needs.

```sh
zcc remote-work team set-controls "$ROOM" "$VERSION" "$CHANGE" "$RUN" "$MEMBER" steer,answer --json
zcc remote-work team open "$ROOM" --json
```

This **replaces** that member’s live controls. In this example they can direct the agent and answer questions. Approval decisions remain with the driver and anyone separately granted `approve`. Specify any nonempty combination of `steer`, `answer` and `approve`, comma-separated without spaces or duplicates. Use `restrict` to clear all three. The older `collaborate` command grants **all three**, including approvals, to a member without existing controls.

The driver can also [change access in the browser](remote-team-web.md#change-access-for-one-run). For CLI clients, the member fields `canEditControls`, `canClearControls` and `canEditParallel` describe actions available to the caller at the time of `open`. Read `team.members[].controls` and `team.members[].parallel` for each member’s grants during a live run. The legacy `collaborators` list includes only members with all three delegated controls. An invitation to a parallel thread is independent. Grants expire with the run. Each action still checks authorization, provider support and availability.

The member runs `pending` on their own client. It returns the active turn ID and only the questions or approvals covered by their permissions. Choose the applicable command and use the IDs and allowed choices from that response.

```sh
zcc remote-work team pending "$ROOM" "$RUN" --json
zcc remote-work team steer "$ROOM" "$VERSION" "$STEER" "$RUN" "$TURN" 'Include a glossary.' --json
zcc remote-work team answer "$ROOM" "$VERSION" "$ANSWER" "$RUN" "$QUESTION" '{"lang":["fr"]}' --json
```

Steering requires a compatible strict Codex bridge and a matching live turn. It cannot start a replacement turn. Only someone with approval rights can run the following command. Inspect the full command and working directory before considering `allow-once`. Unsupported requests fail closed.

```sh
zcc remote-work team approve "$ROOM" "$VERSION" "$DECISION" "$RUN" "$APPROVAL" deny --json
```

A recorded attempt can remain unconfirmed. Check its receipt and refresh `pending`. Keep secrets out of instructions. The driver can withdraw live controls while leaving a parallel thread running.

```sh
zcc remote-work team restrict "$ROOM" "$VERSION" "$REVOKE" "$RUN" "$MEMBER" --json
```

## Start a parallel thread

The driver grants access with `invite-peer`. The member can be the same person who received live controls, or a different person.

```sh
zcc remote-work team invite-peer "$ROOM" "$VERSION" "$INVITE" "$RUN" "$MEMBER" --json
```

The invited member chooses their own instructions and runs the following commands on their client. Save a fresh request UUID in `PEER`. That UUID identifies the parallel thread for these commands.

```sh
zcc remote-work team start-peer "$ROOM" "$VERSION" "$PEER" "$RUN" "$INSTRUCTIONS" --json
zcc remote-work team peer "$ROOM" "$PEER" --json
zcc remote-work team peer-read "$ROOM" "$PEER" "$RELATIVE_PATH" --json
zcc remote-work team peer-input "$ROOM" "$VERSION" "$DIAG" "$RUN" "$PEER" 'git status --short' --json
zcc remote-work team peer-output "$ROOM" "$PEER" --json
zcc remote-work team stop-peer "$ROOM" "$VERSION" "$STOP" "$RUN" "$PEER" --json
```

Each parallel agent uses a separate worktree from the managed checkout’s `zana` branch. Uncommitted edits in the main checkout stay there. The configured agent and destination are fixed for the machine. This mode currently requires a compatible managed Linux host with the standard checkout and worktree layout, execution leases and a supported agent (`codex` or `claude-code`). One peer per account can be active on the controller. Each start consumes an attempt on the existing machine lease. Reducing a positive limit blocks new starts at capacity while existing peers remain visible for renewal and cleanup.

**Use trusted teammates only.** Worktrees separate Git edits. Agents still share the operating system, caches and processes. Keep personal credentials off the machine. Use separate controllers, credentials and machines across trust boundaries.

Only the peer’s grant can read its files and terminal output. If `terminal` is false, skip terminal commands. Diagnostics are restricted to `pwd`, simple `ls`, selected Git commands and simple `echo`. File reads are bounded UTF-8 and terminal output is a tail. Treat all output as untrusted.

## Stop, revoke and recover

- Stop peers explicitly even when their agent is idle. Peers hold the checkout open; the main run can still appear active until they close. Preserve useful work with the trusted operator **before** stopping. Peer worktrees are temporary and not included in the driver's checkout export. No automatic merge occurs.
- You can issue `remove-peer` with the same argument pattern as `invite-peer`, or `unshare` to remove the person from the room. For account-wide removal from this binding the manager revokes the grant. The controller saves stop intent and retries on later polls, including after restart. New peer work and live controls are blocked during cleanup.
- **If the controller goes offline:** the driver and each peer have different lifetimes. `team open` shows the driver and each peer their relevant `peers[].leaseUntil` deadline (Unix milliseconds). The controller normally checks every 15 seconds and renews each authorized peer for up to 60 seconds. Without a renewal, the running host daemon blocks further input at expiry and requests a stop of that peer’s agent and diagnostic terminal. It retries failed stops. The driver can continue. The host also checks the diagnostic command list on every peer terminal write.
- **When the controller returns:** a still-valid peer can renew. An expired peer or one whose renewal was not confirmed moves to `stopping` for cleanup, not automatic restart. Check `team open` and inspect any preserved edits. Once cleanup completes, confirm the invitation is still valid and use `start-peer` with a fresh request ID. Do not replay the original request to restart work.
- **What the deadline means:** it limits the managed peer session, not the billable machine lease. It is not an operating-system sandbox, an independent identity check by the host, or a guarantee that detached processes or external jobs stopped. Confirm machine release separately.
- Check `team open` for `peers`. `preserved` means the controller could not prove a worktree clean and merged. Cleanup requires the host to confirm release. The controller rechecks after archiving, then the host verifies the checkout branch and its ancestry and asks Git to remove the worktree without force. An unavailable host or a refused removal can leave the peer `stopping`. Have the operator inspect and export the exact worktree **before lease expiry** and independently verify cleanup. Never assume a stop receipt, snapshot or expired lease saved edits. Do not delete a dirty worktree to clear the status.
- A successful dedicated run can stay billable for up to `warmMinutes` (0–30), ending at least two minutes before the reported lease deadline. The same driver can reuse the live checkout with `run-machine` or `queue-machine`. It starts a new Thread, does not extend the lease, and still counts against attempts. Wait for `paused` and `resumable` before handing off the filesystem. Confirm final release and billing in provider inventory.
