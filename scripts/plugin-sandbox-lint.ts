import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declaresSandboxGrants } from '../apps/server/src/plugins/plugin-sandbox.js';
import { scanPluginSource, type Finding, type SourceCapability } from '../apps/server/src/plugins/plugin-source-scan.js';

/**
 * H7 S6 (#1150): scan every plugin under `plugins/` for server code that uses more than its `zcc.sandbox` block declares.
 * Run `pnpm lint:plugin-sandbox`. Policy while grants are still being rolled out:
 *  - an exception-only block covers every capability (its reason is shown elsewhere);
 *  - a plugin with NO block fails only on `addon` and `dynamic-code`; exec/fs/net there are reported, not failed;
 *  - a plugin with grants fails on any undeclared finding.
 */
export const CAPABILITIES: readonly SourceCapability[] = ['exec', 'fs', 'net', 'dynamic-code', 'addon'];
const STRICT_WITHOUT_BLOCK: ReadonlySet<SourceCapability> = new Set(['addon', 'dynamic-code']);

/**
 * Reviewed false positives, keyed `plugin:file:capability`. Each needs a reason; remove the entry when the plugin
 * declares the access or stops shipping the code.
 */
const ACCEPTED: ReadonlySet<string> = new Set([
  // Bundled ajv schema compiler in the generated server.mjs; it compiles trusted JSON schemas, no plugin-controlled string is evaluated.
  'workflows:server.mjs:dynamic-code'
]);

export interface PluginLintResult {
  plugin: string;
  block: 'none' | 'exception' | 'grants';
  findings: Finding[];
  /** Findings that fail the lint under the policy above. */
  failures: Finding[];
}

export async function lintPlugins(root: string): Promise<PluginLintResult[]> {
  const pluginsDir = join(root, 'plugins');
  const results: PluginLintResult[] = [];
  for (const entry of (await readdir(pluginsDir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = join(pluginsDir, entry.name);
    let pkg: { zcc?: { sandbox?: Record<string, unknown> } };
    try { pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')); } catch { continue; }
    if (!pkg.zcc) continue;
    const sandbox = pkg.zcc.sandbox;
    const block = sandbox === undefined ? 'none' : declaresSandboxGrants(sandbox as never) ? 'grants' : typeof sandbox.exception === 'string' ? 'exception' : 'grants';
    const findings = await scanPluginSource(dir, sandbox as never);
    const failures = findings.filter((f) => !f.declared && !ACCEPTED.has(`${entry.name}:${f.file}:${f.capability}`)
      && (block !== 'none' || STRICT_WITHOUT_BLOCK.has(f.capability)));
    results.push({ plugin: entry.name, block, findings, failures });
  }
  return results;
}

/** Plugin x capability table: counts of findings, `n/m` is undeclared/total, `-` is none. */
export function usageTable(results: readonly PluginLintResult[]): string {
  const header = ['plugin', 'block', ...CAPABILITIES];
  const rows = results.map((r) => [r.plugin, r.block, ...CAPABILITIES.map((c) => {
    const all = r.findings.filter((f) => f.capability === c);
    return all.length === 0 ? '-' : `${all.filter((f) => !f.declared).length}/${all.length}`;
  })]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

export async function main(root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), log: (text: string) => void = console.log, tableFile?: string): Promise<number> {
  const results = await lintPlugins(root);
  const table = `Plugin sandbox usage (undeclared/total findings per capability)\n${usageTable(results)}`;
  log(table);
  if (tableFile) await writeFile(tableFile, `${table}\n`);
  const failed = results.filter((r) => r.failures.length > 0);
  for (const r of failed) {
    log(`\n${r.plugin}: ${r.failures.length} undeclared finding(s)`);
    for (const f of r.failures) log(`  ${f.file}:${f.line} ${f.capability}: ${f.detail}`);
  }
  if (failed.length) log('\nDeclare the access in package.json "zcc.sandbox" (or an exception), or remove it.');
  return failed.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(undefined, console.log, process.env.PLUGIN_SANDBOX_TABLE_FILE).then((code) => { process.exitCode = code; });
}
