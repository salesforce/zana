# Run a task with a worker

Open a task in a tracker linked to a Zana project. Put the objective, steps, constraints, expected output and acceptance checks in the description. Review the title and description for sensitive material. Open **Run settings** below the title. Under **Run with worker**, check the plugin, approved files and GitHub access before launching. For foreground workers, keep Zana and any required desktop running.

| Delivery | Who writes to GitHub | Returned evidence |
| --- | --- | --- |
| Result only | Nobody | Checked diff with base commit, report or no-change summary |
| Host publication | The local plugin | Verified PR link when code changes |
| Worker publication | The remote worker | Verified PR link when code changes |

Tasks uses a plugin's declared capability and checks the shape of the result. The plugin owns its permissions, isolation, verification and GitHub account. Only use trusted plugins. Tasks never supplies credentials. The worker receives the task title and description, a project reference, the task key and identifiers for this execution. Comments, attachments and thread history stay out of that request. A worker can include files already approved in its own settings.

## Queue tasks on a machine

A background worker runs on the enrolled machine linked to the Project. The machine needs its own runtime, repository access and credentials. Choose a machine that stays powered on and has persistent storage. Losing your laptop connection is fine after the remote save. Shutting down the machine interrupts work.

1. Open **Tasks**, select a linked Project and switch to **List**. Choose **Queue tasks**. Select a result-only background worker and review its machine, repository and scope.
2. Check independent Todo or Backlog tasks that have descriptions and no earlier worker run. The selected tasks go in displayed order. Open task details to retry an earlier run or submit just one task.
3. Wait for confirmation that every selected task was saved on the machine. An unconfirmed task might already be running. Check its details before sending any new work.
4. Close the laptop. The worker processes one job at a time across its Projects on that machine. Each job uses its own input and checkout. Later jobs do not include earlier patches.
5. Reopen Zana. **Active** shows queued and running tasks. Task details show the last known state during a disconnect. A verified current result moves to **In review**. An earlier revision stays attached for inspection without overwriting newer edits.

**Cancel run** requests a stop on the original machine. Wait for confirmation. An interrupted mutation requires inspection before retrying. If the queue pauses, check the worker setup and confirm any prior processes have stopped, then open a pending task and choose **Resume machine queue**. Use the original machine and Project. A worker restart requires an authorized Project call to reopen the saved queue. The machine retains the most recent 100 finished jobs per worker plugin. Reconnect to collect results before that history rolls over. Removing the plugin or deleting its data can remove saved results.

## Find work and review results

In **List** or **Board**, choose **All workers** to filter by the worker that last ran each task. The counters include matching tasks beyond the first page. Select **Active** for queued and running work, **Results** for completed work, or **Blocked** or **Cancelled** to investigate a stopped run. Select the same filter again to turn it off. Projects with no worker runs keep the ordinary task view.

Use **Find a task** on the board to search by key, title or description. Filtered boards hide empty columns. Clear the search and worker filters before dragging cards to reorder them.

Open a task to review the latest run below its title. Choose **Verification** for changed files and the check status reported by the worker. **View patch** opens the diff with added and removed line counts. Use **Show changed file** to focus on one file. **Copy full patch** still copies every file. An **Earlier result** belongs to an older task revision. Recheck it against the current requirements before use.

## Run background jobs from the CLI

With Tasks enabled, use `zcc jobs --help` or `zcc tasks jobs --help`. Start with a task linked to the remote Project. Pick an enabled worker and check its destination and scope. The example uses the executor and version from discovery.

```sh
zcc jobs workers --task UT-42 --json
zcc jobs submit --task UT-42 --task UT-43 --worker cloud/labs --worker-version 1 --json
zcc jobs list --active --json
zcc jobs status "$RUN_ID" --json
zcc jobs results "$RUN_ID" --json
```

Submit one to ten independent tasks from a single Project. Only result-only background workers qualify. A short worker name works when unique. One task returns a single receipt. A batch returns an array in submission order. Keep each `runId`. Before closing the laptop, check that every job has `confirmed: true` and the expected remote `destination`. The machine must stay on.

A batch stops on an error or uncertain acknowledgment. Earlier jobs may already be running. Inspect `zcc jobs list` and each saved run before sending more work. Status is the last observation from Tasks. An offline worker may still be running. Use `results` for the full evidence, and review the `stale` flag before relying on it. The list shows the latest run per task, up to 50 by default. Use `--limit 1` through `--limit 100` to adjust it. A later attempt replaces the previous run ID. A thread sees its linked Project. A standalone shell without a Project can list all linked jobs and needs `--task KEY` for discovery.

Use `zcc jobs cancel "$RUN_ID"` to request a stop and check status for confirmation. After checking for interrupted processes, `zcc jobs resume "$RUN_ID"` on a paused job releases the machine queue, including other pending jobs. Use `submit --retry` only when you intend to start a fresh attempt after completion.

New agent threads with the Tasks skills enabled can use the **background-jobs** skill. Try asking “Queue UT-42 and UT-43 on the remote machine and tell me when both are saved.” The agent can use the same commands and return the machine name and run IDs.

## Other worker commands

Use the executor ID and version printed by the first command. The example assumes version 1. For cancellation, supply the run ID returned by dispatch. The example assumes a plugin offering a compute-only worker called `cloud/labs`.

```sh
zcc tasks workers UT-42 --json
zcc tasks dispatch UT-42 --executor cloud/labs --worker-version 1 --json
zcc tasks result UT-42 --json
zcc tasks cancel-run UT-42 --run-id "$RUN_ID"
```

Dispatch returns the run ID. A changed worker version or cancellation for an older run is rejected. Inspect the current permissions or run before continuing. A duplicate for the same task content and worker reuses the current run. Only one worker run per task can be active. Explicitly use **Run again** or add `--retry` to start another run after completion. Check the provider first if a previous attempt might still be running. Cancellation is a request and can arrive too late to stop publication. Preset dispatch remains available separately through `--preset`.

Tasks keeps the latest result on the task and writes a summary comment. Success moves the task to **In review**. A blocker or cancellation returns it to **To do**. When content or task status changes during execution, the older result leaves that edit intact. A worker unable to continue should return a blocker without asking questions. Check the run ID, stale flag, base commit and verification before using any patch. Reports alone do not certify tests.

When the CLI receives an originating thread in the linked project, Tasks attempts to queue one completion turn there. This costs a model turn. A failed or interrupted send can appear as **Thread delivery unconfirmed**. Retrieve the saved result from Tasks. Panel runs require no agent or Squad.

## Plugin integration

Use the existing cross-plugin service API. Publish the methods below with `api.services.provide`. Announce the plugin ID with `await api.services.use('tasks').registerTaskWorker(api.pluginId)` once Tasks is available. Refresh the announcement periodically to survive Tasks reloads and dispose of the timer with the plugin. Only the selected provider gets the task. Capability discovery receives just the linked project ID.

- `taskExecutors(projectId)` returns an array of `{id, name, enabled, version, github, scope, paths}`. The executor ID is `pluginId/id`. Set `github` to `none`, `host` or `worker`. Bump the version string whenever permission scope or capability changes.
- `startTask({projectId, worker, version, runId, taskKey, title, description})` rechecks authorization, durably enqueues once per run ID and returns `{accepted:true}` or `{accepted:false,reason}`. Avoid waiting for computation here. Tasks checks the existing run after uncertain acknowledgements.
- `taskResult(projectId, runId)` returns null for unknown runs or `{runId,jobId,state}` with state `queued`, `running`, `cancelled`, `blocked` or `succeeded`. Include a short summary for blockers. Successful responses require a kind. Use `patch` with `base`, `diff` and `verified:true`, `pr` with a GitHub.com pull URL in `url` and `verified:true`, or `report` or `no_changes` with a summary. Optional `profile` and `changed` describe verification and files.
- `cancelTask(projectId, runId)` requests cancellation. Keep terminal results readable across reloads.

A durable, result-only worker can add `background: { destination }` to its descriptor. Acknowledge only after the complete job is persisted on that machine. A queued or running result can include a one-based `position` and `paused`. Implement `resumeTask(projectId, runId)` to resume paused work. Throw when the original machine cannot be reached. Return null only when a successful lookup found no job. Tasks keeps observing disconnected background jobs across restarts. The normal one-hour reachability and 24-hour active-run cutoffs apply to foreground workers only.

A provider call has an eight-second response window. Missing runs after one minute and unreachable providers after one hour are recorded as blocked. Observation ends after 24 hours for a run still queued or running. These limits do not stop a remote process.
