import { ModelDiscoveryCache } from './model-discovery-cache.js';
import { spawnProbe } from './probe-spawn.js';
import type { HarnessModelTarget } from '@zana-ai/zcc-domain/harness-adapter';
import { CURSOR_EVIDENCE_VERSION } from './cursor/provider.js';

const REQUEST_TIMEOUT_MS = 8_000;
const MODEL_LINE_PATTERN = /^(\S+) - (.+)$/;
// Grok Build lists bullets: `  * default (default)`, `  - grok-4.6` and `  * grok-4.7 (default)`. A `-` or `*` marker is
// required so a prose line ("Available models:", "Error (not logged in)") is never read as an id.
const GROK_BULLET_LINE_PATTERN = /^[-*]\s+(\S+)(?: \((.+)\))?$/;

function parseModelLine(line: string): { id: string; displayName: string } | undefined {
  const text = line.trim();
  const match = MODEL_LINE_PATTERN.exec(text) ?? GROK_BULLET_LINE_PATTERN.exec(text);
  if (!match) return undefined;
  const [, id, note] = match;
  // `(default)` / `(current)` mark a row; they are not its name.
  return { id, displayName: note && !/^(?:default|current)$/i.test(note) ? note : id };
}
const EFFORT_TOKENS = [
  'extra-high',
  'medium',
  'xhigh',
  'high',
  'low',
  'max',
  'none'
] as const;
const FAST_TAIL = '-fast';
const THINKING_TOKEN = 'thinking';
// One `--list-models` spawn per binary: the raw stdout is cached once and both the folded catalog and the id list
// are derived from it (an empty or failed listing is never cached, so it stays retryable).
const listingCache = new ModelDiscoveryCache<string>();
export const invalidateCursorModels = () => { listingCache.clear(); };

/** Every model id a `--list-models` listing names (the catalog above folds effort variants; an explicit id may be any of them). */
export function cursorModelIdsFromListOutput(stdout: string): readonly string[] {
  const ids = new Set<string>();
  for (const line of stdout.split('\n')) {
    const parsed = parseModelLine(line);
    if (parsed) ids.add(parsed.id);
  }
  return [...ids];
}

export function cursorModelsFromListOutput(stdout: string): readonly HarnessModelTarget[] {
  const families = new Map<string, Array<{ id: string; label: string; effort: string | undefined }>>();
  for (const line of stdout.split('\n')) {
    const parsed = parseModelLine(line);
    if (!parsed) continue;
    const { id, displayName } = parsed;
    const { familyKey, effort } = splitCursorVariant(id);
    const members = families.get(familyKey) ?? [];
    members.push({ id, label: cleanCursorDisplayName(displayName, effort), effort });
    families.set(familyKey, members);
  }
  return [...families.values()].flatMap((members) => {
    const chosen =
      members.find((member) => member.effort === 'medium')
      ?? members.find((member) => member.effort !== 'none')
      ?? members[0];
    return chosen
      ? [{
          id: chosen.id,
          label: chosen.label,
          scope: ['local'] as const,
          evidenceVersion: CURSOR_EVIDENCE_VERSION
        }]
      : [];
  });
}

function listModelsOutput(binary: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const { child } = spawnProbe(binary, ['--list-models'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    if (!child) {
      resolve('');
      return;
    }
    let stdout = '';
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill();
      resolve(value);
    };
    const timeout = setTimeout(() => finish(''), REQUEST_TIMEOUT_MS);
    child.once('error', () => finish(''));
    child.once('exit', () => finish(stdout));
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
  });
}

async function cachedListing(binary: string, cacheKey: string): Promise<string> {
  const [stdout = ''] = await listingCache.discover(cacheKey, async () => {
    const out = await listModelsOutput(binary);
    return out ? [out] : [];
  });
  return stdout;
}

export async function discoverCursorModels(binary: string, cacheKey = binary): Promise<readonly HarnessModelTarget[]> {
  return cursorModelsFromListOutput(await cachedListing(binary, cacheKey));
}

/** All ids the binary lists (empty when the listing is unavailable). */
export async function discoverCursorModelIds(binary: string, cacheKey = binary): Promise<readonly string[]> {
  return cursorModelIdsFromListOutput(await cachedListing(binary, cacheKey));
}

function splitCursorVariant(id: string): { familyKey: string; effort: string | undefined } {
  let rest = id;
  if (rest.endsWith(FAST_TAIL)) rest = rest.slice(0, -FAST_TAIL.length);
  if (rest.endsWith(`-${THINKING_TOKEN}`)) {
    rest = rest.slice(0, -(THINKING_TOKEN.length + 1));
  } else if (rest.includes(`-${THINKING_TOKEN}-`)) {
    rest = rest.replace(`-${THINKING_TOKEN}-`, '-');
  }
  for (const token of EFFORT_TOKENS) {
    if (rest.endsWith(`-${token}`)) {
      return { familyKey: rest.slice(0, -(token.length + 1)), effort: token };
    }
  }
  return { familyKey: rest, effort: undefined };
}

function cleanCursorDisplayName(name: string, effort: string | undefined): string {
  const effortWord = effortDisplayWord(effort);
  const stripped = effortWord
    ? name.replace(new RegExp(`(^|\\s)${effortWord}(?=\\s|$)`), '$1')
    : name;
  return stripped
    .replace(/\s*\((?:NO ZDR|default|current)\)/gi, '')
    .replace(/(^|\s)(?:1M|Thinking)(?=\s|$)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function effortDisplayWord(effort: string | undefined): string | undefined {
  if (!effort) return undefined;
  if (effort === 'extra-high' || effort === 'xhigh') return 'Extra High';
  if (effort === 'medium') return 'Medium';
  if (effort === 'high') return 'High';
  if (effort === 'low') return 'Low';
  if (effort === 'max') return 'Max';
  if (effort === 'none') return 'None';
  return undefined;
}
