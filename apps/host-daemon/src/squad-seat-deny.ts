import type { LaunchProvider, SeatToolCall, SeatToolContext } from './harness/launch-provider.js';

/**
 * Persona denies enforced by main's native-tool gate (#804). A harness whose Squad seat declares
 * `commandDeny: 'gate'` relays every PreToolUse to main; main resolves the seat's persona from its own
 * live session record and calls {@link decideSeatDeny} before the plugin policy runs.
 *
 * This is a guardrail for an agent that follows its rules, not a sandbox. A shell command is matched by
 * word, so `sh -c`, absolute paths, `FOO=1 git push`, `git -C . push`, `a && git push`, `a; git push`
 * and newlines are all seen through, but an indirection the matcher cannot read (a variable holding the
 * command, a script file, an encoded payload) routes around a rule. The user docs say so.
 *
 * Pure: no I/O. Harness vocabulary never appears here (Rule 6); a provider maps its own tool names to
 * {@link SeatToolCall} through `canonicalToolName`.
 */

/** A persona `deniedTools` entry (Claude-style) parsed for the gate. */
export type SeatDenyEntry =
  /** `Bash` (any command) or `Bash(<words>:*)`; `words` is empty for any command. */
  | { readonly entry: string; readonly kind: 'shell'; readonly words: readonly string[] }
  /** `Write`, `Edit`, `MultiEdit` or `NotebookEdit` with no path scope: any file change. */
  | { readonly entry: string; readonly kind: 'write' }
  /** `mcp__<server>` or `mcp__<server>__<tool>`; `tool` is undefined for a whole server. */
  | { readonly entry: string; readonly kind: 'mcp'; readonly server: string; readonly tool?: string }
  /** Anything the gate cannot express on any harness (path-scoped, wildcard, a tool with no gate vocabulary). */
  | { readonly entry: string; readonly kind: 'unsupported'; readonly reason: string };

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const BASH_ENTRY = /^Bash\((.*)\)$/s;
const MCP_ENTRY = /^mcp__(.+?)(?:__(.+))?$/s;
const PATH_SCOPED_WRITE = /^(Write|Edit|MultiEdit|NotebookEdit)\(/;

/** Parse persona `deniedTools` into gate entries. Never throws; an unreadable entry is `unsupported`. */
export function parseSeatDenyEntries(deniedTools: readonly string[] | undefined): SeatDenyEntry[] {
  return (deniedTools ?? []).map((raw) => parseSeatDenyEntry(raw));
}

function parseSeatDenyEntry(raw: string): SeatDenyEntry {
  const entry = raw.trim();
  if (entry === 'Bash') return { entry: raw, kind: 'shell', words: [] };
  const bash = entry.match(BASH_ENTRY);
  if (bash) {
    let inner = bash[1]!.trim();
    if (inner.endsWith(':*')) inner = inner.slice(0, -2);
    else if (inner.endsWith(' *')) inner = inner.slice(0, -2);
    if (inner.includes('*')) return { entry: raw, kind: 'unsupported', reason: 'a wildcard inside a command is not supported' };
    const words = inner.split(/\s+/).filter((word) => word.length > 0);
    // `Bash(:*)` and `Bash()` name no command; refuse rather than guess "everything".
    if (words.length === 0) return { entry: raw, kind: 'unsupported', reason: 'it names no command' };
    return { entry: raw, kind: 'shell', words };
  }
  if (WRITE_TOOLS.has(entry)) return { entry: raw, kind: 'write' };
  const mcp = entry.match(MCP_ENTRY);
  if (mcp) {
    const tool = mcp[2];
    return { entry: raw, kind: 'mcp', server: mcp[1]!, ...(tool !== undefined && tool !== '*' ? { tool } : {}) };
  }
  if (PATH_SCOPED_WRITE.test(entry)) {
    return { entry: raw, kind: 'unsupported', reason: 'a path-scoped file deny is not supported' };
  }
  return { entry: raw, kind: 'unsupported', reason: 'it has no equivalent tool the gate can recognise' };
}

/**
 * The reason a seat whose persona has these denies cannot run, or undefined when every entry is
 * enforceable (OD9). Names the first offending entry and the harness.
 */
export function seatDenyRefusal(
  deniedTools: readonly string[] | undefined,
  provider: Pick<LaunchProvider, 'unmappableSeatDeny'>,
  harnessLabel: string
): string | undefined {
  for (const entry of parseSeatDenyEntries(deniedTools)) {
    const reason = entry.kind === 'unsupported' ? entry.reason : provider.unmappableSeatDeny?.(entry);
    if (reason) return `its persona denies "${entry.entry}" and ${harnessLabel} cannot enforce that (${reason})`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Shell command reading

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);
/** Commands that run the command that follows them; the following command is what the deny judges. */
const WRAPPERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'sudo', 'doas', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs', 'builtin', 'setsid']);
/** Wrapper options that take a separate value word. */
const WRAPPER_VALUE_OPTIONS = new Set(['-u', '-g', '-C', '-U', '-n', '-s', '-k']);
/** Shell grammar words that may precede a command in a segment. */
const CONTROL_WORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'fi', 'while', 'until', 'do', 'done']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;
const MAX_NESTING = 4;
const MAX_SEGMENTS = 256;
/** A pseudo-command meaning the line was too long or too deeply nested to read in full; it matches every deny. */
const ANALYSIS_LIMIT = '\u0000analysis-limit';

function baseName(word: string): string {
  const index = word.lastIndexOf('/');
  return index >= 0 ? word.slice(index + 1) : word;
}

/** Split a command line into segments of unquoted words (quotes and escapes removed). */
function tokenize(input: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && i + 1 < input.length && '"\\$`'.includes(input[i + 1]!)) {
        word += input[i + 1];
        i += 1;
      } else if (char === '`' || char === '(' || char === ')') {
        // `$(cmd)` and backticks run inside double quotes; start a new segment so cmd is read too.
        endSegment();
        inWord = true;
      } else word += char;
      continue;
    }
    if (char === '\\') {
      if (input[i + 1] === '\n') i += 1;
      else if (i + 1 < input.length) {
        word += input[i + 1];
        inWord = true;
        i += 1;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\r') endWord();
    else if (';&|\n()`'.includes(char)) endSegment();
    else {
      word += char;
      inWord = true;
    }
  }
  endSegment();
  // One more than the cap, so the caller can tell the line was cut rather than read in full.
  return segments.slice(0, MAX_SEGMENTS + 1);
}

/** Drop leading grammar words, `NAME=value` assignments and wrapper commands from one segment. */
function stripPrefixes(tokens: string[]): string[] {
  let rest = tokens;
  for (let guard = 0; guard < 16 && rest.length > 0; guard += 1) {
    const head = rest[0]!;
    if (CONTROL_WORDS.has(head) || ASSIGNMENT.test(head)) {
      rest = rest.slice(1);
    } else if (WRAPPERS.has(baseName(head))) {
      const wrapper = baseName(head);
      let index = 1;
      while (index < rest.length) {
        const next = rest[index]!;
        if (next.startsWith('-')) index += WRAPPER_VALUE_OPTIONS.has(next) ? 2 : 1;
        else if (wrapper === 'env' && ASSIGNMENT.test(next)) index += 1;
        else if (wrapper === 'timeout' && /^\d+[smhd]?$/.test(next)) index += 1;
        else break;
      }
      rest = rest.slice(index);
    } else break;
  }
  return rest;
}

/** Every simple command a command line runs, seeing through wrappers, `sh -c` and `eval`. */
export function simpleCommands(command: string, depth = 0): string[][] {
  const found: string[][] = [];
  const segments = tokenize(command);
  // A line past the cap is not read past it: a denied command after many harmless ones must not slip by.
  if (segments.length > MAX_SEGMENTS) found.push([ANALYSIS_LIMIT]);
  for (const segment of segments.slice(0, MAX_SEGMENTS)) {
    const tokens = stripPrefixes(segment);
    if (tokens.length === 0) continue;
    found.push(tokens);
    const program = baseName(tokens[0]!);
    if (depth >= MAX_NESTING) {
      if (SHELLS.has(program) || program === 'eval') found.push([ANALYSIS_LIMIT]);
      continue;
    }
    if (SHELLS.has(program)) {
      const flag = tokens.findIndex((token, index) => index > 0 && SHELL_COMMAND_FLAG.test(token));
      if (flag > 0 && tokens[flag + 1] !== undefined) found.push(...simpleCommands(tokens[flag + 1]!, depth + 1));
    } else if (program === 'eval') {
      found.push(...simpleCommands(tokens.slice(1).join(' '), depth + 1));
    }
  }
  return found;
}

/**
 * True when `tokens` is a call of `words[0]` whose leading arguments are `words.slice(1)` in order.
 * Option words (and one value after an unmatched option, as in `git -C . push`) may sit between.
 */
function commandStartsWith(tokens: readonly string[], words: readonly string[]): boolean {
  if (tokens[0] === ANALYSIS_LIMIT) return true;
  if (baseName(tokens[0]!) !== baseName(words[0]!)) return false;
  const wanted = words.slice(1);
  let matched = 0;
  let afterOption = false;
  for (const token of tokens.slice(1)) {
    if (matched === wanted.length) break;
    if (token === wanted[matched]) {
      matched += 1;
      afterOption = false;
    } else if (token.startsWith('-')) {
      afterOption = !token.includes('=');
    } else if (afterOption) {
      afterOption = false;
    } else {
      return false;
    }
  }
  return matched === wanted.length;
}

/** True when the shell command line runs a command the shell entry names. */
export function shellCommandMatches(command: string, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  return simpleCommands(command).some((tokens) => commandStartsWith(tokens, words));
}

// ---------------------------------------------------------------------------------------------
// Decision

/** Joined MCP names (`<server>_<tool>`) replace characters outside this set with `_`. */
export function sanitizeMcpName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

function mcpEntryMatches(entry: Extract<SeatDenyEntry, { kind: 'mcp' }>, call: Extract<SeatToolCall, { kind: 'mcp' }>): boolean {
  if (call.server !== undefined) {
    return call.server === entry.server && (entry.tool === undefined || call.tool === entry.tool);
  }
  if (call.qualifiedName !== undefined) {
    const server = sanitizeMcpName(entry.server);
    return entry.tool === undefined
      ? call.qualifiedName.startsWith(`${server}_`)
      : call.qualifiedName === `${server}_${sanitizeMcpName(entry.tool)}`;
  }
  // The harness names no server: a server-scoped deny cannot be judged, so the call is denied.
  return true;
}

function entryMatches(entry: SeatDenyEntry, call: SeatToolCall): boolean {
  switch (entry.kind) {
    case 'shell': return call.kind === 'shell' && shellCommandMatches(call.command, entry.words);
    case 'write': return call.kind === 'write';
    case 'mcp': return call.kind === 'mcp' && mcpEntryMatches(entry, call);
    // An unsupported entry is refused at preflight; reaching here (edited persona) denies everything.
    case 'unsupported': return call.kind !== 'safe';
  }
}

export interface SeatDenyDecisionInput {
  readonly provider: Pick<LaunchProvider, 'canonicalToolName'>;
  readonly deniedTools: readonly string[] | undefined;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly context?: SeatToolContext;
}

/**
 * A deny for a call a seat's persona forbids, or null to let the call continue to the plugin policy.
 * Fails closed: a provider with no vocabulary, or a tool name it does not recognise, is denied (the
 * reason names the tool so a vocabulary gap is visible). A persona with no denies is never gated.
 */
export function decideSeatDeny(input: SeatDenyDecisionInput): { reason: string } | null {
  const entries = parseSeatDenyEntries(input.deniedTools);
  if (entries.length === 0) return null;
  const call = input.provider.canonicalToolName?.(input.toolName, input.input, input.context);
  if (!call) return { reason: `persona denies apply to this Squad seat and ${JSON.stringify(input.toolName)} is not a tool the gate recognises` };
  if (call.kind === 'safe') return null;
  const hit = entries.find((entry) => entryMatches(entry, call));
  return hit ? { reason: `persona denies ${hit.entry}` } : null;
}
