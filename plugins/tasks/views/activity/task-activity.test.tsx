// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createFakePluginHost, makeThreadResponse } from "../../compat/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComment, createStore } from "../../api/index.js";
import type { Attachment, DisplayComment } from "../../shared/contract.js";
import {
  AttachmentTracks,
  agentNotificationTarget,
  CommentComposer,
} from "./task-activity.js";

const { rpcCall } = vi.hoisted(() => ({ rpcCall: vi.fn() }));

vi.mock("../../shell/data.js", () => ({
  useMentionItems: () => [],
  useTasksQuery: () => ({ data: [] }),
  useTasksRpc: () => ({ call: rpcCall }),
}));

vi.mock("../../compat/app", () => ({
  useBbNavigate: () => ({ toThread: vi.fn() }),
}));

vi.mock("../../editor/tasks-editor.js", () => ({
  TasksEditor: (props: {
    value: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
  }) => (
    <textarea
      aria-label="Comment body"
      value={props.value}
      onChange={(event) => props.onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !props.onSubmit) return;
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.shiftKey || event.altKey) return;
        event.preventDefault();
        props.onSubmit();
      }}
    />
  ),
}));

afterEach(() => {
  cleanup();
  rpcCall.mockReset();
});

function comment(
  kind: DisplayComment["kind"],
  threadId: string | null = null,
  threadTitle: string | null = null,
): DisplayComment {
  return {
    id: `01HZZZZZZZZZZZZZZZZZZZZZ${kind === "agent" ? "A" : "U"}`,
    taskId: "01HZZZZZZZZZZZZZZZZZZZZZT1",
    kind,
    authorName: kind === "agent" ? "Agent" : "You",
    presetName: null,
    threadId,
    threadTitle,
    body: "Reply",
    notifiedCount: 0,
    createdAt: "2026-07-15T00:00:00.000Z",
  };
}

describe("AttachmentTracks", () => {
  const attachment = (
    id: string,
    fileName: string,
    isImage: boolean,
  ): Attachment => ({
    id,
    taskId: "01HZZZZZZZZZZZZZZZZZZZZZT1",
    commentId: "01HZZZZZZZZZZZZZZZZZZZZZC1",
    fileName,
    mime: isImage ? "image/png" : "text/plain",
    sizeBytes: 1024,
    isImage,
    createdAt: "2026-07-15T00:00:00.000Z",
  });

  it("renders file cards before images regardless of input order", () => {
    const screen = render(
      <AttachmentTracks
        attachments={[
          attachment("01HZZZZZZZZZZZZZZZZZZZZ1I1", "shot-a.png", true),
          attachment("01HZZZZZZZZZZZZZZZZZZZZ1F1", "notes.md", false),
          attachment("01HZZZZZZZZZZZZZZZZZZZZ1I2", "shot-b.png", true),
        ]}
        onOpenImage={() => {}}
      />,
    );
    const file = screen.getByText("notes.md");
    const image = screen.getByAltText("shot-a.png");
    expect(
      file.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps each caption inside its own image figure", () => {
    const screen = render(
      <AttachmentTracks
        attachments={[
          attachment("01HZZZZZZZZZZZZZZZZZZZZ1I1", "shot.png", true),
        ]}
        onOpenImage={() => {}}
      />,
    );
    const figure = screen.getByRole("figure");
    expect(figure.contains(screen.getByAltText("shot.png"))).toBe(true);
    expect(figure.contains(screen.getByText("shot.png"))).toBe(true);
  });
});

describe("agent notification target", () => {
  it("uses the last agent reply rather than the last activity entry", () => {
    expect(
      agentNotificationTarget([
        comment("agent", "thr_first", "First agent"),
        comment("agent", "thr_latest", "Latest agent"),
        comment("user"),
      ]),
    ).toEqual({ kind: "ready", title: "Latest agent", threadId: "thr_latest" });
  });

  it("distinguishes no prior reply from an unavailable latest responder", () => {
    expect(agentNotificationTarget([comment("user")])).toEqual({
      kind: "none",
    });
    expect(
      agentNotificationTarget([comment("agent", "thr_private", null)]),
    ).toEqual({ kind: "unavailable" });
  });
});

const responder = {
  kind: "ready" as const,
  title: "Remote selection",
  threadId: "thr_worker",
};

function selectMode(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Comment mode" }));
  fireEvent.click(screen.getByRole("option", { name }));
}

describe("task composer modes", () => {
  it.each(["none", "unavailable"] as const)(
    "explains why messaging is disabled for %s",
    (kind) => {
      render(<CommentComposer taskId="T" notificationTarget={{ kind }} />);
      expect(
        screen.getByText(
          kind === "none" ? /No agent has replied/ : /Latest agent unavailable/,
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Comment mode" }));
      expect(
        screen
          .getByRole("option", { name: "Message agent" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen
          .getByRole("option", { name: "Add note" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    },
  );

  it("keeps notes local by default, including after switching modes", async () => {
    rpcCall.mockResolvedValue({ comment: { id: "c1", notifiedCount: 0 } });
    render(<CommentComposer taskId="T" notificationTarget={responder} />);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "Do not send this draft" } });
    selectMode("Message agent");
    expect(screen.getByText(/To Remote selection/)).toBeTruthy();
    selectMode("Add note");
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
    expect(rpcCall).toHaveBeenCalledWith("createComment", {
      taskId: "T",
      body: "Do not send this draft",
      notify: false,
      allowEmptyBody: false,
    });
  });

  it("does not retarget a draft when the latest responder changes", () => {
    const view = render(
      <CommentComposer taskId="T" notificationTarget={responder} />,
    );
    selectMode("Message agent");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Review this" },
    });
    view.rerender(
      <CommentComposer
        taskId="T"
        notificationTarget={{ ...responder, threadId: "different" }}
      />,
    );
    expect(screen.getByText(/Recipient changed/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(rpcCall).not.toHaveBeenCalled();
    selectMode("Add note");
    expect(
      screen
        .getByRole("button", { name: "Save note" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("retains the draft after an error and warns if delivery is unconfirmed", async () => {
    rpcCall
      .mockRejectedValueOnce(Error("Offline"))
      .mockResolvedValueOnce({ comment: { id: "c1", notifiedCount: 0 } });
    render(<CommentComposer taskId="T" notificationTarget={responder} />);
    selectMode("Message agent");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Follow up" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Offline")).toBeTruthy();
    expect(screen.getByDisplayValue("Follow up")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(
      await screen.findByText(/Delivery to the agent was not confirmed/),
    ).toBeTruthy();
    expect(rpcCall).toHaveBeenLastCalledWith(
      "createComment",
      expect.objectContaining({ notify: true, expectedThreadId: "thr_worker" }),
    );
    expect(screen.getByRole("button", { name: "Save note" })).toBeTruthy();
  });

  it("stages dropped files across the composer exactly once without submitting the draft", () => {
    render(<CommentComposer taskId="T" notificationTarget={responder} />);
    const field = screen.getByRole("textbox");
    const tools = screen.getByRole("button", { name: "Comment mode" });
    fireEvent.change(field, { target: { value: "Keep my text" } });
    const dataTransfer = {
      types: ["Files"],
      files: [] as File[],
      dropEffect: "none",
    };
    fireEvent.dragEnter(field, { dataTransfer });
    expect(screen.getByText("Drop files to attach")).toBeTruthy();
    expect(fireEvent.dragOver(tools, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe("copy");
    dataTransfer.files.push(
      new File(["a"], "first.txt"),
      new File(["b"], "second.txt"),
    );
    expect(fireEvent.drop(field, { dataTransfer })).toBe(false);
    expect(screen.queryByText("Drop files to attach")).toBeNull();
    expect(screen.getAllByText("first.txt")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove first.txt" }));
    expect(screen.queryByText("first.txt")).toBeNull();
    fireEvent.drop(tools, {
      dataTransfer: { types: ["Files"], files: [new File(["c"], "third.txt")] },
    });
    expect(screen.getByText("second.txt")).toBeTruthy();
    expect(screen.getByText("third.txt")).toBeTruthy();
    expect(screen.getByDisplayValue("Keep my text")).toBeTruthy();
    expect(rpcCall).not.toHaveBeenCalled();
  });

  it("clears the drop hint on exit and leaves plain text drops to the editor", () => {
    render(<CommentComposer taskId="T" notificationTarget={responder} />);
    const field = screen.getByRole("textbox");
    const textTransfer = { types: ["text/plain"], files: [] };
    expect(fireEvent.dragOver(field, { dataTransfer: textTransfer })).toBe(
      true,
    );
    expect(fireEvent.drop(field, { dataTransfer: textTransfer })).toBe(true);
    expect(screen.queryByText("Drop files to attach")).toBeNull();
    fireEvent.dragOver(field, {
      dataTransfer: { types: ["Files"], files: [] },
    });
    expect(screen.getByText("Drop files to attach")).toBeTruthy();
    fireEvent.dragLeave(field);
    expect(screen.queryByText("Drop files to attach")).toBeNull();
    expect(rpcCall).not.toHaveBeenCalled();
  });

  it("applies file size limits and message-mode rules to drops", () => {
    render(<CommentComposer taskId="T" notificationTarget={responder} />);
    const field = screen.getByRole("textbox");
    const large = new File([], "large.txt");
    Object.defineProperty(large, "size", { value: 25 * 1024 * 1024 + 1 });
    fireEvent.drop(field, {
      dataTransfer: { types: ["Files"], files: [large] },
    });
    expect(screen.getByText(/Over the 25 MB attachment limit/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Save note" })
        .hasAttribute("disabled"),
    ).toBe(true);
    selectMode("Message agent");
    fireEvent.drop(field, {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["log"], "test.log")],
      },
    });
    expect(screen.getByText(/Files stay on the task/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps attachment-only posts on the task", () => {
    const { container } = render(
      <CommentComposer taskId="T" notificationTarget={responder} />,
    );
    fireEvent.change(container.querySelector("input[type=file]")!, {
      target: { files: [new File(["draft"], "note.txt")] },
    });
    expect(
      screen
        .getByRole("button", { name: "Save note" })
        .hasAttribute("disabled"),
    ).toBe(false);
    selectMode("Message agent");
    expect(screen.getByText(/Files stay on the task/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});

async function renderComposerWithTask(options?: {
  body?: string;
  holdSend?: boolean;
}) {
  let releaseSend!: () => void;
  const sendGate = options?.holdSend
    ? new Promise<void>((resolve) => {
        releaseSend = resolve;
      })
    : Promise.resolve();
  if (!options?.holdSend) {
    releaseSend = () => {};
  }
  const { bb, harness } = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({ id: threadId, status: "active" }),
        send: async () => sendGate,
      },
    },
  });
  const store = createStore(bb);
  const project = store.tasks.createProject({
    name: "Composer",
    prefix: "CMP",
    color: "blue",
  });
  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Submit once",
  });
  store.tasks.createComment({
    taskId: task.id,
    kind: "agent",
    authorName: "Worker",
    threadId: "thr_worker",
    body: "Ready for input",
  });
  rpcCall.mockImplementation(async (method, input) => {
    if (method !== "createComment") {
      throw new Error(`Unexpected RPC method: ${String(method)}`);
    }
    const request = input as {
      taskId: string;
      body: string;
      notify: boolean;
    };
    return {
      comment: await createComment(bb, store, {
        taskId: request.taskId,
        kind: "user",
        authorName: "You",
        presetName: null,
        threadId: null,
        body: request.body,
        notify: request.notify,
      }),
    };
  });

  render(<CommentComposer taskId={task.id} notificationTarget={responder} />);
  if (options?.body !== undefined) {
    fireEvent.change(screen.getByRole("textbox", { name: "Comment body" }), {
      target: { value: options.body },
    });
  }
  return { store, task, harness, releaseSend };
}

describe("CommentComposer", () => {
  it("single-flights rapid submit activation into one comment and send", async () => {
    const { store, task, harness, releaseSend } = await renderComposerWithTask({
      body: "Only once",
      holdSend: true,
    });
    try {
      selectMode("Message agent");
      const submit = screen.getByRole("button", { name: "Send message" });
      fireEvent.click(submit);
      fireEvent.click(submit);

      await waitFor(() => expect(rpcCall).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(harness.sdk.callsTo("threads.send")).toHaveLength(1),
      );
      expect(
        store.tasks
          .listComments(task.id)
          .filter((entry) => entry.body === "Only once"),
      ).toHaveLength(1);

      releaseSend();
      await waitFor(() =>
        expect(
          store.tasks
            .listComments(task.id)
            .find((entry) => entry.body === "Only once")?.notifiedCount,
        ).toBe(1),
      );
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("submits on Enter and single-flights rapid Enter presses", async () => {
    const { store, task, harness, releaseSend } = await renderComposerWithTask({
      body: "From keyboard",
      holdSend: true,
    });
    try {
      const body = screen.getByRole("textbox", { name: "Comment body" });
      fireEvent.keyDown(body, { key: "Enter" });
      fireEvent.keyDown(body, { key: "Enter" });

      await waitFor(() => expect(rpcCall).toHaveBeenCalledTimes(1));
      expect(
        store.tasks
          .listComments(task.id)
          .filter((entry) => entry.body === "From keyboard"),
      ).toHaveLength(1);
      expect(harness.sdk.callsTo("threads.send")).toEqual([]);
      releaseSend();
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("does not submit on Shift+Enter", async () => {
    const { harness, releaseSend } = await renderComposerWithTask({
      body: "Keep drafting",
    });
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
        shiftKey: true,
      });
      expect(rpcCall).not.toHaveBeenCalled();
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("does not submit during IME composition", async () => {
    const { harness, releaseSend } = await renderComposerWithTask({
      body: "候補",
    });
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
        isComposing: true,
      });
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
        keyCode: 229,
      });
      expect(rpcCall).not.toHaveBeenCalled();
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("does not submit when the comment is empty", async () => {
    const { harness, releaseSend } = await renderComposerWithTask({ body: "" });
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
      });
      expect(rpcCall).not.toHaveBeenCalled();
      expect(
        (screen.getByRole("button", { name: "Save note" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("submits on Cmd+Enter", async () => {
    const { store, task, harness, releaseSend } = await renderComposerWithTask({
      body: "Mod submit",
    });
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
        metaKey: true,
      });
      await waitFor(() => expect(rpcCall).toHaveBeenCalledTimes(1));
      expect(
        store.tasks
          .listComments(task.id)
          .some((entry) => entry.body === "Mod submit"),
      ).toBe(true);
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });
});
