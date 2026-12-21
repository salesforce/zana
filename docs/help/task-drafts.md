# Turn a conversation into a task

Install Tasks and link a Tasks project to your Zana project. In a desktop project conversation, ask the agent to draft work for review. For example, try “Draft a task to fix duration rounding. Check 0, 29, 30 and 90 seconds and return a patch with test results.”

Choose **Review task draft** in the reply, or open **Task drafts** in the conversation’s side panel. A draft is private to that project and conversation in the panel. It stays out of the backlog until you choose a destination and create the task.

- **Create task** saves a backlog item. You can edit it and delegate later.
- **Choose a worker** lists workers supplied by installed plugins. Review the worker’s approved files, scope and GitHub access. **Create & run** saves the task and sends it to the selected worker. A publication button indicates who can open a PR. Include the full plan and checks in the description. The conversation and attachments stay out of the worker request.
- **Dismiss draft** closes the proposal without creating a task or running a worker.

If several Tasks projects are linked, choose one in the project picker. With no linked project, use **Open Tasks** to set one up. A draft with no description can be saved and edited before dispatch.

Choose **Open task** to review progress and the result. **Source thread** takes you back to the conversation. The source thread is separate from worker threads. Running from the draft panel does not wake the originating agent.

## If a launch is interrupted

Creation and worker dispatch are separate operations. When creation succeeds but the worker changes or cannot accept work, the task remains available. Open the existing task and check its worker status before retrying. Reopening an accepted draft or repeating a decision cannot dispatch the worker again. See [Run a task with a worker](task-workers.md) for delivery modes and cancellation.

Draft history is bounded. A conversation can hold up to 20 pending proposals. Older pending drafts are pruned after 90 days when a proposal arrives. A created task retains its source link even when the draft receipt expires, as long as the project remains linked.
