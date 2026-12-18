# Recover a Tasks dispatch after a lost reply

Give each intended worker a UUID. Save it with the job **before** sending the first command. Use the same key after a timeout, including from a restarted script that talks to the same Tasks database. The example assumes a linked Project and a preset named Release checks.

```sh
request_id=$(uuidgen)
# Store request_id in your job record before continuing.
zcc tasks dispatch REL-42 --preset "Release checks" --request-id "$request_id" --json
zcc tasks dispatch-status REL-42 --request-id "$request_id" --json
```

| Result | What to do |
| --- | --- |
| `attached` | Use the recorded `threadId`. Repeating the dispatch with the original inputs returns this ID, even if the worker has finished or was subsequently detached. |
| `pending` | Check again later. A process interruption may leave this state permanently. Inspect running Threads before intervening. |
| `unknown` | The host may have started a worker. Check the returned Thread ID if available and inspect the target Project. You can use `zcc tasks attach` from a confirmed worker. Manual attachment leaves the original receipt unchanged. |
| Request not found | Verify the task, key and installation. Repeat with the original key only against the original database and existing task. |
| Different inputs | The key was already claimed. Check the original preset, Project link and instructions. Use status to read the original result even after a preset edit. |

`delegate` and `dispatch` share keys. An intentional second worker needs a fresh key. Omitting the key retains the existing behavior where every call can launch a worker. Keyed requests protect one Tasks database. Two installations do not coordinate claims. Deleting a task deletes its receipts. The limit is 1,024 keys per task. Tasks refuses further keyed requests at that limit to preserve retry safety.

## Check the outcome

An attached Thread confirms dispatch. Check the task’s own completion criteria before closing it. The worker can leave a blocker in a comment, use `in_review` if required review remains, or use `done` once the criteria are met. A task can produce a decision, report, translation, patch or another requested result.

## Check a comment

```sh
zcc tasks comment REL-42 --body "Please check the release branch" --notify --json
zcc tasks show REL-42 --json
```

Read `comment.deliveryState` on creation or inspect the saved comment in the task. A successful comment command confirms storage. Only `accepted` means the Thread service accepted the message. It says nothing about whether the agent acted on it.

| State | Meaning |
| --- | --- |
| `off` | The author did not request notification. |
| `no-recipient` | No prior agent reply identified a recipient. Attaching a Thread alone does not select it. |
| `pending` | The intent was saved. The outcome has yet to be recorded. |
| `withheld` | The selected recipient was a hidden side chat. |
| `unavailable` | Tasks could not inspect the selected Thread before sending. |
| `unknown` | Sending failed or the response was lost. Verify the Thread before sending again. |
| `accepted` | Tasks recorded one successful send. |

There is no automatic resend or fallback to another recipient. Posting the comment again creates a new comment. Older and system comments may omit the field. Existing clients can still use `notifiedCount`.
