# Give teammates CLI access to a Project checkout

Use this when colleagues need to inspect files or start agents in an existing checkout on an enrolled execution machine. The owner keeps control of registration, removal, provider selection and the original machine. Each teammate uses a separate Connect work grant. A shared folder has shared changes. Coordinate edits before running two jobs there.

## Decide what to share

Suppose Alice and Bob work on one team in a ten-team organization. Alice runs builds on the team's Linux machine. Bob reads files on a second machine. Another team has Project access but no machine grant. The other team sees an empty list. Alice cannot use Bob's registration ID to read his folder. A reviewer cannot launch an agent even if accidentally added to the runners list.

**Trust boundary.** Use a dedicated, isolated secondary execution machine. A runner can direct an agent to use that machine's files, network and configured tools. A run grant is powerful even without a separate file-read grant. Read access covers the checkout, which may include sensitive files or in-tree links. Remove secrets and private data before sharing. Keep the owner's desktop, its API, the machine's shell and the Connect operator account private.

## Owner setup

1. Register each secondary checkout using [multiple devices](../multiple-devices.md). Verify the repository, machine and path. Run `zcc project source list PROJECT_ID --json` to find each secondary source ID and host ID. Only verified, non-primary, non-SSH checkouts are eligible.
2. Follow [Grant access and sign in](remote-work-controller.md#grant-access-and-sign-in) on a Connect deployment with work grants. Use a new audience UUID and a dedicated revision for this listener. Generate the revision with `openssl rand -hex 32`. Keep those values fixed. The shared Connect Project UUID and the owner's local Project UUID are different. Use `access grant "$ALICE" run` and `access grant "$BOB" review` and record the **grant IDs** from `access grants`.
3. Create `checkout-sharing.json` in the owner's Zana data directory (normally `~/.zcc`). On macOS or Linux make it a regular owner-only file with mode 0600. Use the example below with your own values. Choose a free port above 1023 and an installed provider ID. Restart this Zana instance. No file means sharing stays off.

```json
{
  "origin": "https://account.example.org",
  "projectId": "SHARED_PROJECT_UUID",
  "audience": "NEW_AUDIENCE_UUID",
  "revision": "64_LOWERCASE_HEX_CHARACTERS",
  "localProject": "OWNER_LOCAL_PROJECT_UUID",
  "provider": "codex",
  "port": 18842,
  "locations": [
    {
      "label": "linux-build",
      "hostId": "LINUX_HOST_UUID",
      "sourceId": "LINUX_SOURCE_UUID",
      "readers": ["ALICE_GRANT_UUID"],
      "runners": ["ALICE_GRANT_UUID"]
    },
    {
      "label": "review",
      "hostId": "REVIEW_HOST_UUID",
      "sourceId": "REVIEW_SOURCE_UUID",
      "readers": ["BOB_GRANT_UUID"],
      "runners": []
    }
  ]
}
```

4. Provide private, port-only forwarding to the owner's `127.0.0.1:18842`. Restrict forwarding to this single port. Never give teammates a general tunnel to the desktop or its control port. Use one dedicated client file per person and listener. The listener accepts one configured Project, up to 31 locations, and no browser sessions.

## Teammate sign-in and commands

Use the same Connect account origin, shared Project, audience and revision in the linked `access` helper. Sign in yourself. Run these commands on your own computer with the private tunnel listening on local port 18842.

```sh
install -d -m 700 "$HOME/.config/zana-team"
export ZANA_CHECKOUT_CLIENT="$HOME/.config/zana-team/checkout.json"
access login "$LOCAL_PROJECT" checkout "$ZANA_CHECKOUT_CLIENT" 18842
zcc project shared list
zcc project shared read "$SOURCE_ID" README.md
zcc project shared spawn "$SOURCE_ID" "Run the focused tests and summarize failures"
zcc project shared status "$SOURCE_ID" "$THREAD_ID"
zcc project shared resume "$SOURCE_ID" "$THREAD_ID"
```

Use the source ID returned by **list** and the Thread ID returned by **spawn**. Commands return JSON. The CLI sends requests through the tunnel to the owner's running Zana instance. The selected machine reads files and runs the provider for the Thread. Both machines must stay connected. This command starts a Thread, and separate terminal-based CLI Agent profiles still run on the primary machine.

Keep the login file private. Whoever can use it can act as you. Sign in again with a new filename after expiry.

- **List** shows only accessible, reachable locations. It omits host paths, credentials and other people's Threads.
- **Read** accepts a relative path and up to 256 KiB of UTF-8 text. It rejects partial reads, invalid UTF-8 and files containing zero bytes. Hidden path segments and common build or dependency directories are excluded from requests.
- **Spawn** starts one agent on the selected checkout and can incur provider charges. The request goes through dispatch admission. The provider and machine determine the available permissions. The owner sees results in Zana. If the response is lost, check with the owner before retrying to avoid duplicate work.
- **Status** returns the state of your own Thread. **Resume** requires an idle Thread, the original grant and registration, and native provider confirmation. Resume does not submit a new prompt.

## Choose a personal default

With a run grant, select a location where `run` is true. This saves your choice
for this Connect user, Project and grant. The owner's settings and your
colleagues' defaults stay unchanged.

```sh
zcc project shared list
zcc project shared default "$SOURCE_ID"
zcc project shared spawn --default "Run the focused tests"
```

You can still pass a source ID to `spawn` for one job. Use the actual source ID
for `read`, `status` and `resume`. If the saved checkout becomes inaccessible,
`list` returns `defaultUnavailable: true` and hides the ID. Choose another
authorized checkout or reconnect the machine. A replacement grant needs a new
choice. The server keeps the 1,024 most recently saved teammate preferences.
If yours expires from that list, choose again. A missing choice never starts
work on the owner's machine.

## Change access

Remove a grant ID from the location policy and replace the file atomically with mode 0600. The listener rechecks the file on requests. Revoke the Connect grant with `access revoke "$GRANT_ID"` to remove Project-level authorization. Revocation blocks new requests. Stop any already running work separately in Zana. Removing and re-registering a checkout invalidates its old source ID. Update the policy and start a new Thread.

Restart after changing the binding, provider or port. On denial, check the tunnel, login expiry, grant scope, machine allowlist and checkout registration. Logs use hashed identifiers. The teammate API has no registration, removal, shell, owner API or arbitrary provider route.
