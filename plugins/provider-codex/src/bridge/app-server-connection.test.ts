import { expect, it } from "vitest";
import { createCodexAppServerConnection, type CodexAppServerRequestResponder } from "./app-server-connection.js";

const CHILD = `
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
for (const id of [7, "a", "b", "d", "c"]) send({ jsonrpc: "2.0", id, method: "item/tool/requestUserInput", params: {} });
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    send({ jsonrpc: "2.0", method: "echo", params: JSON.parse(buf.slice(0, i)) });
    buf = buf.slice(i + 1);
  }
});
`;

it("exposes the request id, writes live replies, and drops discarded or post-exit ones", async () => {
  const responders = new Map<string | number, CodexAppServerRequestResponder>();
  const echoes: Array<{ id?: string | number }> = [];
  let resolveEcho!: () => void;
  const echoed = new Promise<void>((resolve) => { resolveEcho = resolve; });
  const connection = createCodexAppServerConnection({
    command: process.execPath,
    args: ["-e", CHILD],
    cwd: process.cwd(),
    env: { ...process.env },
    recordThreadId: null,
    onNotification(method, params) {
      if (method !== "echo") return;
      echoes.push(params as { id?: string | number });
      if (echoes.length === 3) resolveEcho();
    },
    onRequest(_method, _params, responder: CodexAppServerRequestResponder) {
      responders.set(responder.id, responder);
      if (responder.id === 7) {
        responder.discard();
        responder.result({ stale: true });
        responder.error(-1, "stale");
      } else if (responder.id === "a") {
        responder.result({ ok: true });
      } else if (responder.id === "d") {
        responder.result(undefined);
      } else if (responder.id === "b") {
        responder.error(-32000, "declined");
      }
    },
    onExit() {},
  });
  try {
    await echoed;
    expect([...responders.keys()]).toEqual([7, "a", "b", "d", "c"]);
    expect(echoes).toEqual([
      { jsonrpc: "2.0", id: "a", result: { ok: true } },
      { jsonrpc: "2.0", id: "b", error: { code: -32000, message: "declined" } },
      { jsonrpc: "2.0", id: "d", result: null },
    ]);
  } finally {
    await connection.kill();
  }
  // Answering after the app-server exited must be a no-op, not a throw.
  expect(() => responders.get("c")!.result({ late: true })).not.toThrow();
  expect(() => responders.get("c")!.error(-1, "late")).not.toThrow();
});
