import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectCwd } from '@zana-ai/zcc-domain/path-encoding';
import { FORCED_RESCAN_MIN_INTERVAL_MS, NativeConversationIndex } from './native-conversation-index.js';
import { claudeHistoryFormat } from './harness/claude/history.js';
import { codexHistoryFormat } from './harness/codex/history.js';

let home: string; let project: string; let clock = 1_000_000;
let claudeIndexPath: string; let codexIndexPath: string;
let claudeIndex: NativeConversationIndex; let codexIndex: NativeConversationIndex;
const id = '12345678-1234-1234-1234-123456789012';
const otherId = '12345678-1234-1234-1234-123456789013';
const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'native-history-')); project = join(home, 'project');
  await mkdir(project);
  claudeIndexPath = join(home, '.zcc', 'claude.json');
  codexIndexPath = join(home, '.zcc', 'codex.json');
  clock = 1_000_000;
  claudeIndex = new NativeConversationIndex(claudeHistoryFormat(home), claudeIndexPath, () => clock);
  codexIndex = new NativeConversationIndex(codexHistoryFormat(home), codexIndexPath);
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
async function claude(cwd = project, uuid = id, extra = '') {
  const path = join(home, '.claude', 'projects', encodeProjectCwd(cwd), `${uuid}.jsonl`);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, lines({ cwd, message: { role: 'user', content: 'Find the history' } }, { message: { role: 'assistant', content: [{ type: 'text', text: 'Here it is' }, { type: 'tool_use', input: 'secret tool payload' }] } }, { type: 'custom-title', customTitle: 'Saved title' }) + extra);
  return path;
}
async function codex(cwd = project, uuid = id) {
  const path = join(home, '.codex', 'sessions', '2026', '09', '22', `rollout-${uuid}.jsonl`);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, lines({ type: 'session_meta', payload: { id: uuid, cwd } }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue my Codex work' }] } }, { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Saved answer' }] } }));
  return path;
}

it('indexes native stores across a restart, preserves titles and reads text without tool/system payloads', async () => {
  await claude(); await codex();
  expect((await claudeIndex.list(project, 40))[0]).toMatchObject({ id, title: 'Saved title' });
  expect((await codexIndex.list(project, 40))[0].title).toBe('Continue my Codex work');
  expect((await claudeIndex.transcript(project, id)).messages).toEqual([{ role: 'user', text: 'Find the history' }, { role: 'assistant', text: 'Here it is' }]);
  const restarted = new NativeConversationIndex(codexHistoryFormat(home), codexIndexPath);
  expect((await restarted.list(project, 40))[0].id).toBe(id);
  expect((await restarted.transcript(project, id)).messages[1].text).toBe('Saved answer');
  expect((await stat(codexIndexPath)).mode & 0o777).toBe(0o600);
  expect(await readFile(codexIndexPath, 'utf8')).not.toContain('Saved answer');
});

it('rejects cross-project transcripts, changed identities, missing files and native-store escapes', async () => {
  const other = join(home, 'other'); await mkdir(other);
  const path = await claude(other);
  expect(await claudeIndex.list(project, 40)).toEqual([]);
  const codexPath = await codex();
  await codexIndex.list(project, 40);
  expect((await codexIndex.transcript(other, id)).unavailableReason).toBeTruthy();
  await codex(other);
  expect((await codexIndex.transcript(project, id)).unavailableReason).toBeTruthy();
  await rm(codexPath);
  expect((await codexIndex.transcript(project, id)).unavailableReason).toBeTruthy();
  await symlink(path, codexPath);
  expect((await codexIndex.transcript(project, id)).unavailableReason).toBeTruthy();
});

it('ignores symlink entries, malformed metadata and corrupt indexes, and handles absent native stores', async () => {
  expect(await codexIndex.list(project, 40)).toEqual([]);
  await mkdir(join(home, '.zcc'), { recursive: true });
  await writeFile(claudeIndexPath, 'broken');
  const path = await claude();
  await symlink(path, path.replace(id, otherId));
  await writeFile(path.replace(id, 'bad-id'), '{bad json}\n');
  const rebuilt = new NativeConversationIndex(claudeHistoryFormat(home), claudeIndexPath);
  expect(await rebuilt.list(project, 40)).toHaveLength(1);
  expect((await rebuilt.transcript(project, 'missing')).unavailableReason).toBeTruthy();
});

it('serializes concurrent indexing, applies limits and reuses a fresh scan', async () => {
  await claude(); await claude(project, otherId); await codex();
  const [claudeRows, codexRows] = await Promise.all([claudeIndex.list(project, 1), codexIndex.list(project, 40)]);
  expect(claudeRows).toHaveLength(1); expect(codexRows).toHaveLength(1);
  expect(await claudeIndex.list(project, 40)).toHaveLength(2);
  expect(JSON.parse(await readFile(claudeIndexPath, 'utf8'))).toHaveLength(2);
  expect(JSON.parse(await readFile(codexIndexPath, 'utf8'))).toHaveLength(1);
});

it('bounds large previews, skips malformed lines and caps message text', async () => {
  const path = await claude(project, id, lines({ message: { role: 'assistant', content: 'x'.repeat(80_000) } }) + lines({ unused: 'x'.repeat(4 * 1024 * 1024) }));
  await claudeIndex.list(project, 40);
  const preview = await claudeIndex.transcript(project, id);
  expect(preview.truncated).toBe(true); expect(preview.messages[2].text.length).toBe(64_000);
  expect(preview.messages[0].text).toBe('Find the history');
  expect(codexHistoryFormat(home).parse('broken\n' + lines({ type: 'event_msg', payload: { message: 'duplicate' } }, { type: 'response_item', payload: { type: 'message', role: 'system', content: 'hidden' } }))).toEqual({ messages: [], truncated: false });
  expect(claudeHistoryFormat(home).parse(Array.from({ length: 501 }, () => lines({ message: { role: 'user', content: 'text' } })).join('')).messages).toHaveLength(500);
  await rm(path);
});

it('uses human Codex input once and omits injected context from conversation titles', () => {
  const transcript = lines(
    { type: 'response_item', payload: { type: 'message', role: 'user', content: '<environment_context>context</environment_context>' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: 'Actual request' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Actual request' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'Answer' } }
  );
  expect(codexHistoryFormat(home).parse(transcript).messages).toEqual([{ role: 'user', text: 'Actual request' }, { role: 'assistant', text: 'Answer' }]);
  expect(codexHistoryFormat(home).parse(lines({ type: 'response_item', payload: { type: 'message', role: 'user', content: '# AGENTS.md instructions for project' } })).messages).toEqual([]);
  expect(claudeHistoryFormat(home).parse(lines({ isMeta: true, message: { role: 'user', content: 'injected context' } })).messages).toEqual([]);
});

it('validates a conversation with no prior list, and one created after the last scan', async () => {
  await claude();
  expect(await claudeIndex.validate(project, id)).toBe(true);
  // A conversation written after the previous scan is found by a bounded rescan, not only by a stale index.
  clock += FORCED_RESCAN_MIN_INTERVAL_MS;
  await claude(project, otherId);
  expect(await claudeIndex.validate(project, otherId)).toBe(true);
});

it('still refuses validation for another project, an unknown id and a missing transcript', async () => {
  const other = join(home, 'other'); await mkdir(other);
  await claude(other);
  expect(await claudeIndex.validate(project, id)).toBe(false);
  expect(await claudeIndex.validate(other, otherId)).toBe(false);
  const path = await claude();
  clock += FORCED_RESCAN_MIN_INTERVAL_MS;
  expect(await claudeIndex.validate(project, id)).toBe(true);
  await rm(path);
  expect(await claudeIndex.validate(project, id)).toBe(false);
});

const spyScan = (index: NativeConversationIndex) => vi.spyOn(index as unknown as { scan: () => Promise<void> }, 'scan');

it('rejects ids that fail the history id pattern without scanning', async () => {
  await claude();
  const scan = spyScan(claudeIndex);
  for (const bad of ['', 'missing', '../../etc/passwd', `${id}\n`, 'x'.repeat(5000)]) {
    expect(await claudeIndex.validate(project, bad)).toBe(false);
    expect((await claudeIndex.transcript(project, bad)).unavailableReason).toBeTruthy();
  }
  expect(scan).not.toHaveBeenCalled();
});

it('throttles forced rescans to one per scan key per window and answers misses from current entries', async () => {
  await claude();
  const scan = spyScan(claudeIndex);
  expect(await claudeIndex.validate(project, otherId)).toBe(false);
  expect(scan).toHaveBeenCalledTimes(1);
  await claude(project, otherId);
  clock += FORCED_RESCAN_MIN_INTERVAL_MS - 1;
  expect(await claudeIndex.validate(project, otherId)).toBe(false); // inside the window: no scan
  expect(await claudeIndex.validate(project, '12345678-1234-1234-1234-123456789099')).toBe(false);
  expect(scan).toHaveBeenCalledTimes(1);
  clock += 1;
  expect(await claudeIndex.validate(project, otherId)).toBe(true);
  expect(scan).toHaveBeenCalledTimes(2);
});

it('does not force a rescan for transcript previews, which use the freshness window', async () => {
  await claude();
  await claudeIndex.list(project, 40);
  await claude(project, otherId);
  const scan = spyScan(claudeIndex);
  expect((await claudeIndex.transcript(project, otherId)).unavailableReason).toBeTruthy();
  expect(scan).not.toHaveBeenCalled();
  clock += 30_000;
  expect((await claudeIndex.transcript(project, otherId)).messages.length).toBeGreaterThan(0);
  expect(scan).toHaveBeenCalledTimes(1);
});

it('keeps the shared scan running when its first caller aborts, so a joined validate still succeeds', async () => {
  await claude();
  const controller = new AbortController();
  const listing = claudeIndex.list(project, 40, controller.signal);
  const joined = claudeIndex.validate(project, id, new AbortController().signal);
  controller.abort();
  await expect(listing).rejects.toThrow('Cancelled');
  expect(await joined).toBe(true);
  expect(await claudeIndex.list(project, 40)).toHaveLength(1);
});

it('denies an already-aborted validate or transcript and does not poison later callers', async () => {
  await claude();
  const aborted = AbortSignal.abort();
  expect(await claudeIndex.validate(project, id, aborted)).toBe(false);
  expect((await claudeIndex.transcript(project, id, aborted)).unavailableReason).toBeTruthy();
  expect(await claudeIndex.validate(project, id)).toBe(true);
});

it('denies an already-aborted validate or transcript even when the index is warm and fresh', async () => {
  await claude();
  expect(await claudeIndex.validate(project, id)).toBe(true);
  expect((await claudeIndex.transcript(project, id)).unavailableReason).toBeUndefined();
  const aborted = AbortSignal.abort();
  expect(await claudeIndex.validate(project, id, aborted)).toBe(false);
  expect((await claudeIndex.transcript(project, id, aborted)).unavailableReason).toBeTruthy();
  expect(await claudeIndex.validate(project, id)).toBe(true);
});

it('follows a scan that started before the miss with one more scan, subject to the throttle', async () => {
  await claude();
  const real = (claudeIndex as unknown as { scan: (c: string, p: string) => Promise<void> }).scan.bind(claudeIndex);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  vi.spyOn(claudeIndex as unknown as { scan: () => Promise<void> }, 'scan').mockImplementation(async (...args: unknown[]) => {
    calls++;
    await (real as (...a: unknown[]) => Promise<void>)(...args);
    if (calls === 1) await gate; // scan #1 has already read the store, so it predates the new transcript
  });
  const listing = claudeIndex.list(project, 40); // scan #1 starts, held open
  await vi.waitFor(() => expect(calls).toBe(1));
  clock += 1;
  await claude(project, otherId); // written after scan #1 started
  const validating = claudeIndex.validate(project, otherId); // miss joins the older scan
  release();
  await listing;
  expect(await validating).toBe(true);
  expect(calls).toBe(2);
});

it('does not rewrite the index when a rescan changed nothing, and does when it did', async () => {
  await claude();
  await claudeIndex.list(project, 40);
  const before = (await stat(claudeIndexPath)).mtimeMs;
  const writes = vi.spyOn(claudeIndex as unknown as { persist: () => Promise<void> }, 'persist');
  clock += 30_000;
  await claudeIndex.list(project, 40);
  expect(writes).not.toHaveBeenCalled();
  expect((await stat(claudeIndexPath)).mtimeMs).toBe(before);
  await claude(project, otherId);
  clock += 30_000;
  await claudeIndex.list(project, 40);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(claudeIndexPath, 'utf8'))).toHaveLength(2);
});

it('evicts the least recently used scan keys, not the oldest inserted', async () => {
  const dirs: string[] = [];
  for (let i = 0; i < 130; i++) { const d = join(home, `p${i}`); await mkdir(d); dirs.push(d); }
  await claudeIndex.list(dirs[0], 1);
  for (let i = 1; i < 127; i++) await claudeIndex.list(dirs[i], 1);
  await claudeIndex.list(dirs[0], 1); // fresh hit does not refresh, but a stale rescan does
  clock += 30_000;
  await claudeIndex.list(dirs[0], 1); // refreshes dirs[0] to newest
  for (let i = 127; i < 130; i++) await claudeIndex.list(dirs[i], 1);
  const keys = [...(claudeIndex as unknown as { scannedAt: Map<string, number> }).scannedAt.keys()];
  expect(keys.length).toBeLessThanOrEqual(128);
  expect(keys.some((k) => k.endsWith('/p0'))).toBe(true);
  expect(keys.some((k) => k.endsWith('/p1'))).toBe(false);
});
