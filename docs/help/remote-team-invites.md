# Invite a teammate to remote work

Use `invite` and `accept` to give **one existing Connect member** access to a [team destination](remote-work-controller.md#bind-one-team-destination). The manager grants access to an account, not to whoever holds a link. Each person signs in separately and keeps their own work key. These commands do not enroll an organization member, share a conversation or provision a machine.

Run both commands from the source checkout with Node 22 in an independent, trusted human terminal. **Only the command name goes on the command line.** Enter values at the prompts, not as arguments, URLs, shell commands or agent messages. Do not record the terminal. Neither command opens a browser. Open only the sign-in address your own command prints, verify the HTTPS origin and account, and approve your own request. Never forward that address or paste cookies or keys into the terminal.

## Manager: invite

```sh
node --import tsx services/remote-compute/team-access.ts invite
```

1. Get the exact Connect HTTPS origin from the operator, without a path or trailing slash. Enter it and the recipient's **Connect account ID**, not a display name.
2. Enter the shared Project UUID, controller audience UUID, approved 64-character target revision (not a Git SHA) and target name from the operator's binding. Use a target name suitable for sharing.
3. Choose `review` for reading and commenting on shared conversations. Choose `run` only for members with Project write access who should be able to drive work, potentially incurring costs. The driver chooses [live permissions](remote-team-build.md#choose-live-controls) separately for each run. Check the summary, type `invite` and sign in as a Project manager.
4. Send the single JSON line from standard output to the recipient. Confirm the **32-character fingerprint** printed separately on the terminal over a different authenticated channel, such as a call. Check the recipient's identity, role and destination together. Do not send a screenshot of the terminal.

The JSON is public routing metadata: version, shared Project, audience, revision, target, role and grant ID. It contains no account ID, sign-in address, key, tunnel port or local path. The fingerprint binds those fields to the independently entered origin and account ID. It detects substitutions only if you verify it separately; it is not a signature or credential. Share the metadata only where appropriate.

**The Connect grant takes effect immediately**, not when someone runs `accept`. Repeating `invite` for the same binding, account and role can reuse the grant. A failed confirmation or lost output may still leave a grant: [inspect grants before retrying](remote-work-controller.md#grant-access-and-sign-in). The current Connect roster is limited to 100 entries per response; verification fails if the grant is not visible.

## Recipient: accept

First establish a private, authenticated port forward to the approved controller on `127.0.0.1`. Verify the server identity and that you control the local listener. **The CLI sends a work key through this tunnel to check the controller.** It cannot authenticate the listener for you. Never use a port or forward supplied by an untrusted message.

```sh
node --import tsx services/remote-compute/team-access.ts accept
```

1. Enter the operator-approved Connect origin independently, then your Connect account ID. Paste only the single JSON line at the invitation prompt. The invitation cannot select the sign-in server.
2. Enter your registered **local** Project ID, the tunnel port and a new absolute client filename inside an existing owner-only directory (mode `0700`, no symlinks). Do not use shell shorthand such as `~`.
3. Check the displayed origin, account, role, destination and local settings. Enter the fingerprint confirmed directly with the manager to proceed. A mismatch stops before sign-in. If anything looks wrong, cancel instead.
4. Sign in as the named account. Before writing a file, the CLI checks the live Connect grant and asks the controller for `team people`. Both must agree on the account, role, grant ID, shared Project, audience, revision, local Project and expiry. The controller must also confirm the target.

On success, point `ZANA_REMOTE_CLIENT` at the new `0600` file and follow the [team CLI instructions](remote-work-controller.md#grant-access-and-sign-in). Protect the file like a password. Local agents using it act as you. To collaborate in the app, [connect Shared threads](remote-team-build.md#share-from-zana-desktop) with that same private file. The receipt reports expiry (Unix milliseconds), execution and machine access. **`run` is not machine approval.** Only the operator can [allowlist the exact grant ID](remote-work-controller.md#pass-a-dedicated-team-machine-to-a-teammate). These commands never change the execution switch or machine allowlist.

## Renew or revoke

Work keys last at most eight hours and never outlive the signing session. Repeat `accept` with a fresh filename while the same grant is valid. This does not extend an existing job's authorization. A failed controller check can leave a short-lived Connect session but installs no client. Check the tunnel and binding rather than repeatedly signing in.

Deleting the JSON or a client file does **not** revoke access. The manager must revoke the grant in [team access management](remote-work-controller.md#grant-access-and-sign-in). Revoke before changing role. After revocation and regrant, old invitations fail even for the same user and role; send the new invitation and fingerprint. Any machine approval must be reviewed again for the new ID.
