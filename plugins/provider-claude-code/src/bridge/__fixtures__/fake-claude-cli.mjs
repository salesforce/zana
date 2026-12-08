// A stand-in for the `claude` CLI in stream-json mode, driven by a JSON step
// script (FAKE_CLAUDE_SCRIPT). Every stdin line, plus argv and selected env,
// is appended to FAKE_CLAUDE_RECORD so tests can assert on the client's wire.
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";

const steps = JSON.parse(readFileSync(process.env.FAKE_CLAUDE_SCRIPT, "utf8"));
const recordFile = process.env.FAKE_CLAUDE_RECORD;
const record = (value) => {
  if (recordFile) appendFileSync(recordFile, `${JSON.stringify(value)}\n`);
};
const argv = process.argv.slice(2);
// What the client wrote for each path-valued config flag, read at start-up as
// the real CLI does.
const configFiles = {};
for (const flag of ["--mcp-config", "--settings"]) {
  const at = argv.indexOf(flag);
  if (at < 0) continue;
  const file = argv[at + 1];
  try {
    configFiles[flag] = { path: file, mode: statSync(file).mode & 0o777, json: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    configFiles[flag] = { path: file, unreadable: true };
  }
}
record({
  argv,
  entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
  cwd: process.cwd(),
  configFiles,
});

const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const responders = new Map();
const lineWaiters = [];
const replyWaiters = new Map();
const backlog = [];
let stdinEnded = false;
const endWaiters = [];
let requestSerial = 0;

function deliver(message) {
  if (message.type === "control_response") {
    const waiter = replyWaiters.get(message.response?.request_id);
    if (waiter) {
      replyWaiters.delete(message.response.request_id);
      waiter(message);
      return;
    }
  }
  if (message.type === "control_request" && message.request?.subtype !== "initialize") {
    const responder = responders.get(message.request.subtype);
    if (responder) {
      if (responder.silent) return;
      if (responder.exit !== undefined) process.exit(responder.exit);
      write({
        type: "control_response",
        response: responder.error !== undefined
          ? { subtype: "error", request_id: message.request_id, error: responder.error }
          : { subtype: "success", request_id: message.request_id, ...(responder.response === undefined ? {} : { response: responder.response }) },
      });
      return;
    }
  }
  const index = lineWaiters.findIndex((waiter) => waiter.match(message));
  if (index >= 0) {
    const [waiter] = lineWaiters.splice(index, 1);
    waiter.resolve(message);
    return;
  }
  backlog.push(message);
}

function nextMatching(match) {
  const index = backlog.findIndex(match);
  if (index >= 0) return Promise.resolve(backlog.splice(index, 1)[0]);
  if (stdinEnded) return Promise.reject(new Error("stdin ended"));
  return new Promise((resolve, reject) => lineWaiters.push({ match, resolve, reject }));
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  record(message);
  deliver(message);
}).on("close", () => {
  stdinEnded = true;
  for (const waiter of lineWaiters.splice(0)) waiter.reject(new Error("stdin ended"));
  for (const resolve of endWaiters.splice(0)) resolve();
});

const DEFAULT_INIT = {
  commands: [],
  agents: [],
  models: [
    { value: "default", resolvedModel: "claude-opus-test", displayName: "Default", description: "Default model", supportedEffortLevels: ["low", "medium", "high"] },
  ],
  account: { email: "user@example.com", subscriptionType: "pro", tokenSource: "claude.ai", apiKeySource: "none", apiProvider: "firstParty" },
  pid: 1,
  claude_code_version: "0.0.0-fake",
};

async function run() {
  for (const step of steps) {
    if (step.respondControl) {
      responders.set(step.respondControl.subtype, step.respondControl);
    } else if (step.expect === "initialize") {
      const init = await nextMatching((m) => m.type === "control_request" && m.request?.subtype === "initialize");
      if (step.silent) continue;
      write({ type: "control_response", response: { subtype: "success", request_id: init.request_id, response: step.response ?? DEFAULT_INIT } });
    } else if (step.expect === "user") {
      await nextMatching((m) => m.type === "user");
    } else if (step.send) {
      write(step.send);
    } else if (step.raw !== undefined) {
      process.stdout.write(step.raw);
    } else if (step.rawRepeat) {
      process.stdout.write(step.rawRepeat.char.repeat(step.rawRepeat.count));
    } else if (step.request) {
      const requestId = step.requestId ?? `cli-${requestSerial++}`;
      const reply = new Promise((resolve) => replyWaiters.set(requestId, resolve));
      write({ type: "control_request", request_id: requestId, request: step.request });
      if (step.cancelAfterMs !== undefined) {
        setTimeout(() => write({ type: "control_cancel_request", request_id: requestId }), step.cancelAfterMs);
        continue;
      }
      if (step.noWait) continue;
      await reply;
    } else if (step.stderr !== undefined) {
      process.stderr.write(step.stderr);
    } else if (step.sleepMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, step.sleepMs));
    } else if (step.exit !== undefined) {
      process.exit(step.exit);
    } else if (step.exitOnStdinEnd !== undefined) {
      if (!stdinEnded) await new Promise((resolve) => endWaiters.push(resolve));
      process.exit(step.exitOnStdinEnd);
    } else if (step.hang) {
      process.on("SIGTERM", () => {});
      await new Promise(() => {});
    }
  }
  if (!stdinEnded) await new Promise((resolve) => endWaiters.push(resolve));
  process.exit(0);
}

run().catch((error) => {
  process.stderr.write(`fake-claude: ${error.message}\n`);
  process.exit(stdinEnded ? 0 : 9);
});
