import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { resolveContainedReal } from '@zana-ai/zcc-path-confine';
import { parseMarketplaceIndex, type MarketplaceIndex } from './marketplace.js';
import { defaultFetchJson } from './plugin-process.js';
import { pluginPackIndexSchema, profileBotSuggestionsSchema, type ProfileBotSuggestions, viewProfileCatalogSchema, type ViewProfileCatalog, type PluginPackIndex } from '@zana-ai/zcc-domain';
import { pluginGitFailure, runPluginGitCommand } from './plugin-git-command.js';

export const MARKETPLACE_MANIFEST_FILENAME = 'marketplace.json';
export const MARKETPLACE_PACKS_FILENAME = 'packs.json';
const SOURCE_FORMS = 'expected "https://<manifest-url>", "git:<url>[@<ref>]", or "path:<directory>"';
const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const MAX_GIT_OUTPUT_BYTES = 64 * 1024;
const MAX_CONCURRENT_GIT_MATERIALIZATIONS = 2;

export function createGitMaterializationGate(maxConcurrent = MAX_CONCURRENT_GIT_MATERIALIZATIONS) {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async <T>(operation: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active += 1;
    try {
      return await operation();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

const withGitMaterializationSlot = createGitMaterializationGate();

export type MarketplaceSourceKind = 'https' | 'git' | 'path';

export type MarketplaceSource =
  | { kind: 'https'; manifestUrl: string }
  | { kind: 'git'; url: string; ref: string }
  | { kind: 'path'; directory: string };

function parseUrl(
  raw: string,
  protocols: readonly string[],
  allowsUser: (url: URL) => boolean = () => false
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid marketplace URL');
  }
  if (!protocols.includes(url.protocol)) {
    throw new Error('invalid marketplace URL');
  }
  if ((!allowsUser(url) && (url.username || url.password)) || url.search || url.hash) {
    throw new Error('invalid marketplace URL: credentials, query strings, and fragments are refused');
  }
  return url;
}

function parseGitSpec(spec: string): MarketplaceSource {
  const schemeEnd = spec.indexOf('://') + '://'.length;
  const authorityEnd = spec.slice(schemeEnd).search(/[/?#]/u);
  const authority = authorityEnd < 0 ? spec.slice(schemeEnd) : spec.slice(schemeEnd, schemeEnd + authorityEnd);
  if (authority.includes('@') && !authority.startsWith('git@')) {
    throw new Error('invalid marketplace URL: credentials, query strings, and fragments are refused');
  }
  // The userinfo separator belongs to the authority. Only a later @ can select a ref.
  const pathStart = authorityEnd < 0 ? spec.length : schemeEnd + authorityEnd;
  const split = spec.lastIndexOf('@');
  const hasRef = split > pathStart;
  const url = hasRef ? spec.slice(0, split) : spec;
  const ref = hasRef ? spec.slice(split + 1) : 'HEAD';
  if (!url || !ref) throw new Error('invalid marketplace git source');
  const parsed = parseUrl(url, ['https:', 'ssh:'], (parsedUrl) => (
    parsedUrl.protocol === 'ssh:' && parsedUrl.username === 'git' && !parsedUrl.password
  ));
  return { kind: 'git', url: parsed.toString(), ref };
}

function parseScpGitSpec(source: string): MarketplaceSource | null {
  const match = /^git@([A-Za-z0-9.-]+):([^?#\s]+)$/u.exec(source);
  if (!match) return null;
  const [, host, path] = match;
  return parseGitSpec(`ssh://git@${host}/${path}`);
}

export function parseMarketplaceSource(raw: string): MarketplaceSource {
  const source = raw.trim();
  if (source.length === 0) {
    throw new Error(`invalid marketplace source: ${SOURCE_FORMS}`);
  }
  if (source.startsWith('path:')) {
    const directory = source.slice('path:'.length);
    if (directory.length === 0) throw new Error('marketplace source has an empty path');
    return { kind: 'path', directory: resolve(directory) };
  }
  if (source.startsWith('git:')) {
    return parseGitSpec(source.slice('git:'.length));
  }
  if (/^git\+https:\/\//iu.test(source) || /^git\+ssh:\/\//iu.test(source)) {
    return parseGitSpec(source.replace(/^git\+/iu, ''));
  }
  const scpGit = parseScpGitSpec(source);
  if (scpGit) return scpGit;
  if (/^https:\/\//iu.test(source)) {
    return { kind: 'https', manifestUrl: parseUrl(source, ['https:']).toString() };
  }
  if (/^http:\/\//iu.test(source)) {
    throw new Error(`invalid marketplace source "${source}": plain http is refused, use https`);
  }
  throw new Error(`invalid marketplace source "${source}": ${SOURCE_FORMS}`);
}

/**
 * A bare repository-shaped HTTPS URL is ambiguous: try it as a manifest first,
 * then as a shallow Git repository. Explicit git: sources skip this fallback.
 */
export function resolveMarketplaceSource(source: MarketplaceSource): MarketplaceSource[] {
  if (source.kind !== 'https') return [source];
  const url = new URL(source.manifestUrl);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2 || /\.[a-z0-9]+$/iu.test(parts[1] ?? '')) return [source];
  return [source, { kind: 'git', url: source.manifestUrl, ref: 'HEAD' }];
}

export function marketplaceSourceDisplay(source: MarketplaceSource): string {
  if (source.kind === 'https') return source.manifestUrl;
  if (source.kind === 'path') return `path:${source.directory}`;
  return source.ref === 'HEAD' ? `git:${source.url}` : `git:${source.url}@${source.ref}`;
}

function normalizeGitUrl(url: string): string {
  return url.replace(/\/+$/u, '').replace(/\.git$/iu, '');
}

/** Stable identity for catalog rows so `foo.git` and `foo` match. */
export function marketplaceSourceKey(source: MarketplaceSource): string {
  if (source.kind === 'https') return `https:${source.manifestUrl}`;
  if (source.kind === 'path') return `path:${source.directory}`;
  const url = normalizeGitUrl(source.url);
  return source.ref === 'HEAD' ? `git:${url}` : `git:${url}@${source.ref}`;
}

export function marketplaceSourcesEqual(a: string, b: string): boolean {
  try {
    return marketplaceSourceKey(parseMarketplaceSource(a)) === marketplaceSourceKey(parseMarketplaceSource(b));
  } catch {
    return a === b;
  }
}

export interface MarketplaceMaterializeOptions {
  timeoutMs?: number;
  /** Explicit catalogue refreshes load the optional, backwards-compatible sidecar. */
  includePacks?: boolean;
  includeViewProfiles?: boolean;
  /** Seed path only: must not invoke terminal, askpass, or credential-helper UI. */
  nonInteractive?: boolean;
  /** Test seam for controlled Git lifecycle execution. */
  runGit?: (args: string[], options: MarketplaceMaterializeOptions) => Promise<string>;
  /** Test seam for isolated Git materialization scheduling. */
  withGitMaterializationSlot?: <T>(operation: () => Promise<T>) => Promise<T>;
}

function isNotManifestError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error instanceof SyntaxError || error.name === 'ZodError';
}

async function runGit(args: string[], options: MarketplaceMaterializeOptions = {}): Promise<string> {
  const result = await runPluginGitCommand(args, tmpdir(), args.at(-2)!, {
    timeoutMs: options.timeoutMs != null && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_GIT_TIMEOUT_MS,
    maxBytes: MAX_GIT_OUTPUT_BYTES,
    nonInteractive: options.nonInteractive,
    ...(options.nonInteractive ? { env: { GIT_ASKPASS: '/usr/bin/false', SSH_ASKPASS: '/usr/bin/false', GCM_INTERACTIVE: 'Never' } } : {})
  });
  if (result.code !== 0) throw new Error(pluginGitFailure(result.stderr, 'git clone failed'));
  return result.stdout.trim();
}

async function readMarketplaceJson(directory: string): Promise<MarketplaceIndex> {
  const realRoot = realpathSync(directory);
  const manifest = await resolveContainedReal(realRoot, MARKETPLACE_MANIFEST_FILENAME);
  if (!manifest) throw new Error(`marketplace.json not found in ${directory}`);
  const size = (await stat(manifest)).size;
  if (size > 1_048_576) throw new Error('marketplace manifest exceeds 1048576 bytes');
  return parseMarketplaceIndex(JSON.parse(await readFile(manifest, 'utf8')) as unknown);
}

export interface MarketplacePackSidecar {
  packs: PluginPackIndex | null;
  packsError: string | null;
}

export interface MarketplaceProfileSidecar {
  viewProfiles: ViewProfileCatalog | null;
  profileBotSuggestions: ProfileBotSuggestions | null;
  viewProfilesError: string | null;
}

async function readSidecar(directory: string, filename: string): Promise<unknown> {
  const file = await resolveContainedReal(realpathSync(directory), filename);
  if (!file) return undefined;
  if ((await stat(file)).size > 1_048_576) throw new Error('sidecar too large');
  return JSON.parse(await readFile(file, 'utf8'));
}

async function optionalSidecar<T>(
  filename: string,
  load: (filename: string) => Promise<unknown>,
  parse: (raw: unknown) => T
): Promise<{ data: T | null; error: string | null }> {
  try {
    const raw = await load(filename);
    return { data: raw === undefined ? null : parse(raw), error: null };
  } catch (error) {
    const missing = error instanceof Error && /(?:fetch failed:|HTTP)\s*404\b/u.test(error.message);
    return { data: null, error: missing ? null : `Unable to read a valid ${filename} sidecar` };
  }
}

async function materializeSidecars(options: MarketplaceMaterializeOptions, load: (filename: string) => Promise<unknown>) {
  const [packs, profiles, suggestions] = await Promise.all([
    options.includePacks && optionalSidecar(MARKETPLACE_PACKS_FILENAME, load, raw => pluginPackIndexSchema.parse(raw)),
    options.includeViewProfiles && optionalSidecar('view-profiles.json', load, raw => viewProfileCatalogSchema.parse(raw)),
    options.includeViewProfiles && optionalSidecar('profile-bot-suggestions.json', load, raw => profileBotSuggestionsSchema.parse(raw))
  ]);
  return {
    ...(packs ? { packs: packs.data, packsError: packs.error } : {}),
    ...(profiles ? { viewProfiles: profiles.data, viewProfilesError: profiles.error } : {}),
    ...(suggestions ? { profileBotSuggestions: suggestions.data } : {})
  };
}

export async function materializeMarketplaceSource(
  source: MarketplaceSource,
  fetchJson: (url: string) => Promise<unknown> = defaultFetchJson,
  options: MarketplaceMaterializeOptions = {}
): Promise<{ source: MarketplaceSource; index: MarketplaceIndex } & Partial<MarketplacePackSidecar & MarketplaceProfileSidecar>> {
  if (source.kind === 'path') {
    const isDirectory = await stat(source.directory).then((entry) => entry.isDirectory()).catch(() => false);
    if (!isDirectory) throw new Error(`marketplace directory does not exist: ${source.directory}`);
    const index = await readMarketplaceJson(source.directory);
    return { source, index, ...await materializeSidecars(options, filename => readSidecar(source.directory, filename)) };
  }
  const candidates = resolveMarketplaceSource(source);
  let manifestError: unknown;
  for (const candidate of candidates) {
    if (candidate.kind === 'https') {
      try {
        const index = parseMarketplaceIndex(await fetchJson(candidate.manifestUrl));
        return { source: candidate, index, ...await materializeSidecars(options, filename => fetchJson(new URL(filename, candidate.manifestUrl).toString())) };
      } catch (error) {
        if (!isNotManifestError(error)) throw error;
        manifestError = error;
        continue;
      }
    }
    if (candidate.kind === 'git') {
      return await (options.withGitMaterializationSlot ?? withGitMaterializationSlot)(async () => {
        const staging = await mkdtemp(join(tmpdir(), 'zcc-marketplace-'));
        try {
          const cloneArgs = ['-c', 'core.hooksPath=/dev/null'];
          if (options.nonInteractive) {
            // `GIT_TERMINAL_PROMPT=0` does not suppress GUI-capable helpers such
            // as git-credential-osxkeychain. Empty helper/askPass config prevents
            // background startup discovery from opening macOS Keychain dialogs.
            cloneArgs.push('-c', 'credential.helper=', '-c', 'core.askPass=');
          }
          cloneArgs.push('clone', '--quiet', '--depth', '1', '--no-recurse-submodules');
          if (candidate.ref !== 'HEAD') cloneArgs.push('--branch', candidate.ref);
          cloneArgs.push(candidate.url, staging);
          await (options.runGit ?? runGit)(cloneArgs, options);
          const index = await readMarketplaceJson(staging);
          return { source: candidate, index, ...await materializeSidecars(options, filename => readSidecar(staging, filename)) };
        } finally {
          await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        }
      });
    }
  }
  throw manifestError instanceof Error ? manifestError : new Error('marketplace source could not be materialized');
}

export async function materializeMarketplaceIndex(
  source: MarketplaceSource,
  fetchJson: (url: string) => Promise<unknown> = defaultFetchJson,
  options: MarketplaceMaterializeOptions = {}
): Promise<MarketplaceIndex> {
  return (await materializeMarketplaceSource(source, fetchJson, options)).index;
}
