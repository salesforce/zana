# Edit a task in Zana

Open **Tasks** in the sidebar or select a task card in a conversation. The card opens the same ticket in the thread’s side panel.

- Choose **Status** or **Priority** to change the ticket immediately. The checkmark shows the current value. Use the arrow keys and Enter to choose, or Escape to close the list.
- Choose **Set due date** for a shortcut or a specific date. **Add label** lets you select multiple labels or create one for this project.
- Use **Sort tasks** in the list to switch between manual order, priority and due date. On a phone, open **Filters** to find it.

## Review a task

Below the title and properties, the summary shows the latest worker run or agent update. Use **Conversation** when the associated thread is available. Choose **View report** for the full worker report in Verification, **View patch** for a returned diff, or **View changes** for a linked pull request. **Earlier task revision** means the result may no longer apply to the current task.

- **Activity** shows comments and system events. Filter the timeline without changing which agent receives a reply.
- **Description** contains the editable brief, attachments and sub-tasks. Backlog and Todo tasks open here. Other statuses open on Activity.
- **Verification** shows the check status the worker supplied, its profile, base revision and changed files when available. Agent updates appear separately. Marking a task Done does not establish that any checks passed.

## Add a note or message an agent

In **Activity**, use the menu below the text to choose where your comment goes. You can switch modes without losing a draft.

- **Add note** is the default. **Save note** records text and files on the task without notifying an agent.
- **Message agent** shows the conversation that most recently replied. **Send message** saves your text in Activity and sends it to that conversation. An idle agent can resume work. Attachments stay on the task. If no agent has replied or the conversation is unavailable, messaging is disabled.
- On a task in review or marked Done, **Request changes** opens a message draft when a responder is available. You decide when to send it. The task status stays the same.

Drop one or more files anywhere in the composer, paste a file into the editor, or use the paperclip. Each file can be up to 25 MB. Remove unwanted files before you save or send. A note can contain just files. A message needs text, and its files stay on the task.

If the recipient changes while you write, review the new recipient before sending. If delivery is unconfirmed, check the conversation before sending again. The comment is already saved in Activity.

## Change where agents work

Open **Run settings** below the title on any screen size. **Dispatch target** is the Zana project where a delegated agent will work. Changing this link affects every ticket in the tracker project.

Choose a target, using search for a long list, then select **Save**. Choose **Cancel** to keep the existing link. To remove the link, choose **Unlink** and confirm it.

**Add a preset** opens the agent setup form. Creating a preset does not start an agent. Once you have a preset, clicking its name dispatches the task immediately.

**Run task** and **Run again** open the settings for review. For a worker run, check the selected worker, approved files and GitHub access before choosing the final run button. Use **Cancel run** to stop an active worker. Reopen a Done or Canceled task before starting another worker run.
