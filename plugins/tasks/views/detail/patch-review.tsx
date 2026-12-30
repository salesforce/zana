import { FileDiff } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../../components/button";
import { TaskPicklist } from "../../components/task-picklists";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../vendor/shared-ui/components/ui/dialog";

type FileDiff = {
  path: string;
  lines: { text: string; type: ReturnType<typeof lineType> }[];
  added: number;
  removed: number;
};

function lineType(line: string, inHunk: boolean) {
  if (line.startsWith("diff --git") || line.startsWith("@@")) return "header";
  if (line.startsWith("+") && (inHunk || !line.startsWith("+++ ")))
    return "added";
  if (line.startsWith("-") && (inHunk || !line.startsWith("--- ")))
    return "removed";
  return "context";
}

function splitPatch(diff: string) {
  const files: FileDiff[] = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    const header = /^diff --git .+ b\/(.+)$/.exec(line);
    if (!files.length || header)
      files.push({
        path: header?.[1] ?? "Patch",
        lines: [],
        added: 0,
        removed: 0,
      });
    const file = files[files.length - 1]!;
    if (header) inHunk = false;
    if (line.startsWith("@@")) inHunk = true;
    const type = lineType(line, inHunk);
    file.lines.push({ text: line, type });
    if (type === "added" || type === "removed") file[type]++;
  }
  return files;
}

const colors = {
  header: "bg-surface-selected text-primary",
  added: "bg-success/15",
  removed: "bg-destructive/15",
  context: "",
};

export function PatchReview({
  diff,
  title,
  description,
  stale,
  onError,
}: {
  diff: string;
  title: string;
  description: string;
  stale?: boolean;
  onError: (message: string) => void;
}) {
  const files = useMemo(() => splitPatch(diff), [diff]);
  const [focus, setFocus] = useState("all");
  const [copied, setCopied] = useState(false);
  const visible =
    focus === "all" ? files : files.slice(Number(focus), Number(focus) + 1);
  return (
    <Dialog
      onOpenChange={() => {
        setFocus("all");
        setCopied(false);
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <FileDiff aria-hidden="true" /> View patch
        </Button>
      </DialogTrigger>
      <DialogContent
        className="flex min-w-0 flex-col"
        style={{ maxWidth: "min(920px,94vw)", maxHeight: "90dvh" }}
      >
        <DialogHeader>
          <DialogTitle className="truncate pr-6" title={title}>
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {stale && (
          <div
            role="alert"
            className="rounded-md bg-warning/10 p-2 text-sm text-warning"
          >
            Earlier task revision. Check the current task before using this
            patch.
          </div>
        )}
        {files.length > 1 && (
          <TaskPicklist
            ariaLabel="Show changed file"
            className="min-w-0 max-w-full"
            value={focus}
            onChange={setFocus}
            options={[
              { value: "all", label: "All files (" + files.length + ")" },
              ...files.map((file, i) => ({
                value: String(i),
                label: file.path,
              })),
            ]}
          />
        )}
        <div
          key={focus}
          className="min-h-0 min-w-0 space-y-3 overflow-y-auto"
          style={{ maxHeight: "54dvh" }}
        >
          {visible.map((file, i) => (
            <section
              key={i}
              className="overflow-hidden rounded-md border border-border"
            >
              <div className="flex min-w-0 items-center gap-3 border-b border-border bg-secondary px-3 py-2 text-xs">
                <span className="flex-1 truncate font-medium" title={file.path}>
                  {file.path}
                </span>
                <span className="tabular-nums text-success">+{file.added}</span>
                <span className="tabular-nums text-destructive">
                  −{file.removed}
                </span>
              </div>
              <pre
                tabIndex={0}
                aria-label={"Changes in " + file.path}
                className="m-0 overflow-x-auto py-1 font-mono text-xs leading-5"
              >
                {file.lines.map((line, index) => (
                  <span
                    key={index}
                    className={
                      "block min-h-5 w-max min-w-full px-3 " + colors[line.type]
                    }
                  >
                    {line.text}
                    {"\n"}
                  </span>
                ))}
              </pre>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button
            onClick={() =>
              void navigator.clipboard.writeText(diff).then(
                () => setCopied(true),
                () => onError("Copy failed."),
              )
            }
          >
            {copied
              ? "Copied"
              : files.length > 1
                ? "Copy full patch"
                : "Copy patch"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
