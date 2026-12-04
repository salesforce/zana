import { expect, it } from "vitest";
import { createCodexAppServerConnection, type CodexAppServerRequestResponder } from "./app-server-connection.js";

const CHILD = `
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
send({ jsonrpc: "2.0", id: 7, method: "item/tool/requestUserInput", params: {} });
send({ jsonrpc: "2.0", id: "a", method: "item/tool/requestUserInput", params: {} });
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

it("exposes the request id and lets a discarded request settle without writing a reply", async () => {
  const seen: Array<string | number> = [];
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
      resolveEcho();
    },
    onRequest(_method, _params, responder: CodexAppServerRequestResponder) {
      seen.push(responder.id);
      if (responder.id === 7) {
        responder.discard();
        responder.result({ stale: true });
        responder.error(-1, "stale");
        return;
      }
      responder.result({ ok: true });
    },
    onExit() {},
  });
  try {
    await echoed;
    expect(seen).toEqual([7, "a"]);
    expect(echoes).toEqual([{ jsonrpc: "2.0", id: "a", result: { ok: true } }]);
  } finally {
    await connection.kill();
  }
});
