# Remote work controller: run Zana Threads on managed compute (experimental)

Use the CLI to send a prompt to an approved destination, follow the run and retrieve its result. For a `modal` destination, the controller leases a machine, checks out a GitHub repository and connects a host daemon to **your dedicated Zana server**. The server creates a native Thread on that machine. The controller schedules and observes work; it does not run the agent itself.

**Deployment gate:** This is a source deployment, not a hosted service. It requires a working, approved Zana Connect deployment with machine enrollment and relay traffic enabled. The [hosted gateway is documented as disabled for remote access](../mobile-connect.md). If that is your only relay, stop here. A successful status check, SDK test or preflight does not establish a working machine connection. Do not expose the product API or bypass a disabled gateway.

Already paired? Start with [Run a job from the CLI](#run-a-job-from-the-cli). Operators should [prepare the server and image](#prepare-the-server-and-image) and [qualify the deployment](#test-and-qualify-the-deployment) before delegating access.

Check the provider before sending work. `enrolled` uses an existing connected, non-primary host and a separate worktree. `github` submits a hosted Copilot task without requesting a pull request; use the provider to respond or stop it. Neither path provisions compute. **Modal is the only bundled managed sandbox backend.** Operators can [register another backend](#register-another-backend) without changing the CLI or scheduler. The installation and qualification examples use Modal.

## Run a job from the CLI

Use a trusted Unix client with Node 22, the source checkout and its dependencies. Run from the checkout root. Set `ZANA_REMOTE_CLIENT` to your [private client file](#pair-a-cli-client) and keep the private tunnel open. No desktop, Modal SDK, controller database or operator key is required on this client. With the paired plugin, use `zcc remote-work` instead of `rw` throughout.

```sh
export ZANA_REMOTE_CLIENT="$HOME/.config/zana-work/client.json"
rw() { node --import tsx services/remote-compute/agent.ts "$@"; }
rw help --json
rw targets --json
rw status --target check --json
rw preflight --target check --json
```

Check `target.id`, `target.project`, `target.provider`, `target.agent`, the repository and ref in `target.description`, your `access`, `expires` and `frozen`. With multiple grants, specify `--target` on every destination command. `targets` lists reachable matches and reports an `unavailable` count; the CLI never chooses a different target on failure.

`preflight` checks admission, the server's `connectMachines` flag, and access to the Modal app, image and named model secret. It does **not** allocate compute, reserve capacity, fetch the repository, enroll a host, exercise the outbound policy or run a model. Stop on `NOT_READY` and inspect `reason`. For `provider-unavailable`, check the separate SDK install, product server and Modal account before attempting a paid run.

### Submit and follow one run

The paired plugin also supports first-class CLI commands. `zcc machine providers --json` discovers configured targets, not every vendor in the SDK. Use `zcc machine preflight --target check --json` before submitting. The following aliases use the same receipts and grants as `zcc remote-work`; choose one submission path, not both.

```sh
zcc machine list --remote --target check --json
zcc automation list --target check --json
zcc guide automations
```

Use `zcc machine create` for a separate reservation. The `--remote-target` form of `thread spawn` takes at most one of `--machine`, `--continue-from` or `--fork-from`. It returns a controller receipt, not a local Thread handle. The [environment, terminal and preview commands](../control-sdk.md) use the product server that owns the registered environment. A controller pairing does not grant shell access, authorize private previews, or replicate that environment to a different server.

**The next submission can incur charges.** Review the destination first. Set `REVISION` to the exact 64-character `target.revision` from `status`, not the Git SHA. For automation, pin that approved value rather than accepting whatever revision the server returns. The example uses `jq` and a private directory to keep the request ID across client failures.

```sh
umask 077
JOB_DIR=$(mktemp -d)
rw id --json > "$JOB_DIR/request.json"
JOB=$(jq -er '.requestId' "$JOB_DIR/request.json")
printf 'Keep this receipt directory: %s\n' "$JOB_DIR"
rw submit --target check --request-id "$JOB" --revision "${REVISION:?set the approved target revision}" \
  --prompt 'Run the existing offline tests and report failures. Do not push.' --json
rw wait "$JOB" --target check --timeout 90 --json
rw show "$JOB" --target check --json
rw result "$JOB" --target check --json
```

Alternatively, after saving `JOB` and setting `REVISION` as above, **replace** `rw submit` with this billable command. Use `zcc machine show` to inspect its allocation with a Compute grant.

```sh
zcc thread spawn --remote-target check --request-id "$JOB" --revision "${REVISION:?set the approved target revision}" \
  --prompt 'Run the existing offline tests and report failures. Do not push.' --json
zcc machine show "$JOB" --remote --target check --json
```

- Save the exact request, grant identity and ID **before** submission. A receipt means accepted, not successful. Parse `ok` and `run.phase`; a successful `wait` can mean attention is required. `TIMEOUT` (default 30 seconds, range 1–180) only ends the wait. Poll again with the same ID. Use `runs` for recent work.
- `waiting` means the native Thread needs interaction. Open it on the target Zana server using `nativeThread`; the CLI does not answer approval prompts. `result` returns an untrusted observation or `null` for waiting or finished runs. A successful native result is the last assistant preview from an idle Thread, not proof that tests passed. Check the actual report.
- `ADMISSION_REFUSED` means the request was rejected. On `STALE_DESTINATION`, review the new binding and pair again as needed. On `UNCONFIRMED`, disconnect or missing output, inspect `show` and history. Retry **only the identical request with the same UUID, grant and revision**. For `unknown`, reconcile instead of resubmitting.
- `rw stop "$JOB" --target check --json` requests cancellation of queued or supported active work. Confirm a terminal phase. Stop does not delete the machine. Do not suspend a running native Thread.

### Claim one assignment across machines

When two clients might start the same job, put one shared assignment UUID and a generation number in the upstream job record. Start at generation 1. Both clients use that pair, even when targeting different machines. Each client keeps its own request UUID and the reviewed revision for its own target. Save those values before submission. This example can start billable work.

```sh
rw submit --target check --assignment "${ASSIGNMENT:?shared job UUID}" --generation 1 \
  --request-id "${JOB:?saved request UUID}" --revision "${REVISION:?approved target revision}" \
  --prompt 'Check the payment retry tests and report failures.' --json
rw show "$JOB" --target check --json
```

- One controller coordinates matching Project IDs across its targets. The first accepted request wins. The owning grant sees the assignment on the run. A competing request gets `ASSIGNMENT_CONFLICT` without the winner’s ID or results. Contact the job owner if you need its status.
- After a lost response retry the same request with all original values. A generation is consumed on admission, even if the run later fails or expires in the queue. A refused admission consumes neither the generation nor the request UUID.
- For an approved rerun, confirm termination and cleanup, then use exactly the next generation and a new request UUID. A running, waiting, stopping or uncertain worker blocks takeover. No time-based takeover occurs. Inspect an unknown provider outcome before resolving it.
- The assignment works with Agent and Compute CLI grants for immediate submissions, including a reserved machine, continuation or fork. It does not deduplicate machine reservations themselves. Schedules, team conversations, local Tasks dispatches and independent controllers have separate ownership. Requests without the two flags keep their existing parallel behavior.

### Schedule and automate

Generate and persist a new UUID with `rw id --json` for each new submission or mutation. Use one of `--at` (future ISO timestamp with offset) or `--cron` (five numeric fields) with `--timezone` (IANA zone). The following example creates recurring **billable** work; use it only after qualifying one run.

```sh
rw submit --target check --request-id "$SCHEDULE" --revision "$REVISION" \
  --prompt 'Run the offline smoke suite and summarize regressions' \
  --cron '0 9 * * 1-5' --timezone Europe/Zurich --json
rw schedules --target check --json
rw history "$SCHEDULE" --target check --json
rw pause "$SCHEDULE" --target check --json
```

The receipt identifies the **schedule**. Pass an occurrence's **run ID** to `wait`, `stop` and `result`. `history` lists up to 100 recent occurrences, including retained history after deletion. `pause` cancels queued occurrences, not running work. `resume` enables future charges. `update` takes a new `--request-id`, `--revision` and a changed prompt or timing; it preserves pause state. `run-now` on an unpaused schedule takes both flags and returns a `runId` without moving the next due time. `delete SCHEDULE_ID --request-id UUID` removes a paused or completed schedule, not its past work or machines.

The controller polls every 15 seconds. Busy destinations and occurrences more than five minutes late can be skipped. It does not replay a backlog after downtime or import Zana Scheduler jobs. Avoid duplicate schedules. **Revoking a CLI grant is not a stop or unschedule command.** Pause schedules, stop work and verify cleanup before revocation.

### Schedule a fresh worktree or continue an existing Thread

Use `provider: "enrolled"` for a pre-connected, non-primary execution host. Keep the controller and product server online. An operator configures two distinct destinations in `targets` if both behaviors are needed. Use real registered IDs and the private product API port:

```json
[
  { "id": "fresh-check", "provider": "enrolled", "account": "build", "project": "PROJECT_ID",
    "settings": { "host": "HOST_UUID", "agent": "codex", "port": "17880" } },
  { "id": "daily-review", "provider": "enrolled", "account": "review", "project": "PROJECT_ID",
    "settings": { "host": "HOST_UUID", "agent": "codex", "port": "17880", "targetThread": "THREAD_UUID" } }
]
```

`fresh-check` makes a new Thread and isolated worktree per occurrence. To obtain a suitable `targetThread`, use the `nativeThread` of an earlier completed, SDK-created worktree run on the same host, provider and Project. **Everyone allowed to submit to the pinned destination can prompt that Thread, including one-off runs.** Give it a dedicated history, trusted callers and only one target and controller. Do not pin personal conversations. Changing the pin changes the revision; approve and pair the new destination separately.

```sh
zcc remote-work status --target daily-review --json
zcc machine preflight --target daily-review --json
zcc automation create --target daily-review --revision "$REVIEW_REVISION" --request-id "$SCHEDULE" \
  --cron '0 7 * * 1-5' --timezone Europe/Zurich --prompt 'Compare test failures with our last review.' --json
```

Use `fresh-check` with its own revision and a new request ID to start clean instead. A pinned target requires parallelism 1 and an idle, unarchived worktree without pending interactions, review or background activity. It requests a new turn, never a steer. A visible `[remote-work:…]` prefix identifies the occurrence. No matching final user message and subsequent assistant report means no success. Do not send manual turns while scheduled work runs. Stop and live previews are disabled on this target; inspect the native Thread for an ambiguous launch rather than replaying it. This is independent of the desktop Scheduler and shared rooms.

## Work with a teammate

**Experimental, off by default.** Use a dedicated team runtime, not a personal desktop. Alice and Bob can use the same approved repository and compute pool, each from their own Zana Project. They can work independently or take turns in a shared conversation. Each turn starts a new native Thread, not a permanently running model session. Give the next agent enough instructions to continue.

| Choose before the first turn | What the next driver gets |
| --- | --- |
| `team create` (default for collaboration) | A fresh checkout and the last successful Git patch. No private home or ignored cache. |
| `team create-machine` (additional operator opt-in) | A [dedicated team filesystem](#pass-a-dedicated-team-machine-to-a-teammate), including ignored and untracked files. Use only with mutually trusted operators and no personal credentials. |

See [Share remote work and choose permissions per run](remote-team-build.md) to grant steering, answers, approval decisions or a separate parallel thread. Use [named invitations](remote-team-invites.md) instead of copying operator credentials, the [private web client](remote-team-web.md) for comments and [image recipes](remote-compute-images.md) for repeatable managed environments.

### Bind one team destination

1. Deploy the matching Connect code and apply the normal Connect migrations. Use [a shared Project](../shared-projects.md) with named accounts. An organization invitation, Project file key, CLI device key or personal operator key is not a work key. The controller operator is trusted with the database, execution account and cleanup, including results. Do not give teammates that operator key or general access to the server. Use private, port-only forwarding to the controller.
2. Select a managed native destination with a reviewed 40-character commit, `fork: "patch"`, provider-enforced lease expiry, separate checkouts, stop and artifact support. Use dedicated service credentials, no personal logins. For two simultaneous jobs set target `settings.parallelism` to `"2"` and allow two in the controller and account capacities. Budget enough lease minutes. Verify your actual provider isolation before turning on execution.
3. From the private operator status, record the exact **target revision**, not the Git SHA. Generate a unique, stable audience UUID for this controller with `node -p 'crypto.randomUUID()'`. Add this optional top-level field to the controller config. Substitute real IDs and the trusted Connect HTTPS origin, with no path or trailing slash:

```json
"team": {
  "origin": "https://account.example.org",
  "projectId": "SHARED_PROJECT_UUID",
  "audience": "CONTROLLER_UUID",
  "target": "check",
  "revision": "APPROVED_64_HEX_TARGET_REVISION",
  "dailyLimit": 4,
  "execution": false
}
```

Restart the controller. `execution: false` allows discussion and sharing, not billable turns. Set it to `true` only after verifying membership, denials, target isolation and cost controls. Execution requires a second grant from a Project manager. Changing the binding requires new grants and does not republish earlier conversations. Drain active work first. Do not reuse the audience across controllers.

### Grant access and sign in

Run these commands in a trusted human terminal, from the source checkout with Node 22. Each operation prints a Connect sign-in address. Open it yourself, verify the account and approve only your own request. No browser cookie, key or password belongs in a prompt, a URL argument or shell history. Set `ACCOUNT`, `SHARED_PROJECT`, `AUDIENCE` and `REVISION` to the corresponding binding values on each client. `ALICE`, `BOB` and `REVIEWER` are Connect account IDs, not display names.

```sh
access() {
  operation=$1; shift
  node --import tsx services/remote-compute/team-access.ts "$operation" \
    "$ACCOUNT" "$SHARED_PROJECT" "$AUDIENCE" "$REVISION" "$@"
}
access grant "$ALICE" run
access grant "$BOB" run
access grant "$REVIEWER" review
access grants
```

Only a Project manager grants or revokes. A viewer cannot receive `run`. `review` permits reading and commenting **after** the conversation owner shares with that account. `run` permits creating a conversation, and driving it only as its current driver. Both see the roster of granted people on this binding. Changing scope requires revocation followed by a new grant.

Each participant uses **their own** sign-in, client file and tunnel. `LOCAL_PROJECT` is the caller's registered Project ID, not the shared Project UUID. Choose a new absolute filename; the helper never overwrites existing credentials. The work key lasts at most eight hours, bounded by the signing session. Renew in a new file. A job's original authorization must stay valid for the job's lifetime; a later login does not extend it.

```sh
install -d -m 700 "$HOME/.config/zana-team"
export ZANA_REMOTE_CLIENT="$HOME/.config/zana-team/check.json"
access login "$LOCAL_PROJECT" check "$ZANA_REMOTE_CLIENT" 18796
rw() { node --import tsx services/remote-compute/agent.ts "$@"; }
rw team people --target check --json
rw team list --target check --json
```

For `zcc remote-work team …`, configure the plugin's private tunnel port and **CLI key** setting with the `grants` array from that file, not the entire object. Use only on a trusted client: local agents using the same key act as the same account and can spend its quota. A team key is separate from personal `status`, `submit`, `machines` and `artifact` access. `team people` returns the effective account, permissions, expiry, target revision, execution switch and daily usage. Confirm them before launching.

### Link your own Projects on two installations

Use this optional workflow with a Connect account that already has access to the shared Project. It works with the team CLI on a private deployment with the updated Connect schema. A link is a private association between your account, one installation and a local Project UUID. Only you can list your links. Link creation does not grant execution, enroll a machine, change Explorer, publish files or synchronize your checkouts.

Use the `access` function above for signed-in work sessions. For link management only the Connect origin and shared Project UUID are needed. Run these steps from an independent terminal. Set `LOCAL_PROJECT` to the UUID of the registered Project on this installation. Keep one stable `INSTALLATION` UUID per installation. You can generate one once with `node -p 'crypto.randomUUID()'` and save it in your local configuration. This UUID is a label, not proof of a device’s identity.

```sh
project_link() {
  operation=$1
  shift
  node --import tsx services/remote-compute/team-access.ts "$operation" \
    "$ACCOUNT" "$SHARED_PROJECT" "$@"
}
project_link link "$INSTALLATION" "$LOCAL_PROJECT"
project_link links
```

Save the returned `id` as `LINK`. Repeat on the second installation with its own installation UUID. Retrying the same link returns the existing ID. Each participant can keep 32 links per shared Project. A local Project on a given installation can point to only one shared Project at a time.

After the manager issues a review or run grant, use this command on each installation. Replace `check` and the port with your paired target and tunnel. Choose a new file in the private directory created above.

```sh
access login-linked "$LINK" "$LOCAL_PROJECT" check "$HOME/.config/zana-team/linked.json" 18796
export ZANA_REMOTE_CLIENT="$HOME/.config/zana-team/linked.json"
rw team people --target check --json
rw team list --target check --json
```

Signing in again for that link and grant replaces its prior work key. To remove one checkout use `project_link unlink "$LINK"`. Connect invalidates the linked work keys on the next authorization check. Other links, ordinary login keys and the publisher’s original Assets binding stay intact. Unlinking cannot stop an already running process or erase copies of files. Stop work separately if needed. Losing Project access removes the participant links and work grants. If you rejoin, create fresh links.

### Example: fix a test and pass it to Bob

Use `rw id --json` to generate and **save** a distinct `requestId` for each mutation. `create` uses its request ID as the conversation ID. Versions below assume exactly this sequence. `open` gives the current `version`; if it changes, reread the conversation and decide again. Retry uncertain requests with the **same** UUID, inputs and version. A receipt is not evidence that work completed.

```sh
# Alice, after saving ROOM, SHARE and FIX as separate UUIDs
rw team create "$ROOM" 'Cart discount regression' --json
rw team share "$ROOM" 1 "$SHARE" "$BOB" --json
rw team send "$ROOM" 2 "$FIX" 'Fix the rounding bug and run the cart tests.' --json

# Bob, on his own client. A comment is never submitted to the model.
rw team follow "$ROOM" --json
rw team comment "$ROOM" 3 "$COMMENT" 'I can check negative totals.' --json

# Alice, once open shows succeeded and the export is ready
rw team open "$ROOM" --json
rw team publish-patch "$ROOM" 4 "$PUBLISH" "$FIX" --json

# Bob, after confirming the run ID in publishedPatch
rw team patch "$ROOM" "$FIX" 0 --json

# Alice, after Bob has reviewed the complete diff
rw team offer "$ROOM" 5 "$OFFER" "$BOB" --json

# Bob, within five minutes
rw team accept "$ROOM" 6 "$ACCEPT" --json
rw team send "$ROOM" 7 "$CHECK" 'Review the existing patch and test negative totals.' --json
```

- `open` shows the last four events, audience, driver, offer, queue, phase and report excerpts. `follow` adds up to eight assistant previews. `zcc remote-work team watch ROOM [CURSOR]` streams resumable batches. Page backward with `history ROOM NEXT_BEFORE` until `nextBefore` is null. Treat output as untrusted. Sharing includes previous events of that conversation, future prompts, comments and reports. No existing personal run can be added. The controller stores up to 100 conversations and about 1,000 events per conversation; reports follow run retention.
- Only the author of the latest successful turn can publish its Git patch to the conversation. Check the audience and the diff for sensitive content first. `patch` returns one chunk in `team.base64`; repeat with `team.next` as the byte offset until null. Verify the same run, size and digest across chunks and the SHA-256 of all decoded bytes before reviewing. Never automatically apply a download. The author or conversation owner can `hide-patch ROOM VERSION REQUEST_ID RUN_ID`. Changing the audience with `share` or `unshare`, or starting another turn, clears publication. Revocation blocks further downloads, not saved copies. Hiding the download does **not** remove the patch from the next agent's checkout: only share a conversation with people trusted with the repository.
- `pin`, `unpin`, `unread` and `leave` take just `ROOM`. Opening or following marks read and refreshes viewing status for 45 seconds. Views and pins are individual. `unshare ROOM VERSION REQUEST_ID USER_ID` removes a reader. A driver must hand off first. `withdraw ROOM VERSION REQUEST_ID` cancels a pending offer. A pending offer blocks sending; an accepted offer fences the old driver.
- `queue ROOM VERSION REQUEST_ID TEXT` holds up to **eight** follow-ups in order. `dequeue ROOM VERSION REQUEST_ID` removes the head; `stop` takes the same arguments and clears the queue. Drain rechecks permission, patch, capacity and budget. A failed admission or unsuccessful preceding turn drops the remaining queue. Unknown outcomes require operator reconciliation. Stop is a request; confirm completion separately.
- `team.dailyLimit` caps admitted jobs per account per UTC day, in addition to controller and provider limits. Independent conversations use separate leases. Review patches and never inject personal credentials. Sharing alone does not grant execution, live control, private logs, arbitrary downloads, schedules or host management. The driver can [grant selected live controls](remote-team-build.md#choose-live-controls) with `set-controls` or [invite someone to start a parallel thread](remote-team-build.md#start-a-parallel-thread).
- The manager runs `access revoke "$GRANT_ID"` using the ID from `access grants`. Removing the last Project access or losing the required role also invalidates delegation. Regranting creates a new identity for conversation membership; it does not resurrect old links. If a driver is removed, work is quarantined rather than silently reassigned. The controller rejects unauthorized reads and rechecks jobs on its polling cycle. Failed authorization blocks dispatch and requests cancellation of active work. An offline provider can still consume its remaining lease. Confirm stop, release snapshots and reconcile unknown work through the private operator console. Freeze, drain or dequeue before migration; protect the database and backups as sensitive team data.

Before enabling parallel peers, drain older peers and deploy matching controller, product and host builds (host protocol 55). Keep their clocks synchronized. Each managed peer has its own renewable deadline, separate from the machine lease. See [peer expiry and recovery](remote-team-build.md#stop-revoke-and-recover) for outage behavior and cleanup.

### Pass a dedicated team machine to a teammate

Use this for expensive builds where Bob needs Alice's generated dependencies, not just her code. The machine belongs to a new conversation from the start. There is no way to upgrade a patch conversation or attach a personal snapshot. The controller restores a filesystem on a new lease with the same registered host, Project and checkout. It does **not** transfer a running process, shell, model memory or physical VM. One driver at a time can submit work. Treat every driver as able to read or change **all** persisted files and influence later commands, including through caches or startup scripts. Keep secrets and personal accounts off the machine. Do not share across trust boundaries.

1. Before issuing grants, configure a dedicated managed destination with `reuse: "checkout"` in addition to `fork: "patch"`. A target settings change changes its revision; drain work and use the new revision for both sides. The provider must support snapshot restore, report expiry and enforce lease limits.
2. The manager issues `run` grants as above. The controller operator verifies the list from `access grants` and adds `"machineGrants": ["ALICE_GRANT_UUID", "BOB_GRANT_UUID"]` inside `team` with `execution: true`. Use **grant IDs**, not user IDs or keys. Restart the controller. The list defaults to empty; revoking and regranting requires approving the new ID. This delegates control to callers of the user's CLI, including local agents using that key. Only enable it on trusted clients.
3. Each participant checks `rw team people --json` for `machineAccess` and `execution`. `share` authorizes conversation review, status, comments and explicitly published diffs, not machine control. A `review` grant cannot drive a run even if its grant ID is on the list. The owner manages the audience. Only the current approved driver can offer control, run jobs or request permanent retirement. An accepted transfer includes that retirement right.

Use separate saved UUIDs for each mutation. The example assumes no other edits; always use the latest version from `open`. `MACHINE` is the conversation ID; `BUILD` and `VERIFY` are run IDs. Use the same `rw` helper and each participant's own authenticated client.

```sh
# Alice: creation and sharing alone allocate nothing.
rw team create-machine "$MACHINE" 'Linux integration build' --json
rw team share "$MACHINE" 1 "$SHARE" "$BOB" --json
rw team run-machine "$MACHINE" 2 "$BUILD" 'Build dependencies and run integration tests.' --json
rw team open "$MACHINE" --json

# Alice: wait for phase succeeded, machine.state paused and resumable true.
rw team offer-machine "$MACHINE" 3 "$OFFER" "$BOB" --json

# Bob: inspect the owner, driver and expiry. Accept within five minutes.
rw team machines --json
rw team open "$MACHINE" --json
rw team accept-machine "$MACHINE" 4 "$ACCEPT" --json
rw team run-machine "$MACHINE" 5 "$VERIFY" 'Reuse the build cache and rerun the failed test.' --json
rw team open "$MACHINE" --json
```

`run-machine` is billable, including restores. `queue-machine MACHINE VERSION REQUEST_ID TEXT` adds one of up to eight follow-ups, not an extra active lease. The usual `dequeue`, `stop` and `withdraw` commands apply. Ordinary `offer`, `accept`, `send` and `queue` are rejected for machines. `machines` reports last known state without waking the provider. Expiry, revoked access, failed restore and unknown outcomes never silently launch a clean replacement. If the driver loses access, ask the private operator to reconcile and clean up. With `warmMinutes` enabled wait for suspension before handoff or retirement.

**Permanent retirement:** preserve the results first. After the last turn is terminal and the machine is paused, verify `machine.run` from `open`. To retire it, the current driver calls `rw team release-machine "$MACHINE" 6 "$RETIRE" "$VERIFY" --json` using the current version and that exact run ID. This closes the machine to new jobs and durably requests deletion. Poll `team machines` for `released`; `retired: true` alone is not confirmation. History remains. If cleanup is unknown, use the private operator console and provider inventory rather than resubmitting the job.

## Prepare the server and image

Use a dedicated, trusted installation for one trust domain. Keep the controller and a separate, always-on Zana product server running on the same machine, accessible to each other over loopback. Your laptop can disconnect only if those services and their Connect route stay online independently. The controller does not start Zana, configure Connect or install agent providers.

1. **Zana server:** Use an approved build with native Thread providers, Connect machine enrollment and matching host artifacts. Configure its persistent Connect identity and verify the relay and account service independently. From the controller host check the following read-only endpoints, substituting the actual product port:

   ```sh
   curl -fsS http://127.0.0.1:17880/api/v1/system/instance
   curl -fsS http://127.0.0.1:17880/install/version
   curl -fsSI http://127.0.0.1:17880/install/zcc-host.tgz
   ```

   Require `connectMachines: true`, a protocol version and an available host bundle with a positive `Content-Length` no larger than 32 MiB. The flag reflects configuration, not relay reachability. `relayHost` must be the exact lowercase hostname of this server's issued HTTPS Connect URL, **not** the account service, a URL with a scheme, a port or a path.
2. **Modal:** Provision an existing app, a trusted `im-…` base image and a named model Secret in the account accessible to the controller. Set spend limits and alerts for compute, image storage and the model. The controller does not build the image or create the app or Secret.
3. **Image:** Use Linux with Node 22, Git including `credential-cache`, tar/gzip, Bash, CA certificates, a writable home, `/proc` and a writable tmpfs at `/dev/shm`. Leave `/dev/shm/zana-remote-host`, the destination checkout and daemon port `38888` free. Install the chosen agent CLI and all offline build/test dependencies in advance. Do not bake in credentials, daemon state, personal profiles or an existing checkout. Verify noninteractive agent startup and certificate trust under the actual policy.
4. **Model access:** For `claude-code`, the named Modal Secret must have `ANTHROPIC_API_KEY`; for `codex`, `OPENAI_API_KEY`. Use a dedicated, limited key. `modelSecret` is the **name**, never the key. The transport requests HTTPS header substitution on `api.anthropic.com` or `api.openai.com` with TLS decryption enabled. The image receives placeholder values, including `CODEX_API_KEY` for Codex. TLS routes also allow `github.com` and `relayHost`; the policy blocks other destinations. Do not assume package registries, arbitrary APIs, interactive login, Git LFS or submodules will work. Verify support with your account and CLI version before use.

### What bootstrap grants

On a fresh allocation, the controller requests a shallow HTTPS Git fetch into `~/zana-projects/OWNER/REPO`. No recursive submodules or automatic push. For private source, a separate read-only GitHub token travels to the machine over stdin for a temporary, path-scoped Git credential cache. The helper requests cache shutdown after fetch. Resume validates the existing checkout rather than fetching with the token again.

The controller copies the host bundle from the trusted local product server, verifies the transferred digest and checks protocol compatibility. It requests a short-lived Connect code, verifies the server URL and redeems the code at the account service. It sends the machine-specific grant to the daemon bootstrap over stdin, not the operator key or Modal credentials. The daemon uses private tmpfs state, joins as a non-primary execution host and must connect before the controller registers the Project. A fresh enrollment is required on restore. The short enrollment window is **not** a lifetime limit on the resulting machine identity.

The target server launches a native `claude-code` or `codex` Thread in the dedicated checkout, not a second worktree. The request/run UUID identifies the Thread. A Compute CLI grant can also see `run.binding` when available: `hostId`, `projectId` and lease or snapshot expiry. Do not add unrelated Projects, terminals, schedules or agents to this host. Treat the image, repository, agent, hooks and daemon as mutually trusted: same-user code can read machine files and use allowed network routes. A placeholder key and a tmpfs are not a security boundary.

## Install and configure the controller

Use a dedicated Unix service account, not a Zana agent session. Never run repository jobs under this account. Prepare a trusted checkout with the repository's pinned Node 22 and pnpm. Run from the repository root. Only Modal destinations need the last three commands. Install the reviewed Modal SDK **separately**; the loader checks the exact version in `.tmp/modal-adapter/node_modules/modal`, not the workspace dependency tree.

```sh
pnpm install --frozen-lockfile --ignore-scripts
node scripts/ensure-better-sqlite3.mjs
mkdir -p .tmp/modal-adapter
npm install --prefix .tmp/modal-adapter --ignore-scripts --save-exact modal@0.12.0
node --import tsx services/remote-compute/modal-sdk.smoke.mjs
```

Keep the prepared checkout read-only to the service where possible. Store controller state on encrypted local storage **outside all Projects**. Have an administrator provision `/var/lib/zana-remote` for the service user with mode `0700`. As that user, generate the operator key once on a fresh installation:

```sh
umask 077
STATE=/var/lib/zana-remote
(set -C; openssl rand -hex 32 > "$STATE/operator.key")
```

Use canonical absolute paths, no symlinks, and single-link regular files owned by the service user with mode `0600`. Provision these files securely; never put real keys in prompts, command arguments, the checkout or target settings.

| File in the state directory | Contents |
| --- | --- |
| `operator.key` | 64 lowercase hex characters. Full console access; never give this to a client. |
| `account-cloud.key` | Strict JSON `{"tokenId":"REPLACE_ID","tokenSecret":"REPLACE_SECRET"}` for the Modal account named `cloud`. |
| `account-source.key` | Raw, separate GitHub token scoped to read only the required repository. Omit this file and `sourceAccount` for public source. |
| `config.json` | Controller settings and explicit destination bindings, as below. |
| `worker.db` | Created by the service. Protect it and backups like credentials: prompts, results, machine references and artifacts are sensitive. |

### Example destination

Replace the example app, image, relay, repository and secret name. Set `ref` to a real commit reachable by the source account. The outer `project` is the client's Project scope; use the exact registered client Project ID for the plugin. This is distinct from the execution Project registered during bootstrap. The outer `port` serves the private controller; `settings.port` points to the Zana server. **All values inside `settings` are strings.**

```json
{
  "port": 18796,
  "capacity": 1,
  "dailyLimit": 4,
  "accountLimits": [
    { "account": "cloud", "capacity": 1, "dailyLimit": 4, "dailyLeaseMinutes": 120 }
  ],
  "targets": [{
    "id": "check",
    "project": "app",
    "provider": "modal",
    "account": "cloud",
    "settings": {
      "port": "17880",
      "relayHost": "build.example.org",
      "appName": "zana-checks",
      "image": "im-REPLACE",
      "size": "small",
      "minutes": "30",
      "snapshotDays": "2",
      "repository": "example/app",
      "ref": "0123456789abcdef0123456789abcdef01234567",
      "sourceAccount": "source",
      "agent": "claude-code",
      "modelSecret": "zana-review-model",
      "permissionMode": "accept-edits",
      "parallelism": "1",
      "reuse": "checkout",
      "fork": "patch"
    }
  }]
}
```

- `size` requests CPU and memory limits: `micro` 0.5 CPU/1024 MiB, `small` (default) 1/2048, `medium` 2/4096, `large` 4/8192, `xl` 8/16384. `minutes` is 10–1440 per allocation. `snapshotDays` is 1–30, default 7. `parallelism` is 1–8, default 1. Set optional `model` and `reasoningLevel` only if supported by your chosen provider. `permissionMode` defaults to `accept-edits`; review the implications before choosing `auto`.
- Global `capacity` and optional per-account `capacity` limit simultaneous work. `dailyLimit` counts attempts per UTC day, not successes. Use one account name per billing account. An account limit of `0` for `dailyLimit` blocks new launches and resumes, not observation or cleanup. `dailyLeaseMinutes` reserves the full lease up front, even for early exits. Four 30-minute leases exhaust this example. A reservation, restore or failed preparation can cost money. **None of these limits caps dollars, model tokens, storage or network charges.**
- Omit `reuse` and `fork` to disable both forms of reuse. A pinned 40-character lowercase commit SHA is required for `fork: "patch"` and recommended for cumulative exports. Branch names can move. Changes to destination configuration or provider identity can invalidate grants and access to old resources. Drain and release before changing bindings.

Optional console integrations use separate controller credentials, not `modelSecret`. A top-level `planner` object with `account` and `model` enables paid Anthropic draft planning and report comparison. Review what you send: the objective and destination IDs or selected report excerpts leave the controller. `slackAccount` names an account file containing an incoming webhook URL; opted-in jobs send the receipt ID and outcome, not the prompt or result. Delivery is best-effort.

Start exactly one controller as the service user:

```sh
node --import tsx services/remote-compute/main.ts /var/lib/zana-remote
```

Adapt `services/remote-compute/zana-remote.service` for unattended use, including paths, service user and Node binary. Existing approved schedules can run on startup. Do not run two replicas against the same state. Keep both APIs private. On the client, forward **only the controller port** over a trusted tunnel, for example:

```sh
ssh -N -L 127.0.0.1:18796:127.0.0.1:18796 your-controller-host
```

## Register another backend

Choose a `RemoteSandboxBackend` for machines that run native Zana Threads, or a `RemoteProviderRegistration` for an external task API that manages its own jobs. Both contracts come from `@zana-ai/zcc-plugin-sdk`. They share one registry and one ID namespace. The controller rejects unknown providers, duplicate IDs and unsupported versions. It never falls back to another account or vendor.

The operator installs reviewed code in a trusted service entry point, **not** a Project, plugin manifest, prompt or `config.json` module path. Backends run in the controller process with its privileges. The scoped credential callback is not a security sandbox. For example, in an operator-owned entry point alongside `main.ts`, import your adapter and call:

```ts
import { start } from './main.js';
import { privateCloud } from './private-cloud.js';

try {
  start(process.argv[2], { sandboxes: [privateCloud] });
} catch {
  console.error('Remote work startup refused');
  process.exitCode = 1;
}
```

Run that file **instead of** `main.ts`, with the same state directory and service account. To register a task-only provider, pass `tasks: [myTaskProvider]` alongside `sandboxes`. `privateCloud` and `myTaskProvider` are illustrative, not bundled providers. No existing Modal configuration or database conversion is needed.

1. Give the backend `version: 1` and a stable `id`, for example `private-cloud`. Add a **new** destination with `provider: "private-cloud"`, a fresh target ID, the correct billing account and its own limits. Keep the original target available until its jobs and snapshots are retired. Do not move snapshots between vendors.
2. Implement `configure({ agent, image, relayHost, settings, credential })`. Validate the image, supported agents and every vendor-specific setting; reject unknown keys. Shared settings (checkout, source account, agent options, relay, lease, reuse and hooks) are already parsed and removed from `settings`. Only call `credential()` if needed; it reads the bound compute account, not the Git token. For a structured secret, return `credentialParts` so Zana can reject reuse as the source credential. Never log values or put them in resource IDs.
3. Return a stable non-secret `accountIdentity` scoped to the tenant and resource namespace, positive `capacity: { cpu, memoryMiB }`, a pure `accepts(kind, reference)` validator and a `MachineTransport`. References are private, bounded strings, not executable commands or paths. Validate both `machine` and `snapshot` formats and enforce ownership at the vendor API. Changes in identity, configuration or capacity invalidate prior approvals.
4. Implement a read-only `preflight`, bounded `exec` and `write`, and idempotent `create`, `find`, `inspect`, `snapshot`, `terminate` and `deleteSnapshot`. Honor abort signals, lease duration and snapshot TTL. Use the supplied allocation key for create and restore. `find` must never allocate; reject ambiguous matches. Return `missing` only for confirmed absence, not timeouts or permission errors. If snapshots are not launchable images, implement `restore({ key, snapshot, cpu, memoryMiB, minutes }, signal)`; otherwise Zana passes the snapshot to `create` as `image`. Use `close()` to release cached clients, not to terminate machines.
5. Zana journals allocation before bootstrap, verifies the host and Project on restore, and owns scheduling, quotas, checkout, export and cleanup. The default bootstrap still requires a compatible Linux image, GitHub source and an approved Connect relay. Enforce egress and model-secret isolation in the backend; Modal's network policy does not transfer to another vendor.
6. See `services/remote-compute/providers.test.ts` for a minimal registration and `services/remote-compute/managed.test.ts` for lifecycle and recovery tests. Qualify real compute separately. Pair a new grant, run `zcc machine providers --json` and `zcc machine preflight --target <new-id> --json`, then use the same submission commands with the new target and revision.

## Pair a CLI client

Open `http://127.0.0.1:18796` through the tunnel. Connect with the operator key, select `check`, then open **Desktop access**. Name the client, choose a short lifetime (1–720 hours), select a role and click **Create device key**. Store the one-time `rw1.` value securely, hide it and lock the console.

| Role | Authority |
| --- | --- |
| Monitor | Destination-wide status, no submissions or results. |
| Agent CLI | Submit and schedule billable work without another confirmation; manage and read results for jobs sharing this grant. |
| Compute CLI | Agent CLI plus reservations, owned machine controls, enabled continuations/forks and saved patch/log downloads. No machine deletion. |
| Desktop operator | Destination-wide desktop operations. Not a CLI credential. |

For a headless client create a separate `0700` directory outside Projects and a `0600` client-owned `client.json` with no symlinks or hard links. Use the local tunnel port. Replace the placeholder with the full grant, not the operator key:

```json
{"project":"app","port":18796,"secret":"rw1.REPLACE_WITH_64_LOWERCASE_HEX_CHARACTERS"}
```

For multiple destinations on one controller and Project, replace `secret` with `"grants":[{"target":"check","secret":"rw1.…"}]` (up to eight distinct targets and keys). Separate unrelated callers by OS account and grant. A replacement key does not inherit the old grant's work. Use **Desktop access → Revoke** to revoke a key; restarting or rotating the operator key does not revoke device keys.

For the optional plugin, build `pnpm --filter @zcc-ext/remote-work build` and install `plugins/remote-work` from its folder in **Plugins** where allowed. Set **Private tunnel port** and the secret **CLI key** or JSON array of target/secret pairs. Run `zcc remote-work` in the paired Project. The panel uses a separate **Device key** (Monitor or Desktop operator) and can send best-effort Project Inbox updates. The controller runs without this plugin.

For collaboration in the desktop app, [share from Zana Desktop](remote-team-build.md#share-from-zana-desktop) using your own private team client file. Use a matching plugin and controller build so the controller can verify the exact grants approved in the desktop. A team-only connection requires no personal device pairing. The Project tab and thread panel share the same room history and enforce the same controller permissions.

## Collect work and manage compute

### Exports and hooks

In the last two minutes of a managed lease the controller tries to save a recovery patch on a poll. A Compute CLI client may retrieve it even while the job is running or its outcome is unknown. A `recoveryPatchAt` timestamp marks this **partial** export: files may still have been changing. It cannot seed a fork. The final patch replaces it only on a successful export. If the controller is offline or the machine disappears early, there may be no patch. The controller does not extend a lease or resubmit work automatically.

Check `run.artifacts` after completion. With Compute CLI, read `rw artifact "$JOB" patch --target check --json` or substitute `log`. For each chunk verify `id`, `kind`, `offset`, total `size` and `sha256`. Decode `base64`, append the bytes in order, repeat with `--offset NEXT` until `next` is `null`, then verify the concatenated size and SHA-256. Each chunk is at most 96 KiB. Reads use saved data, not a new lease.

Exports are limited to 2,000,000 bytes each. `log` is the final assistant excerpt, **not** a terminal transcript. The binary Git patch includes working-tree changes and non-ignored untracked files. With a pinned commit it also includes changes committed by the agent; otherwise it compares against current `HEAD` and can omit commits. It does not preserve commit history. The console may offer a static root `index.html` preview, not a live server. Treat all output as untrusted. Inspect incomplete exports before deletion; a successful run alone does not guarantee a saved patch.

Optional `setupSha256` and `teardownSha256` settings are lowercase SHA-256 digests of reviewed, committed `.zana-remote-setup.sh` and `.zana-remote-teardown.sh` bytes. For example, after verifying the file exists, hash `git show HEAD:.zana-remote-setup.sh | shasum -a 256`. At each invocation the helper reads a tracked regular blob from `HEAD`, rejects links, mismatches and files over 64 KiB, then feeds only verified bytes to Bash with a private temporary home, restricted environment, suppressed output and a 30-second timeout. Setup follows any checkpoint application and precedes submission. Teardown runs on an observed terminal outcome before export; a changed committed hook can fail verification. Hooks may run again on reuse. Make them idempotent. Pins do not cover dependencies or other checkout files. Never rely on teardown for billing or credential cleanup.

### Reserve, continue or fork

Ordinary `submit` needs no reservation. For an approved Compute CLI test, save distinct UUIDs for `LEASE` and `TASK` first:

```sh
rw reserve --target check --request-id "$LEASE" --revision "$REVISION" --json
rw wait "$LEASE" --target check --timeout 90 --json
rw machines --target check --json
```

Only attach after `phase: available` and `machine: ready`, before `reserveUntil`. The assignment window is at most five minutes and includes provisioning time. This is already a billable machine.

```sh
rw submit --target check --machine "$LEASE" --request-id "$TASK" --revision "$REVISION" \
  --prompt 'Check the build and report the result' --json
rw show "$TASK" --target check --json
```

The new run owns the machine. For an **unused** reservation, `machine suspend LEASE_ID` ends the reservation and attempts to save it. `machine resume LEASE_ID` can renew a cancelled, unattached reservation with a valid paused snapshot under a **new billable lease**. Check `show` again before attaching. This does not resume an agent process.

For another job use the same Compute CLI grant, destination and revision, a new request UUID, and **one** of these mutually exclusive submission options. Do not combine them with scheduling or `--machine`.

| Option | Required state and outcome |
| --- | --- |
| `--continue-from RUN_ID` | `reuse: "checkout"`, `persistentCheckout: true`, successful non-scheduled task, paused machine and unexpired snapshot. Transfers ownership to the new run, restores the checkout on new compute and starts a **new Thread**. Follow the newest owner. |
| `--fork-from RUN_ID` | `fork: "patch"`, `checkpointFork: true` and a successful task with a retained, checksum-verified patch. Starts a fresh checkout at the pinned ref and applies the patch before setup. No original machine is needed. Review the patch first. Each fork uses its own lease and target slot. |

`reuse: "schedule"` instead allows later occurrences of that schedule to restore its previous paused filesystem. Prior changes and untracked data may persist. `reuse: "never"` (default) starts fresh; it does **not** disable snapshot cleanup. Do not stack cumulative patches from successive runs.

### Pause, release and recover

1. After observing completion, the worker attempts exports and suspension. It checks for an idle host, stops the daemon, removes its tmpfs state, requests a Modal **filesystem** snapshot and terminates the running machine. Active Threads, terminals, incomplete workload data or uncertain shutdown can block this. A stopped or expired lease is not proof that a snapshot exists.
2. `paused` is a saved filesystem, not memory, a running process, an open connection or a backup. Treat snapshots as sensitive, including ignored files and caches. TTL, deletion or provider failure can prevent restore. Restore needs the original disconnected host, Project and checkout path, a working server and fresh enrollment. It starts another paid allocation. Zana retains the previous snapshot reference through restore and prunes it after saving its replacement and terminating the lease. Failed deletions are retried. Unconfirmed snapshots may remain until expiry; check provider inventory and charges.
3. **Export before release.** In the private operator console, find the latest owner under **Run history**. For a finished, paused machine choose **Delete machine** and confirm. Release checks ownership, disconnection and absence of other work, retires the Connect host and deletes the tracked private snapshot, not the base image. Confirm `released` and verify both Modal and Connect. CLI `delete` is for schedules only. Deleting compute does not erase saved controller artifacts or history. Retained machines count toward the 256-run retention limit; completed history and artifacts are pruned, so store reviewed exports separately.
4. On `unknown` or pending cleanup, preserve the original binding and credentials. Check the native Thread, host, Modal allocation and snapshots. Allow scheduled cleanup retries (15 seconds, one minute, five minutes) to finish. Then use `rw machine reconcile "$JOB" --target check --json` or **Reconcile**. Check for partial enrollments and orphaned images after failed bootstrap or snapshot requests. Use **Resolve manually** only after independently confirming no task is running and accounting for the machine. Never launch a replacement to test whether a previous request worked.

### Move controller state

**Freeze admission** before migration. Stop or drain work, release machines, then stop the controller and disable automatic restart. `node --import tsx services/remote-compute/migrate.ts export /var/lib/zana-remote /private/archive` writes controller state to a fresh private archive directory. Protect the archive and verify the printed digest independently. Restore only into a new private directory with `node --import tsx services/remote-compute/migrate.ts restore /var/lib/zana-remote /private/archive SHA256`. Provision configuration and keys separately, re-pair clients, and resume only one controller. The archive excludes device grants and cannot migrate the Zana server, Connect identity, machines or snapshots.

## Test and qualify the deployment

Run offline checks from the source checkout after installation. The SDK smoke uses the pinned SDK with intercepted RPCs, not a live account. The Git tests use local repositories. The optional browser and built-app tests need their normal Playwright and isolated build prerequisites.

```sh
pnpm exec tsc -p services/remote-compute/tsconfig.json
pnpm exec tsc -p plugins/remote-work/tsconfig.json
pnpm exec vitest run services/remote-compute plugins/remote-work
node --import tsx services/remote-compute/modal-sdk.smoke.mjs
node --import tsx services/remote-compute/console.browser.mjs
node --import tsx services/remote-compute/team-page.browser.mjs
node --import tsx services/remote-compute/modal-live.offline.mjs
pnpm test:e2e -- e2e/remote-work.spec.ts
```

For a separate **paid transport-only** check, provide `ZANA_MODAL_LIVE_TOKEN_ID`, `ZANA_MODAL_LIVE_TOKEN_SECRET`, `ZANA_MODAL_LIVE_APP` and `ZANA_MODAL_LIVE_IMAGE` through the operator's secret manager. After reviewing charges, explicitly run `node --import tsx services/remote-compute/modal-live.mjs --confirm-paid-modal`. It uses two sequential three-minute leases (0.5 CPU, 1 GiB each), a synthetic file and `/bin/cat` on a disposable Linux image. It checks snapshot restore and attempts cleanup. No model or repository is used. Verify provider inventory after errors or interruption.

**Live qualification is separate and billable.** With operator approval, use a disposable repository, isolated credentials and a small budget. Verify private fetch, daemon protocol, relay enrollment, actual model authentication and blocked egress. Confirm the Thread appears on the intended non-primary host. Exercise waiting, stop, patch recovery including an agent commit, snapshot/restore, expiration, failed cleanup and explicit release. Check provider inventory and billing, and verify the Connect machine is retired. Test a controller restart, a disconnected client, a scheduled run with the laptop off and a fenced restore before considering unattended use. No offline check establishes those outcomes.
