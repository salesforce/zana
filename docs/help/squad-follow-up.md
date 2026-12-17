# Monitor a Squad run and follow up

In **Agents → Squads**, open **Details** for a run. While it runs, you can see the current steps, assigned workers, and progress. When it finishes, the same page shows the outcome or failure reason. Check the reported findings or open an artifact to see what the agent verified.

Expand **Work steps** to inspect individual assignments. Failed runs open this section automatically. **Activity** contains the event log. **Diagnostics** contains routing information, file digests, and the generated run summary.

## Respond during a run

- When a worker needs a decision, choose **Answer** to open the composer. Choose **Send answer** or press **⌘ Enter** on Mac or **Ctrl Enter** on Windows and Linux. **Escape** collapses the composer. **Resume answer** restores the draft while details stay open.
- **Answer queued** means delivery is pending. **Answer delivered** means the worker acknowledged the reply. Open **Delivery details** to check attempts or errors.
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
