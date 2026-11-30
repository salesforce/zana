// Stand-in `cursor-agent` for e2e/squad-cursor-seat.spec.ts (#804). It is NOT the real Cursor CLI: it
// reproduces only what Zana relies on from a seat launch, and records it so the spec can assert it.
//
//  - logs its argv, cwd and the seat plugin directory it was handed (every file's contents and mode),
//    read at start because Zana removes the directory when the seat ends;
//  - runs the plugin's `sessionStart` hook the way Cursor does (`sh -c <command>` with CURSOR_PLUGIN_ROOT
//    set) and prints the persona text it returns;
//  - for every call in <LOG_DIR>/actions.json runs the plugin's `preToolUse` hook with Cursor's event
//    shape on stdin and records the reply, so a denied call is judged by main's real gate route;
//  - prints the tool names Cursor would give the plugin's MCP server, never the server URL.
//
// The spec writes this file with a first line that defines LOG_DIR, so the script needs no environment.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2026.01.23-e2e-stand-in'); process.exit(0); }
if (argv[0] === 'status') { console.log('Logged in as e2e@example.invalid'); process.exit(0); }
if (argv.includes('--list-models')) process.exit(0);

const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

const record = { argv, cwd: process.cwd(), pid: process.pid, home: process.env.HOME, files: {}, modes: {}, persona: null, calls: [], tools: [] };
const save = () => fs.writeFileSync(path.join(LOG_DIR, `seat-${process.pid}.json`), JSON.stringify(record, null, 2));

const pluginDir = option('--plugin-dir');
function walk(dir, rel) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const relative = rel ? `${rel}/${name}` : name;
    const info = fs.statSync(full);
    record.modes[relative] = (info.mode & 0o777).toString(8);
    if (info.isDirectory()) walk(full, relative);
    else record.files[relative] = fs.readFileSync(full, 'utf8');
  }
}

function runHook(entry, stdin) {
  const result = cp.spawnSync('sh', ['-c', entry.command], {
    input: stdin, encoding: 'utf8', timeout: 30_000, env: { ...process.env, CURSOR_PLUGIN_ROOT: pluginDir }
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

if (pluginDir) {
  record.pluginDir = pluginDir;
  walk(pluginDir, '');
  const manifest = JSON.parse(record.files['.cursor-plugin/plugin.json'] || '{}');
  const hooks = record.files['hooks/hooks.json'] ? JSON.parse(record.files['hooks/hooks.json']).hooks : {};
  if (record.files['mcp.json']) {
    for (const server of Object.keys(JSON.parse(record.files['mcp.json']).mcpServers || {})) {
      record.tools.push(`plugin-${manifest.name}-${server}-*`);
    }
  }
  for (const entry of hooks.sessionStart || []) {
    const out = runHook(entry, JSON.stringify({ hook_event_name: 'sessionStart', session_id: 'e2e' }));
    try { record.persona = JSON.parse(out.stdout).additional_context; } catch { record.persona = null; }
  }
  console.log('cursor-agent stand-in ready');
  console.log(`argv: ${argv.map((a) => (a === pluginDir ? '<plugin-dir>' : a)).join(' ')}`);
  if (record.persona) console.log(`persona context: ${record.persona}`);
  for (const tool of record.tools) console.log(`tool: ${tool}`);
  let actions = [];
  try { actions = JSON.parse(fs.readFileSync(path.join(LOG_DIR, 'actions.json'), 'utf8')); } catch { /* none requested */ }
  for (const action of actions) {
    let verdict = { permission: 'allow-no-gate' };
    for (const entry of hooks.preToolUse || []) {
      const out = runHook(entry, JSON.stringify({ tool_use_id: `e2e-${record.calls.length}`, tool_name: action.tool_name, tool_input: action.tool_input }));
      try { verdict = JSON.parse(out.stdout); } catch { verdict = { permission: 'deny', user_message: `unparseable gate reply: ${out.stdout.slice(0, 80)}` }; }
    }
    record.calls.push({ tool_name: action.tool_name, tool_input: action.tool_input, verdict });
    if (verdict.permission === 'deny') console.log(`DENIED ${action.tool_name}: ${verdict.user_message}`);
    else console.log(`ALLOWED ${action.tool_name}`);
  }
} else {
  console.log('cursor-agent stand-in ready (no plugin)');
}
save();
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 60_000);
