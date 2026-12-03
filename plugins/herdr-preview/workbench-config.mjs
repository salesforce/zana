import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import * as toml from 'smol-toml';

// Named workbenches use a private copy; Herdr can read and write its settings
// without modifying the personal config.
export function configPaths(env) {
  const home = env.HOME || homedir();
  const configHome = isAbsolute(env.XDG_CONFIG_HOME || '') ? env.XDG_CONFIG_HOME : join(home, '.config');
  const stateHome = isAbsolute(env.XDG_STATE_HOME || '') ? env.XDG_STATE_HOME : join(home, '.local', 'state');
  return {
    source: isAbsolute(env.HERDR_CONFIG_PATH || '') ? env.HERDR_CONFIG_PATH : join(configHome, 'herdr', 'config.toml'),
    target: join(stateHome, 'zana', 'herdr-workbench', 'config.toml'),
  };
}

async function boundedConfig(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('Herdr config must be a regular file smaller than 512 KiB.');
    const bytes = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const result = await file.read(bytes, read, bytes.length - read, read);
      if (!result.bytesRead) break;
      read += result.bytesRead;
    }
    if (read > stat.size) throw new Error('Herdr config changed while opening the workbench. Try again.');
    return bytes.subarray(0, read).toString('utf8');
  } finally { await file.close(); }
}

export async function prepareConfig(paths) {
  const source = await boundedConfig(paths.source).catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  let parsed;
  try { parsed = toml.parse(source); } catch { throw new Error('Check your Herdr configuration with herdr config check before opening the workbench.'); }
  if (parsed.theme !== undefined && Object.prototype.toString.call(parsed.theme) !== '[object Object]') {
    throw new Error('Herdr expects [theme] to be a TOML table. Check your Herdr configuration with herdr config check.');
  }
  let content = parsed.onboarding === false ? source
    : parsed.onboarding === undefined ? 'onboarding = false\n' + source : toml.stringify({ ...parsed, onboarding: false });
  if (parsed.theme === undefined) {
    content += '\n[theme]\nname = "terminal"\n';
  } else if (Object.keys(parsed.theme).length === 0) {
    // The stock config ships an empty [theme]. Inline and quoted tables are
    // equivalent, so update the parsed table without introducing a duplicate.
    content = toml.stringify({ ...parsed, onboarding: false, theme: { name: 'terminal' } });
  }
  try { if ((await boundedConfig(paths.target)) === content) return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(dirname(paths.target), { recursive: true, mode: 0o700 });
  const temp = paths.target + '.' + randomUUID();
  try {
    await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
    await rename(temp, paths.target);
  } finally { await rm(temp, { force: true }); }
}

const paneBindings = {
  splitRight: ['split_vertical', 'prefix+v'],
  splitBelow: ['split_horizontal', 'prefix+minus'],
  toggleZoom: ['zoom', 'prefix+z'],
};
const namedKey = { minus: '-', plus: '+', space: ' ', enter: '\r', esc: '\x1b', tab: '\t', backspace: '\x7f' };
const functionKey = ['P', 'Q', 'R', 'S', 15, 17, 18, 19, 20, 21, 23, 24];
function keyBytes(binding) {
  if (typeof binding !== 'string' || !binding) return;
  const parts = binding.toLowerCase().split('+');
  const key = parts.pop();
  if (parts.some(p => !['ctrl','shift','alt'].includes(p))) return;
  const ctrl = parts.includes('ctrl'), shift = parts.includes('shift'), alt = parts.includes('alt');
  const match = /^f([1-9]|1[0-2])$/.exec(key);
  if (match) {
    const code = functionKey[Number(match[1]) - 1], mod = 1 + Number(shift) + 2 * Number(alt) + 4 * Number(ctrl);
    if (typeof code === 'number') return '\x1b[' + code + (mod === 1 ? '' : ';' + mod) + '~';
    return mod === 1 ? '\x1bO' + code : '\x1b[1;' + mod + code;
  }
  let ch = namedKey[key] ?? key;
  if (ch.length !== 1 || (ctrl && shift) || (shift && !/[a-z]/.test(ch))) return;
  if (ctrl) {
    if (!/^[a-z@[\\\]^_]$/i.test(ch)) return;
    ch = String.fromCharCode(ch.toUpperCase().charCodeAt(0) & 31);
  } else if (shift) ch = ch.toUpperCase();
  return (alt ? '\x1b' : '') + ch;
}

// Use the user's native bindings wherever the PTY can express them. An
// unbound action or a hardware-only chord gets a spare native function-key
// binding in this agent's private config. The user's own config stays intact.
export async function agentConfig(source, target) {
  const original = await boundedConfig(source);
  const config = toml.parse(original), keys = config.keys ??= {};
  const taken = JSON.stringify(keys).toLowerCase();
  const takenF = new Set([...(taken.matchAll(/\bf(1[0-2]|[1-9])\b/g))].map(m => Number(m[1])));
  const controls = {};
  let patched = false;
  for (const [name, [field, fallback]] of Object.entries(paneBindings)) {
    const binding = keys[field] ?? (field === 'zoom' ? keys.fullscreen : undefined) ?? fallback;
    const prefix = typeof binding === 'string' && binding.startsWith('prefix+');
    const first = prefix ? keyBytes(keys.prefix ?? 'ctrl+b') : '';
    const key = keyBytes(prefix ? binding.slice(7) : binding);
    if (first !== undefined && key) { controls[name] = first + key; continue; }
    const spare = [12,11,10,9,8,7,6,5,4,3,2,1].find(f => !takenF.has(f));
    if (!spare) continue;
    takenF.add(spare);
    keys[field] = 'ctrl+alt+shift+f' + spare;
    if (field === 'zoom') delete keys.fullscreen;
    controls[name] = keyBytes(keys[field]);
    patched = true;
  }
  await writeFile(target, patched ? toml.stringify(config) : original, { mode: 0o600, flag: 'wx' });
  return controls;
}
