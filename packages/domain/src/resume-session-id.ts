/**
 * Provider-session resume ids supplied by an external caller (HTTP
 * `POST /api/v1/cli-agents`, the `zcc` control plane). The id only selects which
 * prior conversation a CLI reopens, so it is never a path; it must still be
 * argv-safe and must not be a "most recent" alias. Shared (no Node/Electron) so
 * the product server returns a friendly 400 with the SAME rule main enforces.
 * Main is the authority (rule 1): per-harness patterns and ownership live there.
 */

/** Floor every id must satisfy: no leading `-`, no whitespace/control, at most 128 chars. */
export const RESUME_SESSION_ID_FLOOR = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Words some CLIs read as "most recent session". Never an exact id. */
export const RESUME_SESSION_ID_ALIASES: ReadonlySet<string> = new Set(['last', 'latest', 'recent', 'continue']);

/** `.` and `..` are rejected too, although the floor already requires an alphanumeric first character. */
export function checkResumeSessionIdFloor(value: unknown): string | undefined {
  if (typeof value !== 'string' || !RESUME_SESSION_ID_FLOOR.test(value)) {
    return 'resumeSessionId must be 1-128 characters: letters, digits, ".", "_", ":" or "-", starting with a letter or digit';
  }
  return undefined;
}

/** Floor plus alias rejection. Returns a human-readable problem, or undefined when acceptable. */
export function checkResumeSessionId(value: unknown): string | undefined {
  const floor = checkResumeSessionIdFloor(value);
  if (floor) return floor;
  if (RESUME_SESSION_ID_ALIASES.has((value as string).toLowerCase())) {
    return 'resumeSessionId must be an exact provider session id, not "last", "latest", "recent" or "continue"';
  }
  return undefined;
}

/** Claude, Codex, Pi and Cursor-minted ids are UUIDs (any case). */
export const RESUME_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
