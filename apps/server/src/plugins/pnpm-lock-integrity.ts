const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Integrity (SRI) pnpm recorded for `name@version` in `pnpm-lock.yaml`, or null
 * when the lockfile has no tarball integrity for it (for example a git or URL
 * dependency). Read straight from the lockfile text: the entry shape is fixed
 * (`  name@1.0.0:` then `    resolution: {integrity: sha512-…}`), so no YAML
 * parser dependency is needed.
 */
export function pnpmLockIntegrity(lock: string, name: string, version: string): string | null {
  const header = new RegExp(`^  '?${escape(name)}@${escape(version)}'?:[ \\t]*$`, 'm').exec(lock);
  if (!header) return null;
  const rest = lock.slice(header.index + header[0].length).split('\n');
  for (const line of rest.slice(1)) {
    // The entry ends at the next blank line or the next two-space-indented key.
    if (line.trim() === '' || /^ {0,2}\S/.test(line)) break;
    const match = /resolution:\s*\{[^}]*\bintegrity:\s*(sha\d+-[A-Za-z0-9+/=]+)/.exec(line);
    if (match) return match[1]!;
  }
  return null;
}
