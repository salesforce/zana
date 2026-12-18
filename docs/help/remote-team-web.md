# Follow team rooms and manage run access

Use the CLI to [set up Connect team access](remote-work-controller.md#bind-one-team-destination), create and share rooms, and drive runs. The private `/team` page lets members follow activity and comment. The person controlling the current run can also change other members’ permissions here. Use the CLI to send instructions, decide approvals or start work.

## Connect privately

1. Use **your own** team login and approved private tunnel. Verify `rw team list --target check --json` first, substituting your target. A `review` grant is enough. A grant alone does not add you to anyone else's rooms.
2. On the device running the tunnel, open `/team` on the controller's loopback address (for example, `http://127.0.0.1:18796/team`). A phone needs its own trusted loopback tunnel. Do not expose a port, use a public preview or forward your laptop's listener to the LAN.
3. Enter the **local Project ID**, target and matching `zrw_…` work key from your private CLI client (`project`, `grants[].target`, `grants[].secret`). Do not enter an operator key, device key or shared Project UUID. Never put a key in a URL, chat or screenshot, or accept a browser offer to save it.

The page uses only the controller's same-origin `/device/team` endpoint. The controller checks Connect access and room visibility as it does for the CLI. The page keeps the key in memory only. **Lock** or reload to clear the page; this does not revoke the grant, remove the CLI file or stop jobs.

## Follow a room

- **Rooms** shows visible conversations. Search by room title within either tab. **Queue** counts rooms with a queued run or pending follow-ups, not individual tasks. Open a room to see ordered follow-up request IDs. On a phone, use **← Rooms** to return.
- Opening marks the room read. Check the target, run phase and available machine status under the room title. Expand **Run details** for the run ID and room version. **Members** shows who manages sharing, who controls runs and who has viewed the room in the last 45 seconds. During a live run it lists [delegated permissions](remote-team-build.md#choose-live-controls) for steering, answering questions, deciding approvals and starting a parallel thread. Use the CLI to exercise these permissions. Expand **Members** on narrow screens. Rooms with more than six members have a name and account ID search. **Refresh** checks the roster and room list between automatic updates. Presence can linger briefly after leaving.
- **Live** uses `team watch` for phase changes and available assistant previews. One live connection is available per grant and room. If it is busy, **Polling** refreshes the room without new agent previews and tries to reconnect automatically. Previews are untrusted text, not proof of success. **Older activity** pages back through stored events; **Latest** returns to the current page. History cannot recover expired live previews.
- **Comment** posts to room members only. The agent does not receive it. Switching rooms preserves unsent drafts separately in memory. Locking, reloading or losing access clears them. If a change conflicts, review the latest activity before posting again. On disconnect or lost access, check the tunnel and grant, reconnect and inspect history before retrying. The page does not automatically resend comments.

## Change access for one run

1. Open a running or waiting room you control. Under **Members**, choose **Access** beside a person. Check the account ID before saving. Managing room sharing and controlling the run are separate responsibilities.
2. Select only the controls they need. **Steer the agent** lets them change instructions. **Answer questions** lets them reply to requests for input. **Decide approvals** lets them allow or deny proposed actions. **Save controls** replaces the previous selection. To revoke all three, choose **Clear controls** and then **Remove controls**.
3. On an eligible shared machine, **Allow parallel thread** separately permits a member to start work on the same machine and files. This can incur charges. Save or discard pending control edits first. Choose **Remove parallel access** and then **Confirm removal and stop work** to revoke access and stop their parallel work. Close the dialog to cancel. Clearing the three controls alone leaves parallel access unchanged.

A review grant allows reading and commenting. A member needs a Project run grant and, for a shared machine, machine access before the driver can delegate controls. The controller rechecks authorization on each change. The controls expire with the run. Closing the editor discards unsaved choices. If a room changes during editing, reopen **Access** and review the current state. After a connection failure, reconnect and check the roster before retrying.
