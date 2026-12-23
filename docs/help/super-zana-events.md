# Deliver a verified update to Super Zana

A trusted, local connector can submit one **display-only update** to Zana Home. The active machine handles the event without a model, file access or tools. When the laptop next syncs, the update appears in the original Home. Submitting the same event from another machine uses the same receipt.

The adapter does not read Gmail, listen to Slack, accept public HTTP requests, run jobs, send replies or change any connected account. It is a handoff for an existing **authenticated consumer**. The consumer must verify the provider, account, subscription and event identity before invoking the command. Never pipe an unverified webhook body into this adapter.

## 1. Approve the source

Use the same local account and trusted Zana checkout as the installed continuity device. Run the commands from the repository root with Node 22. The controller or an enrolled standby must have started at least once. Keep the device file private. You do not supply a coordinator address, token or encryption key on the command line.

The following example authorizes a single Slack channel for one workspace. Replace both example identifiers with the immutable IDs from the verified connection.

```sh
node scripts/continuity-ingress.mjs allow --channel slack --account T-EXAMPLE --subscription C-EXAMPLE
```

| Channel | Account ID | Subscription ID | Event ID |
| --- | --- | --- | --- |
| `gmail` | Verified mailbox identity | Approved mailbox watch or filter | Stable message or delivery ID |
| `slack` | Verified workspace ID | Approved channel or subscription ID | Provider event ID |
| `webhook` | Verified issuer or tenant | Approved hook ID | Signed delivery ID |
| `job` | Verified job runner identity | Approved parent workflow | Child job result ID |

Approvals are local to this device and assistant. There are no wildcards. Up to 64 source combinations may be approved on one installation. Repeat the approval on each machine that should submit events during a laptop outage. A standby can submit only while it owns execution. The controller can also submit while a backup owns execution. The coordinator must have a healthy active owner.

## 2. Pass one verified summary

The consumer should spawn the command directly and supply a single UTF-8 JSON object on standard input. Use a fixed, approved channel and account from the verified connection. The JSON fields alone cannot authenticate a sender. The local user and the trusted consumer are the security boundary.

This synthetic example creates a real Home update if the source above is authorized and failover is active.

```sh
node scripts/continuity-ingress.mjs submit <<'EOF'
{"channel":"slack","accountId":"T-EXAMPLE","subscriptionId":"C-EXAMPLE","eventId":"Ev001","summary":"Release checks passed."}
EOF
```

Use exactly the five fields shown. The entire input is limited to 16 KiB. Identifiers are case-sensitive and may contain up to 160 characters. Use a single-line plain-text summary of up to 4,000 characters. Omit credentials, raw mail, sender metadata, attachments, sensitive records and interactive directives. The adapter rejects common secret and command formats. The sender remains responsible for redaction.

The adapter encrypts the title and summary before they leave the device. It submits only to the configured coordinator. The command returns a work ID and a status. **Queued** records acceptance. It does not confirm display in Home. Check **Zana → Monitor** for completion and review any uncertain result.

## 3. Retry or stop

Keep the original verified event ID and exact summary until the coordinator confirms acceptance. On disconnection, handoff, a busy local adapter or an uncertain response, keep the event in the consumer’s durable queue. Retry the same input with backoff after the service is ready. Changing the summary under an existing identity is refused. An archived receipt still prevents repeat work even after its text has expired.

To stop accepting new updates from this source on this device, run the following command.

```sh
node scripts/continuity-ingress.mjs deny --channel slack --account T-EXAMPLE --subscription C-EXAMPLE
```

Remove the authorization separately on any other device that accepted the source. Previously admitted work and receipts remain intact. Stop the upstream consumer separately if it should no longer receive events.
