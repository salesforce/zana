/**
 * Small readers shared by the providers' `canonicalToolName` maps (#804). Harness-neutral; the tool
 * names themselves stay in each provider's folder (Rule 6).
 */

/** Quote one word for a POSIX shell command line. */
function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * A shell command from the first of `keys` that holds one: a string, or an argv list (each word quoted so
 * `["bash", "-lc", "git push"]` reads as `bash -lc 'git push'`). Undefined when none does.
 */
export function readCommand(input: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (Array.isArray(value) && value.length > 0 && value.every((word) => typeof word === 'string')) {
      return (value as string[]).map(shellQuote).join(' ');
    }
  }
  return undefined;
}

/** File paths named by the string fields at `keys`, de-duplicated. */
export function readPaths(input: Record<string, unknown>, keys: readonly string[]): string[] | undefined {
  const paths = keys.flatMap((key) => (typeof input[key] === 'string' && input[key] ? [input[key] as string] : []));
  return paths.length > 0 ? [...new Set(paths)] : undefined;
}
