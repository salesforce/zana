import { session } from './fixture.mjs';
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
const require = createRequire(import.meta.url);
const [driver, arm, seed, log, prompt] = process.argv.slice(2);
const emit = (v) => appendFileSync(log, JSON.stringify(v) + '\n');
const { dynamicTools, call, resource } = await session(dirname(log), arm, Number(seed), emit);
emit({
  toolCount: dynamicTools.length,
  schemaBytes: Buffer.byteLength(JSON.stringify(dynamicTools)),
  instructionBytes: Buffer.byteLength(resource.instructions ?? ''),
});
if (driver === 'codex') {
  const p = require('node:child_process').spawn(
    'codex',
    [
      'app-server',
      '--stdio',
      '-c',
      'features.multi_agent=false',
      '-c',
      'features.shell_tool=false',
      '-c',
      'features.memories=false',
      '-c',
      'web_search="disabled"',
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  let model = '',
    answer = '',
    usage,
    status = '';
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    void resource.close();
    console.log(JSON.stringify({ model, answer, usage, status }));
    p.stdin.end();
    p.kill();
    setTimeout(() => p.kill('SIGKILL'), 1200).unref();
  };
  p.on('exit', finish);
  p.stdin.on('error', finish);
  require('node:readline')
    .createInterface({ input: p.stdout })
    .on('line', async (l) => {
      const x = JSON.parse(l),
        m = x.method,
        a = x.params,
        r = x.result;
      if (x.error) {
        status = 'rpc_error';
        return finish();
      }
      if (!m && x.id === 1) {
        send({ method: 'initialized', params: {} });
        send({
          method: 'thread/start',
          id: 2,
          params: {
            cwd: process.cwd(),
            sandbox: 'read-only',
            approvalPolicy: 'never',
            ephemeral: true,
            dynamicTools,
            developerInstructions: resource.instructions,
          },
        });
      }
      if (!m && x.id === 2) {
        model = r.model;
        send({
          method: 'turn/start',
          id: 3,
          params: {
            threadId: r.thread.id,
            effort: 'low',
            input: [{ type: 'text', text: prompt, text_elements: [] }],
          },
        });
      }
      if (m && x.id != null) {
        if (m !== 'item/tool/call')
          return send({ id: x.id, error: { code: -32601, message: 'Unavailable' } });
        return send({ id: x.id, result: await call(a) });
      }
      if (m === 'thread/tokenUsage/updated') usage = a.tokenUsage.total;
      if (m === 'item/completed' && a.item.type === 'agentMessage') answer = a.item.text;
      if (m === 'turn/completed') {
        status = a.turn.status;
        finish();
      }
    });
  send({
    id: 1,
    method: 'initialize',
    params: {
      clientInfo: { name: 'zana_tool_experiment', version: '1.0' },
      capabilities: { experimentalApi: true },
    },
  });
} else {
  const tools = dynamicTools.map(({ type, ...spec }) => spec);
  require('node:readline')
    .createInterface({ input: process.stdin })
    .on('line', async (line) => {
      const { method, id, params } = JSON.parse(line);
      if (id === undefined) return;
      let result;
      if (method === 'initialize')
        result = {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'zanabench', version: '1.0.0' },
          instructions: resource.instructions,
        };
      else if (method === 'tools/list') result = { tools };
      else if (method === 'tools/call') {
        const v = await call({
          callId: 'case-' + id,
          tool: params.name,
          arguments: params.arguments || {},
        });
        result = { isError: !v.success, content: [{ type: 'text', text: v.contentItems[0].text }] };
      } else result = {};
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
}
