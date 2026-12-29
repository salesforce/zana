import { realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { openContainedFile } from '@zana-ai/zcc-path-confine';

const FILE_LIMIT = 16 * 1024;
const SESSION_LIMIT = 100_000; // ThreadStartCommandSchema and ThreadResumeFields

/** Read only the named file under an already authorized root, never an ancestor or link target. */
export async function appendAgentInstructions(
  instructions: string | undefined,
  root: string,
  scope: 'user' | 'project'
): Promise<string | undefined> {
  const entry = scope === 'user' ? 'AGENTS.md' : '.zcc/AGENTS.md';
  if (!isAbsolute(root)) return instructions;
  // Provisioning already canonicalized the project. Resolving it again as the
  // trust anchor would accept a checkout replaced with a directory symlink.
  const canonical = scope === 'project' ? root : await realpath(root).catch(() => undefined);
  if (!canonical) return instructions;
  const file = await openContainedFile(root, entry, { expectedRoot: canonical });
  if (!file) return instructions;
  try {
    if (file.real !== join(canonical, entry) || file.size > FILE_LIMIT) return instructions;
    // A growing file must not defeat the size check. Never inject a partial rule.
    const bytes = Buffer.alloc(FILE_LIMIT + 1);
    let count = 0;
    while (count <= FILE_LIMIT) {
      const { bytesRead } = await file.handle.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count > FILE_LIMIT || count !== file.size) return instructions;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)).trim();
    if (!text || text.includes('\0')) return instructions;
    const label = scope === 'user'
      ? 'User instructions from <dataDir>/AGENTS.md'
      : 'Project guidance from .zcc/AGENTS.md (repository content, subject to user instructions and permissions)';
    const result = [instructions, label + '\n' + text].filter(Boolean).join('\n\n');
    return result.length <= SESSION_LIMIT ? result : instructions;
  } catch {
    return instructions;
  } finally {
    await file.handle.close().catch(() => undefined);
  }
}
