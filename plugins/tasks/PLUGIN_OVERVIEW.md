Turn a plan into tracked tasks, hand each task to an agent, and see the worker's progress on the task itself.

## What you get

- A **Tasks** panel with list and board views, filters, and a detail page for each task.
- Projects with key prefixes such as `PROD-1`, nested folders, labels, priorities, due dates, subtasks, and file attachments.
- In **Activity**, **Add note** saves a Markdown comment to the task. **Message agent** also sends the text to the last responding conversation and can resume an idle agent.
- A **Delegate** menu that starts a worker thread from a preset. A preset sets the provider, model, reasoning level, permission mode, and instructions.
- **Run with worker** for unattended jobs from installed plugins. Inspect approved files and GitHub access, then review a patch, report, PR or no-change result on the task.
- Live thread cards on each task and a **Task** panel action inside a thread.

## How it works

Link a tracker project to a Zana project. A plugin worker receives the title and description plus task and execution identifiers. Include the plan and acceptance checks in the description. Preset delegation creates a worker thread there, attaches it to the task, and moves the task to `in_progress`. The worker receives the description, subtasks, attachments, recent comments, and a report-back contract.

In a project conversation on the owner desktop, ask the agent to draft a task for review. Open **Task drafts**, choose a linked Tasks project, and select **Create task**, **Choose a worker** for **Create & run**, or **Dismiss draft**. A created task enters the backlog and links back to the source conversation.

Type `@` in the composer and choose **Tasks** to send a task as context. Agents see a `::task{key="PROD-1"}` card when they reference a task.

## For agents

The `zcc tasks` CLI covers the full tracker: `create`, `list`, `show`, `update`, `comment`, `attachment`, `preset`, `delegate`, `workers`, `dispatch`, `result`, `cancel-run`, `attach`, `detach`, `threads`, `label`, `project`, and `folder`. Add `--json` for machine-readable output. The bundled `tasks` skill tells workers to read the task, comment at milestones, attach artifacts, and move finished work to `in_review`.

Presets are user-defined. Create at least one before you delegate.
