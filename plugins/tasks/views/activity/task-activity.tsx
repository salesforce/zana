import {
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type Ref,
} from "react";
import type { Editor } from "@tiptap/core";
import { MessageSquare, StickyNote } from "lucide-react";
import { TaskPicklist } from "../../components/task-picklists";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  AttachmentIcon,
  File01Icon,
  Notification02Icon,
} from "@hugeicons/core-free-icons";
import { Button } from "../../components/button.js";
import { cn } from "../../vendor/shared-ui/lib/utils";
import { TasksEditor } from "../../editor/tasks-editor.js";
import { useBbNavigate } from "../../compat/app";
import {
  useMentionItems,
  useTasksQuery,
  useTasksRpc,
} from "../../shell/data.js";
import { Lightbox } from "../detail/attachments.js";
import {
  AttachmentChip,
  settleStagedUploads,
  stageFiles,
  uploadStagedAttachments,
  useStagedAttachmentRetry,
  type StagedAttachment,
} from "../../components/staged-attachments.js";
import { attachmentDownloadUrl } from "../../shared/attachments.js";
import type {
  Attachment,
  Comment,
  DisplayComment,
} from "../../shared/contract.js";
import { errorMessage } from "../../shared/errors.js";
import {
  formatFileSize,
  formatRelativeTime,
  splitSystemBody,
  useNowTick,
} from "./time.js";
import { CommentAuthor } from "./comment-author.js";
import { CommentProviderAvatar } from "./provider-logo.js";

interface FeedEntry {
  comment: DisplayComment;
  attachments: Attachment[];
}

export function useActivityFeed(taskId: string) {
  return useTasksQuery<FeedEntry[]>(
    async (rpc) => {
      const { comments } = await rpc.call("listComments", { taskId });
      const attachments = await Promise.all(
        comments.map((comment) =>
          comment.kind === "system"
            ? Promise.resolve<Attachment[]>([])
            : rpc
                .call("listAttachments", { commentId: comment.id })
                .then((result) => result.attachments),
        ),
      );
      return comments.map((comment, index) => ({
        comment,
        attachments: attachments[index] ?? [],
      }));
    },
    ["comments:changed", "tasks:changed"],
    [taskId],
  );
}

type AgentNotificationTarget =
  | { kind: "ready"; title: string; threadId: string }
  | { kind: "none" }
  | { kind: "unavailable" };

export function agentNotificationTarget(
  comments: readonly DisplayComment[],
): AgentNotificationTarget {
  let latest: DisplayComment | undefined;
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];
    if (comment?.kind === "agent") {
      latest = comment;
      break;
    }
  }
  if (!latest) return { kind: "none" };
  if (latest.threadId === null || latest.threadTitle === null) {
    return { kind: "unavailable" };
  }
  return {
    kind: "ready",
    title: latest.threadTitle,
    threadId: latest.threadId,
  };
}

function UserAvatar({ name }: { name: string }) {
  const initial = (name.trim()[0] ?? "S").toUpperCase();
  return (
    <span
      aria-hidden
      className="z-[1] mt-px flex size-[30px] shrink-0 items-center justify-center rounded-full bg-attention text-2xs font-bold text-background outline outline-2 outline-background"
    >
      {initial}
    </span>
  );
}

function FileAttachmentCard({ attachment }: { attachment: Attachment }) {
  return (
    <a
      href={attachmentDownloadUrl(attachment.id)}
      download={attachment.fileName}
      title={`${attachment.fileName} · ${formatFileSize(attachment.sizeBytes)}`}
      className="inline-flex min-w-0 max-w-60 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs shadow-2xs hover:border-input hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
        <HugeiconsIcon icon={File01Icon} className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate">{attachment.fileName}</span>
        <small className="block text-2xs text-muted-foreground">
          {formatFileSize(attachment.sizeBytes)}
        </small>
      </span>
    </a>
  );
}

function ImageAttachmentFigure({
  attachment,
  onOpenImage,
}: {
  attachment: Attachment;
  onOpenImage: (attachment: Attachment) => void;
}) {
  return (
    <figure className="relative m-0 flex min-w-0 max-w-full flex-col">
      <button
        type="button"
        aria-label={`View ${attachment.fileName}`}
        title={attachment.fileName}
        className="block max-w-[211px] rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @2xl:max-w-[282px]"
        onClick={() => onOpenImage(attachment)}
      >
        <img
          src={attachmentDownloadUrl(attachment.id)}
          alt={attachment.fileName}
          className="h-24 w-auto min-w-15 max-w-full cursor-zoom-in rounded-md border border-border bg-muted object-cover hover:border-input @2xl:h-32 @2xl:min-w-20"
        />
      </button>
      <figcaption
        title={attachment.fileName}
        className="mt-0.5 w-0 min-w-full truncate px-1 text-center text-2xs text-muted-foreground"
      >
        {attachment.fileName}
      </figcaption>
    </figure>
  );
}

export function AttachmentTracks({
  attachments,
  onOpenImage,
}: {
  attachments: Attachment[];
  onOpenImage: (attachment: Attachment) => void;
}) {
  const files = attachments.filter((attachment) => !attachment.isImage);
  const images = attachments.filter((attachment) => attachment.isImage);
  return (
    <div className="mt-1.5">
      {files.length > 0 ? (
        <div className="flex flex-wrap items-start gap-1.5">
          {files.map((attachment) => (
            <FileAttachmentCard key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap items-start gap-x-2.5 gap-y-2",
            files.length > 0 && "mt-2",
          )}
        >
          {images.map((attachment) => (
            <ImageAttachmentFigure
              key={attachment.id}
              attachment={attachment}
              onOpenImage={onOpenImage}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SystemEvent({ comment, nowMs }: { comment: Comment; nowMs: number }) {
  // Keep the full CLI command available on hover without repeating it in the timeline.
  const body =
    comment.authorName === "Tasks"
      ? comment.body.replace(/ · zcc tasks result [^ ]+ --json$/, "")
      : comment.body;
  return (
    <div className="tasks-system-event relative z-[1] mb-5 flex items-center gap-3 text-muted-foreground">
      <span
        aria-hidden
        className="mx-[11px] size-2 shrink-0 rounded-full border-2 border-muted bg-card"
      />
      <span className="min-w-0 truncate" title={comment.body}>
        {splitSystemBody(body, comment.authorName).map((segment, index) =>
          segment.bold ? (
            <span
              key={index}
              title={segment.text}
              className="font-medium text-foreground/80"
            >
              {/^agent \([^)]+\)$/.test(segment.text) ? "Agent" : segment.text}
            </span>
          ) : (
            <span key={index}>{segment.text}</span>
          ),
        )}
        <span className="text-muted-foreground/70">
          {" · "}
          {formatRelativeTime(comment.createdAt, nowMs)}
        </span>
      </span>
    </div>
  );
}

function CommentCard({ entry, nowMs }: { entry: FeedEntry; nowMs: number }) {
  const { comment, attachments } = entry;
  const agent = comment.kind === "agent";
  const navigate = useBbNavigate();
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  return (
    <div className="tasks-comment relative flex gap-3">
      {agent ? (
        <CommentProviderAvatar provider={comment.provider} />
      ) : (
        <UserAvatar name={comment.authorName} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-baseline gap-1.5 text-xs">
          <CommentAuthor comment={comment} onOpenThread={navigate.toThread} />
          {agent && comment.presetName ? (
            <span className="rounded-sm bg-secondary px-1 py-px text-2xs font-semibold text-muted-foreground">
              {comment.presetName}
            </span>
          ) : null}
          <time className="text-2xs text-muted-foreground">
            {formatRelativeTime(comment.createdAt, nowMs)}
          </time>
        </div>
        <TasksEditor
          value={comment.body}
          onChange={() => {}}
          readOnly
          variant="comment"
          onOpenThread={(threadId) => navigate.toThread(threadId)}
        />
        {attachments.length > 0 ? (
          <AttachmentTracks
            attachments={attachments}
            onOpenImage={setLightbox}
          />
        ) : null}
        {lightbox ? (
          <Lightbox attachment={lightbox} onClose={() => setLightbox(null)} />
        ) : null}
        {comment.kind === "user" && comment.notifiedCount > 0 ? (
          <div className="mt-1 flex items-center gap-1 text-2xs font-medium text-success">
            <HugeiconsIcon icon={Notification02Icon} className="size-2.5" />
            Sent to agent
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface ComposerHandle {
  requestChanges: () => void;
}

interface ComposerProps {
  composerRef?: Ref<ComposerHandle>;
  onPosted?: () => void;
  taskId: string;
  notificationTarget: AgentNotificationTarget;
}

export function CommentComposer({
  taskId,
  notificationTarget,
  composerRef,
  onPosted,
}: ComposerProps) {
  const rpc = useTasksRpc();
  const navigate = useBbNavigate();
  const mentionItems = useMentionItems();
  const [body, setBody] = useState("");
  const editor = useRef<Editor | null>(null);
  const [recipient, setRecipient] = useState<string | null>(null);
  const target =
    notificationTarget.kind === "ready" ? notificationTarget : null;
  const messaging = recipient !== null;
  const changed = messaging && target?.threadId !== recipient;
  const hintId = useId();
  const [pendingFiles, setPendingFiles] = useState<StagedAttachment[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);

  const staged = pendingFiles.filter((entry) => entry.status === "staged");
  const canSend =
    !sending &&
    !changed &&
    (body.trim().length > 0 || (!messaging && staged.length > 0));
  const hint = changed
    ? "Recipient changed. Choose a mode again."
    : messaging
      ? "To " + target?.title + " · Saved in Activity"
      : notificationTarget.kind === "none"
        ? "Task only · No agent has replied"
        : notificationTarget.kind === "unavailable"
          ? "Task only · Latest agent unavailable"
          : "Task only · No notification";

  useImperativeHandle(composerRef, () => ({
    requestChanges() {
      if (!target || sendingRef.current) return;
      setRecipient(target.threadId);
      requestAnimationFrame(() => {
        if (editor.current && !editor.current.isDestroyed) {
          editor.current.commands.focus("end");
          editor.current.view.dom.scrollIntoView({ block: "center" });
        }
      });
    },
  }));

  const attachFiles = (files: File[]) => {
    if (!files.length) return;
    const additions = stageFiles(files);
    setPendingFiles((current) => [...current, ...additions]);
  };

  const acceptFileDrag = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDraggingFiles(true);
  };

  const removeFile = (id: number) =>
    setPendingFiles((files) => files.filter((entry) => entry.id !== id));

  const retryUpload = useStagedAttachmentRetry(setPendingFiles, () =>
    setError(null),
  );

  const send = async () => {
    if (!canSend || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    const text = body.trim();
    try {
      const comment: Comment = (
        await rpc.call("createComment", {
          taskId,
          body: text,
          notify: messaging,
          ...(recipient ? { expectedThreadId: recipient } : {}),
          allowEmptyBody: text.length === 0,
        })
      ).comment;
      setBody((current) => (current === body ? "" : current));
      setRecipient(null);
      onPosted?.();
      const warning =
        messaging && comment.notifiedCount === 0
          ? "Saved in Activity. Delivery to the agent was not confirmed."
          : "";
      const failed = await uploadStagedAttachments(staged, {
        commentId: comment.id,
      });
      setPendingFiles((files) => settleStagedUploads(files, staged, failed));
      const uploadWarning = failed.length
        ? `Saved with ${failed.length} failed attachment upload${failed.length === 1 ? "" : "s"}. Retry below.`
        : "";
      if (warning || uploadWarning)
        setError([warning, uploadWarning].filter(Boolean).join(" "));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <div
      className="tasks-comment-composer"
      onDragEnterCapture={acceptFileDrag}
      onDragOverCapture={acceptFileDrag}
      onDragLeaveCapture={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDraggingFiles(false);
      }}
      onDropCapture={(event) => {
        setDraggingFiles(false);
        const files = Array.from(event.dataTransfer.files);
        if (!files.length) return;
        // Capture file drops once before the editor can also insert their content.
        event.preventDefault();
        event.stopPropagation();
        attachFiles(files);
      }}
    >
      {draggingFiles && (
        <div className="tasks-comment-drop" role="status">
          Drop files to attach
        </div>
      )}
      <TasksEditor
        value={body}
        onChange={setBody}
        variant="comment"
        placeholder={messaging ? "Write a message…" : "Write a note…"}
        onEditorReady={(instance) => {
          editor.current = instance;
        }}
        className="tasks-comment-input"
        onAttachFiles={attachFiles}
        mentionItems={mentionItems}
        onOpenThread={(threadId) => navigate.toThread(threadId)}
        onSubmit={() => void send()}
      />
      {pendingFiles.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {pendingFiles.map((entry) => (
            <AttachmentChip
              key={entry.id}
              entry={entry}
              onRemove={() => removeFile(entry.id)}
              onRetry={
                entry.status === "failed"
                  ? () => void retryUpload(entry)
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      {messaging && staged.length > 0 && (
        <span className="text-xs text-muted-foreground">
          Only the text goes to the agent. Files stay on the task.
        </span>
      )}
      <div className="tasks-comment-tools">
        <TaskPicklist<"note" | "message">
          ariaLabel="Comment mode"
          value={changed ? "" : messaging ? "message" : "note"}
          placeholder="Choose mode"
          disabled={sending}
          triggerIcon={
            messaging ? (
              <MessageSquare size={14} aria-hidden="true" />
            ) : (
              <StickyNote size={14} aria-hidden="true" />
            )
          }
          triggerProps={{ "aria-describedby": hintId }}
          className="tasks-compact-field"
          options={[
            { value: "note", label: "Add note" },
            { value: "message", label: "Message agent", disabled: !target },
          ]}
          onChange={(mode) =>
            setRecipient(mode === "message" && target ? target.threadId : null)
          }
        />
        <span
          id={hintId}
          role="status"
          className="tasks-comment-hint"
          title={hint}
        >
          {hint}
        </span>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            attachFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Attach file"
          title="Attach files or drop them anywhere in the composer"
          className="size-6.5 shrink-0 text-muted-foreground"
          onClick={() => fileInputRef.current?.click()}
        >
          <HugeiconsIcon icon={AttachmentIcon} className="size-3.5" />
        </Button>
        <Button type="button" disabled={!canSend} onClick={() => void send()}>
          {sending
            ? messaging
              ? "Sending…"
              : "Saving…"
            : messaging
              ? "Send message"
              : "Save note"}
        </Button>
      </div>
    </div>
  );
}

interface TaskActivityProps {
  composerRef: Ref<ComposerHandle>;
  onPosted: () => void;
  taskId: string;
  feed: ReturnType<typeof useActivityFeed>;
  filter: string;
}

export function TaskActivity({
  taskId,
  feed,
  filter,
  composerRef,
  onPosted,
}: TaskActivityProps) {
  const nowMs = useNowTick();
  const entries = (feed.data ?? []).filter(
    ({ comment }) =>
      filter === "all" ||
      (filter === "system"
        ? comment.kind === "system"
        : comment.kind !== "system"),
  );
  const notificationTarget = useMemo(
    () =>
      agentNotificationTarget((feed.data ?? []).map((entry) => entry.comment)),
    [feed.data],
  );

  return (
    <section aria-label="Activity">
      <div
        className={cn(
          "relative",
          entries.length > 0 &&
            "before:absolute before:bottom-1.5 before:left-[15px] before:top-1.5 before:w-px before:bg-border-hairline",
        )}
      >
        {feed.error ? (
          <div className="text-xs text-destructive">{feed.error}</div>
        ) : null}
        {entries.length === 0 && !feed.isLoading && !feed.error ? (
          <div className="text-xs text-muted-foreground">
            {filter === "all" ? "No activity yet." : "No matching activity."}
          </div>
        ) : null}
        {entries.map((entry) =>
          entry.comment.kind === "system" ? (
            <SystemEvent
              key={entry.comment.id}
              comment={entry.comment}
              nowMs={nowMs}
            />
          ) : (
            <CommentCard key={entry.comment.id} entry={entry} nowMs={nowMs} />
          ),
        )}
      </div>
      <CommentComposer
        taskId={taskId}
        notificationTarget={notificationTarget}
        composerRef={composerRef}
        onPosted={onPosted}
      />
    </section>
  );
}
