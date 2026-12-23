/** Process-local, fixed-cardinality marks, including across migration retries. */
export function markStartup(phase:
  | 'ready' | 'migrated' | 'path-start' | 'path-ready' | 'reconciled'
  | 'services-ready' | 'runtime-start' | 'server-forked' | 'host-ready' | 'server-ready'
  | 'runtime-ready' | 'window-requested'
): void {
  const name = `desktop-startup:${phase}`;
  performance.clearMarks(name);
  performance.mark(name);
}
