---
name: tasks
description: "Work on or manage records in Zana Tasks, including task keys such as ABC-12."
---

# Tasks

Use the `zcc tasks` CLI to understand the assigned task, keep its record useful,
and report the outcome where the work is tracked.

For work that should continue after the laptop closes, use the `background-jobs` skill and `zcc jobs workers --task KEY --json`.

For task dispatch and execution presets, read
[references/delegation.md](references/delegation.md).

## Draft a task from a conversation

When the user wants to review a task before it is filed, call `tasks_propose`
from the project conversation. Include the agreed work and completion criteria
in the description. The tool returns a `directive` field. Put it on its own
line in your reply so the user can open the draft. They can also find it in
the conversation’s **Task drafts** panel. The user chooses the linked Tasks
project and can save, run or dismiss the draft there. Only include the task plan,
constraints and checks in the description. The draft tool never starts work.
For a direct request to create and run an authorized task, use the CLI
creation and delegation commands instead of creating a review draft.

## Work a task

1. Find and read the task before acting:

   ```sh
   zcc tasks show ABC-12
   ```

   The detail includes the description, status, priority, labels, subtasks,
   comments, attachments, attached worker threads, and the GitHub pull
   requests those threads produced (from environment metadata, with state
   open/draft/merged/closed). Use
   `zcc tasks show ABC-12 --json` when the result will drive commands or code.

   In task details, **Activity** shows the timeline, **Description** holds the
   brief, and **Verification** separates worker check status from agent comments.
   Use `zcc tasks result ABC-12 --json` for the worker result. Check for an
   earlier revision before relying on it. Task completion alone says nothing
   about whether checks passed.

   For project-wide discovery, `zcc tasks list` returns at most 100 rows by
   default. Pass `--limit 1-500`; in JSON, continue with `nextCursor` via the
   same filters/sort and `--cursor <value>`. A task-list mutation makes an old
   cursor stale, so restart without it.

2. Fetch every relevant attachment before making assumptions about it:

   ```sh
   zcc tasks attachment get <attachment-id> --out <path>
   ```

3. Do the work. Post one substantive comment at each meaningful milestone,
   such as a completed investigation, an implementation ready for validation,
   or a concrete blocker:

   ```sh
   zcc tasks comment ABC-12 --body "Implemented the change; focused validation now passes."
   ```

   In Activity, **Add note** keeps the comment on the task. **Message agent**
   also delivers its text to the displayed conversation. **Request changes**
   opens a draft without sending it or reopening the task.

   Add `--notify` only when the new comment should be delivered to the thread
   that authored the task's most recent agent reply. This resumes an idle
   recipient; with no prior agent reply, the comment is recorded without
   targeting an unrelated thread. In agent context, the new comment keeps the
   current thread identity and an explicit `--author`, while delivery still
   targets the prior latest responder rather than the new comment itself.

4. Attach result artifacts that belong with the task, such as reports,
   screenshots, patches, or generated files:

   ```sh
   zcc tasks attachment add ABC-12 --file ./report.md
   zcc tasks attachment add ABC-12 --file ./screenshot.png
   ```

   Read `references/attachments.md` for comment attachments, initial files,
   removal rules, and machine selection.

5. Set the status to match the completion criteria. Use `done` when they are
   met, or `in_review` when required review remains:

   ```sh
   zcc tasks update ABC-12 --status in_review
   ```

   Change task hierarchy with `zcc tasks update ABC-12 --parent ABC-10`, using
   either a task key or ID for the parent. Promote a subtask to the top level
   with `zcc tasks update ABC-12 --no-parent`; the two parent flags cannot be
   combined.

   If the work cannot proceed, leave the status accurate and comment with the
   specific blocker, what you tried, and what would unblock it. Do not mark a
   blocked task complete.

6. Delegated threads are attached automatically. If this thread was not
   delegated from Tasks, attach it yourself so the task shows the active work:

   ```sh
   zcc tasks attach ABC-12
   ```

   When a thread is done with a task (hand-off, respawned replacement, or a
   predecessor that died), detach it so `zcc tasks threads ABC-12` stays
   accurate. Omit `--thread` to detach the current thread:

   ```sh
   zcc tasks detach ABC-12 --thread thr_dead_predecessor
   ```

## Link tasks in responses

When your answer refers the user to a task — including a task you just
created — emit this leaf directive on its own line instead of writing the
key as plain text:

```md
::task{key="ABC-12"}
```

`key` is required. Optionally add `title="…"` as a display fallback shown
while the card loads and when the key no longer resolves. The rendered card
shows the live status, title, and priority, opens the task in the thread
side panel, and links to the full Tasks app. Emit one directive per line;
each renders its own card.

## Invariants

- Valid task statuses are `backlog`, `todo`, `in_progress`, `in_review`,
  `done`, and `canceled`.
- Use `in_review` when implementation is complete but still needs human or
  agent review. Use `done` only when the task's completion criteria are met.
- Write one comment per meaningful milestone. Combine related facts into a
  useful update; never spam progress pings, command-by-command narration, or
  repeated status messages.
- Comments should say what changed or was learned, what validation ran, and any
  remaining risk or blocker.
- Prefer stable task keys such as `ABC-12` for task commands. Use `--json` for
  machine-readable output and human output for quick inspection.
