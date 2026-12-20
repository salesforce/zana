# Monitor a Squad run and follow up

In **Agents → Squads**, open **Details** for a run. While it runs, you can see the current steps, assigned workers, and progress. When it finishes, the same page shows the outcome or failure reason. Check the reported findings or open an artifact to see what the agent verified.

A coordinator can be **Idle** while it waits for a worker. **Diagnostics** shows this as **parked**. An active worker counts toward **Working** even when its thread is hidden from the thread list. Use the **Assigned** filter to find runs where a worker has a step but Zana has no current evidence of activity.

Expand **Work steps** to inspect individual assignments. Failed runs open this section automatically. **Activity** contains the event log. **Diagnostics** contains routing information, file digests, and the generated run summary.

## Choose who approves commands

Open **Settings → Squads**, edit a Squad and expand **Advanced → Autonomy**. For a built-in Squad, choose **Edit override** first. Save the change before starting the next run.

| Mode | Orchestrator | Workers |
| --- | --- | --- |
| Supervised | Uses restricted permissions | Send command approvals to you |
| Autonomous | Uses YOLO where supported and resolves routine questions | Use Auto and ask the orchestrator to review eligible commands |
| Full YOLO | Uses unrestricted permissions where supported | Also run without routine approval on supported providers |

New Squads start with **Autonomous** selected. Saving an elevated mode asks for confirmation. Existing Squads keep **Use existing permissions** until you change it. Choose YOLO only for trusted Projects and personas. Explicit restrictions, host policy and provider capabilities can limit these modes. Imports do not grant unattended access.

For an independent development run, choose **Infer plan from goal** when the orchestrator supports planning. Leave launch approval on **Use the Project setting** or choose **Agents can launch directly if the Project allows**. Project review still applies. New Squads preselect **Orchestrator (High)** when available. It requests a high model tier and high reasoning where supported. Existing Squads keep their chosen persona.

Autonomous and Full YOLO runs can start a replacement CLI monitor once after a confirmed coordinator failure, including for a Thread Squad. It uses the existing recovery deadline and invalidates old recovery credentials. If recovery is unavailable or a live owner prevents it, check **Details**. A parked coordinator or a temporary status outage does not trigger a restart. For a local tmux session, Zana checks that the session is gone before replacing the coordinator. Detaching the client leaves the coordinator in place.

For Thread runs, Zana checks the provider’s available permission modes before launching workers and limits reasoning effort to the selected model’s supported levels. For example, an orchestrator requesting High can use Medium on a model that only offers Medium.

## Respond during a run

Workers ask the coordinator first for setup, verification and implementation decisions. A worker can still ask you directly for a credential or a human decision. An unanswered coordinator question can also reach you.

With default permissions or Autonomous mode, **the coordinator reviews eligible worker commands first** in both Threads and local CLI Agents. With default permissions, eligible Claude Code and Codex workers can send a command from their working directory to the coordinator. The coordinator can allow it once or deny it. Changing the worker, assignment or request invalidates the decision. A chat message or blocker answer cannot grant permission.

The coordinator has one minute to respond. In a Thread, the approval card stays available and the board shows **Needs you** if the request is still pending after that minute. In a CLI Agent, the normal prompt takes over if the coordinator is unavailable or the review expires. Remote or unsupported CLIs keep their native prompts. Explicit manual settings, requests for extra permissions and session-wide grants stay under your control.

With **Use existing permissions**, a structured launch alone does not enable YOLO. Eligible Thread workers use **Auto**. An unrestricted profile or an explicit bypass setting selects **Full** for a Squad Thread.

- When a worker needs a decision, choose **Answer** to open the composer. Choose **Send answer** or press **⌘ Enter** on Mac or **Ctrl Enter** on Windows and Linux. **Escape** collapses the composer. **Resume answer** restores the draft while details stay open.
- **Answer queued** means delivery is pending. Zana automatically injects coordination messages into an active Claude Code or Codex turn. ACP delivers them at the next opportunity allowed by the provider. New assignments wait for the previous turn to finish. If a permission request is pending, delivery resumes automatically after the decision. **Answer delivered** means the worker acknowledged the reply. Open **Delivery details** to check attempts or errors.
- If the coordinator disconnects, the run can remain active. Choose **Recover coordinator** when available and confirm to start a replacement for the same run.
- To release an assignment, open **Work steps → Assignment actions → Release work** and confirm. Another worker can then claim the step.
- To end the run, choose **Stop run** below **Run details** and confirm. The × in the header closes the details page and leaves the run active.

## Start another agent

If the checkout is still available, choose **Follow up**. This starts one new agent in the same checkout. The original Squad run stays finished.

1. Describe the next task in the composer. The new agent receives your instruction, the run and Squad identifiers, and the branch name. Include any specific findings you want it to address.
2. Optionally drop files from your computer or Zana’s Explorer into the composer, or choose **Attach files** (the paperclip). Use the × on a file to remove it. The agent receives the original paths, so keep the files in place and make sure the agent can access them. You still need a written instruction.
3. Keep the Squad coordinator or choose another persona from the Squad.
4. Choose **Start agent** or press **⌘ Enter** on Mac or **Ctrl Enter** on Windows and Linux. Enter alone adds a line.

Press **Escape** in the composer to collapse it. **Resume draft** restores your text and file references while the details page stays open. A failed launch also keeps your draft. While the agent uses the checkout, wait for it to exit before starting another follow-up or cleaning up.

## Keep or remove the worktree

**Close details** leaves your options open. You can come back later. Closing the page discards an unsent draft.

Open **Manage** to inspect the branch and path.

- **Keep and finish** leaves the files on disk and ends follow-up and worktree management from this run.
- **Delete worktree** asks for confirmation. Zana stops if it finds uncommitted changes or unmerged commits. Save the work before trying again. **Force delete** requires a separate acknowledgement and permanently discards that work.

Zana never offers deletion for your own Project checkout or a worktree you selected yourself.
