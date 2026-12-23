# Keep Super Zana running when your laptop is away

Super Zana can share one work queue with one or two trusted standby machines. The existing Zana entry, Home and conversations stay on your laptop. When the laptop stops renewing its right to run work, an eligible backup takes over. A returning laptop can display results and send new requests to the owner while it catches up.

This is an **opt-in, self-hosted feature**. It requires the updated desktop, an independent coordinator and a service on each backup. An existing SSH connection by itself does not set up failover. Personal remote bots retain their [own scheduling and restart controls](bot-owner-installation.md).

## Which work can move?

| Work | Behavior during failover |
| --- | --- |
| Home messages, existing enrolled topics and independent assignments | Text-only assistance uses GPT-5.4 mini for Codex or Haiku for Claude, based on the Home provider. The native model picker does not change the shared text model. Other providers can use reminders only. Results appear in Monitor and are mirrored into the original conversation when the controller is online. |
| File checks | An assignment may include one small, approved text file relative to the enrolled Project. The service reads that file locally. The model has no shell, browsing or other tools. |
| Reminders | A scheduled reminder is a display-only update. It requires no model call. |
| Existing AI schedules | Choose individual text-only routines during activation. Other AI schedules pause. A text-only routine cannot execute a test suite, inspect an entire checkout or deploy changes. |
| Gmail, Slack, webhooks and child job results | A trusted consumer can submit [verified event summaries](super-zana-events.md). Each event is display-only. This does not create subscriptions or grant access to a mailbox or channel. |
| Native agents, price checks, built-in Gmail polling, direct webhooks, tool jobs and external writes | These paths stay outside the shared executor. Pause ongoing work before enrolling. Use laptop-only mode for unrestricted interactive sessions or integrations that need local tools. |

**Read the access implications first.** Enrolled devices can decrypt the shared assistant profile, selected routine prompts, limited visible conversation context, assistant-specific memory and recent work. Each installation keeps its own login. Only approve machines and operators you trust with that data. The owner can submit approved input to its local text provider. Do not place credentials or unrelated personal files in a shared Project.

## 1. Prepare the machines

Use persistent Linux or macOS accounts with Node 22 and a trusted checkout of this Zana version. Keep Zana's own source, device files and service data separate from the Project used for work. From the trusted repository root, prepare dependencies and host artifacts as described in [Install a bot owner](bot-owner-installation.md). Use a matching build of the desktop app on the controller.

Choose a coordinator reachable directly by every participant while the laptop is off. Use a dedicated PostgreSQL database in production, a protected connection to it and an HTTPS reverse proxy on the coordinator host. The service listens on loopback. Route only the exact POST endpoint `/v1/continuity`, preserve the authorization header and disable request-body and credential logging. Use a service manager to supervise the coordinator. No Zana desktop or hosted Remote access relay is required on it.

Configure `CONTINUITY_DATABASE_URL` in the service's secret environment and set `NODE_ENV=production`. Use these variables for the setup commands too. Never place a database password in the device files or command history.

```sh
node scripts/continuity-coordinator.mjs serve --port 8491
```

For a disposable single-computer trial only, use an absolute SQLite database path in `CONTINUITY_DATABASE_URL` without production mode, and an endpoint such as `http://127.0.0.1:8491/v1/continuity`. Every device in that trial must reach the same process on that computer. Use HTTPS and PostgreSQL for separate machines.

## 2. Create one enrollment

In another operator shell on the coordinator using the same database, choose a permanent, non-secret account identifier. Replace the sample domain with your approved endpoint. The first name is the laptop. The next names are backups in priority order. Omit the last name for a single backup.

```sh
umask 077
node scripts/continuity-coordinator.mjs init \
  --account my-assistant-account \
  --url https://coordinator.example.com/v1/continuity \
  --output "$HOME/zana-enrollment" \
  --name Laptop --name "Salesforce Workspace" --name "Linux server"
```

The output directory must be new, with an existing parent. Send only `controller.json` to the laptop and only the matching `standby-1.json` or `standby-2.json` to each backup, using a private transfer channel. These are **credentials**. Keep the files owned by the target account with mode 0600. Use canonical absolute paths. Do not paste their contents into chat, store them in a repository, or share a single device file across machines. Keep a protected recovery copy of the controller grant.

## 3. Install the grants

On the laptop, use the same account and Zana data directory as the desktop. If you use a custom installation, set `ZCC_DATA_DIR` to that installation's real directory. The default is `~/.zcc`. A Project grant on the laptop is optional. Omit `--project` to disallow file checks there.

```sh
node scripts/continuity-device.mjs install \
  --file "$HOME/zana-enrollment/controller.json" \
  --project "$HOME/work/project"
```

Repeat the following steps on each backup using its own grant and the exact local checkout that represents the same Project. Preconfigure and sign in to the selected provider on each machine. A Salesforce Workspace needs persistent storage, network access and an approved startup mechanism just like any other backup.

```sh
node scripts/bot-owner.mjs install --project "$HOME/work/project" --provider codex
node scripts/continuity-device.mjs install \
  --file "$HOME/zana-enrollment/standby-1.json" \
  --project "$HOME/work/project"
node scripts/bot-owner.mjs start
node scripts/bot-owner.mjs status
```

For an existing owner, reuse its original authorized Project. Install its standby grant during a maintenance window, then restart only that owner. Stopping it affects every personal bot on that installation. The installer refuses to overwrite an existing grant. The device record lives under `~/.zcc-continuity`. Changing the directory or symlinking another checkout into its place invalidates the authorization.

Manual startup is the default. For startup after a reboot, see the [systemd, LaunchAgent and workspace startup options](bot-owner-installation.md#start-after-reboot). If the manager has already started the owner during installation, restart it after installing its grant. A workspace that is powered off, suspended or awaiting sign-in cannot take over.

## 4. Enable and test

1. On the laptop, open **Bots → Zana → Settings → Failover**. Check the exact machines and finish any active chat, child job or webhook delivery first.
2. Review the optional **Text-only routines**. Choose only prompts that can be answered using shared context. Leave all tool-dependent routines unchecked.
3. Select **Enable failover** and review the disclosure before confirming. Verify that exactly one machine is active and the other machines are ready. A readiness check cannot guarantee provider quota or a valid future login.
4. In **Monitor**, schedule a harmless reminder several minutes ahead. First try a controlled transfer to a ready machine. Confirm exactly one completed entry and one Home update. For a second trial, let the laptop sleep through the due time.
5. When the laptop returns, check ownership history and the synchronized result. Choose automatic return after a stable connection or require a manual handoff. The current owner finishes in-flight work before a planned transfer.

## How takeover works

The coordinator uses its database clock and grants one execution lease at a time. Devices check in about every 10 seconds. The lease expires after 30 seconds without renewal. The next eligible machine needs its own fresh heartbeat before it can start. Recovery can take longer than 30 seconds. Automatic return requires two healthy minutes plus a safe handoff.

Every scheduled occurrence, submission and event has a stable identity across machines. The owner records a claim, then records dispatch before the action. If the owner dies before dispatch, another machine can claim that work. After dispatch, an uncertain result enters **Needs review**. A delayed response from a former owner cannot authorize a second launch.

A coordinator outage pauses new launches. When a machine cannot prove ownership, a saved view is for reading only. Losing a browser tab or SSH link does not by itself move ownership. One-time reminders keep their original due time. Periodic checks coalesce missed intervals within a 24-hour lookup window. A scheduled check awaiting review blocks further occurrences of that check.

## Review, pause and return

- **Delivery unconfirmed** means the response may have been lost. Retry with the same saved request. Clearing a reviewed request starts no work. A fresh request can repeat a previous action.
- **Needs review** means execution may have started. Verify the result before resolving it. Completing a review records your evidence. Cancellation suppresses a retry and cannot undo an external operation.
- **Missing Project file** leaves the assignment queued. Use a regular UTF-8 file of at most 16 KiB with a supported text extension. Hidden, sensitive or linked paths are refused. Restore the approved file or cancel the request.
- **Pause automation** revokes the active lease and prevents new work. In-flight work may require review. **Resume automation** requires a fresh healthy owner.
- **Return to laptop only** ends this enrollment. Pause first, resolve or cancel outstanding work, then confirm the final sync. An uncertain response leaves the legacy scheduler frozen. Use **Finish return to laptop** after reconnecting. Never delete the activation record to force a takeover.
- **Revoke** disables a backup's grant. It cannot withdraw previously downloaded content or the shared content key. After suspected key compromise, isolate that machine and arrange a clean enrollment and data-key rotation with your operator.

## Data and limits

The initial checkpoint includes up to ten visible messages per authorized Home or topic, bounded by a shared context budget. The latest 64 assistant-owned notes are eligible for sync, with versioned deletions. Native thread databases, provider sessions, unrelated Project memories, vault credentials, hidden agent inputs and tool histories stay local. Monitor is a bounded view of shared work. A missing or archived destination receives no posts and its updates are never redirected to another conversation.

The coordinator retains a bounded live queue. After the controller has synchronized completed results, it can archive acknowledged history. It keeps the last 512 archived encrypted items and retains consumed IDs separately to prevent late retries. A full store rejects new submissions. Restore connectivity to let the controller acknowledge results. Do not discard the database as a capacity workaround.

## Operator recovery

All commands below run on a trusted checkout. Administrative commands use the same dedicated database and the protected controller file. To fill a vacant or revoked slot, use a new output directory.

```sh
node scripts/continuity-coordinator.mjs add \
  --controller "$HOME/zana-enrollment/controller.json" \
  --name "Replacement backup" --output "$HOME/zana-replacement"
```

**Restoring a database can reintroduce old ownership and receipts.** Keep the restored coordinator offline until it is quarantined. Restore the latest consistent backup, stop the controller app, and run the first command below on the coordinator. Transfer the newly issued controller file securely to the original laptop and use the second command there.

```sh
node scripts/continuity-coordinator.mjs quarantine \
  --controller "$HOME/zana-enrollment/controller.json" --output "$HOME/zana-restored"
node scripts/continuity-device.mjs rotate --file "$HOME/zana-restored/controller.json"
```

Quarantine invalidates previous credentials and pauses the assistant. Start the quarantined service and the updated controller, reconcile every uncertain result against its original source, and cancel any queued work whose outcome cannot be proved. Check for actions after the backup timestamp that may be missing from the restored database. Never resume with unresolved discrepancies.

On the coordinator, explicitly attest reconciliation only when all checks are complete.

```sh
node scripts/continuity-coordinator.mjs reconcile \
  --controller "$HOME/zana-restored/controller.json" --confirm-reconciled
```

Re-enroll approved backups and resume separately. If the original controller identity or encrypted data is missing, keep execution paused and recover from a trusted backup.
