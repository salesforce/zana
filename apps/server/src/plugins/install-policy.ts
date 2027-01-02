import { parseMarketplaceSource, marketplaceSourceKey } from './marketplace-source.js';
import {
  DEFAULT_OFFICIAL_MARKETPLACE_URL,
  resolveCommunityMarketplaceSource,
  resolveInternalMarketplaceSource,
  resolveOfficialMarketplaceUrl
} from './default-marketplaces.js';
import type { MarketplaceCatalogRow } from './marketplace-store.js';

/**
 * Install-source policy (issue #1053). Plugins run full-trust in process, so by
 * default Zana installs only: bundled plugins, entries of the seeded official
 * and community catalogs, and a short list of named internal-catalog plugins.
 * A local-folder install is available behind an explicit experimental opt-in.
 *
 * Catalogs are identified by their seeded SOURCE, never by their declared
 * `name`, because a user-added catalog can claim any name.
 */

/**
 * Interim allowlist for the seeded internal catalog. These plugins are
 * scheduled to move into this repository; delete this list once they have.
 */
export const INTERNAL_CATALOG_ALLOWLIST: readonly string[] = [
  'caveman',
  'enterprise-integrations',
  'gus',
  'page-host',
  'salesforce',
  'salesforce-cockpits',
  'salesforce-workspaces',
  'work'
];

export interface InstallPolicy {
  /** Experimental opt-in: allow installing a plugin from a local folder. */
  folderInstallEnabled: boolean;
  /** Canonical sources of the seeded catalogs; null when seeding is switched off. */
  officialSource: string | null;
  communitySource: string | null;
  internalSource: string | null;
  internalAllowlist: readonly string[];
}

export type InstallRequest =
  | { kind: 'builtin' }
  | { kind: 'path' }
  | { kind: 'git' | 'npm' | 'archive' }
  | { kind: 'create-local' }
  | { kind: 'catalog'; marketplaceSource: string; entryId: string }
  | { kind: 'marketplace-add'; source: string };

export const INSTALL_POLICY_OPT_IN_HINT =
  'Enable "Install plugins from a local folder" in Settings > Experimental to install from a folder.';

export class InstallPolicyError extends Error {
  readonly code = 'INSTALL_POLICY';
  constructor(message: string) {
    super(message);
    this.name = 'InstallPolicyError';
  }
}

/**
 * Identity used to compare catalog sources. Git sources match on host + repo
 * path + ref regardless of transport (https, ssh://git@, scp-style git@host:),
 * `.git` suffix, trailing slash, or host case, so the same seeded repository
 * still counts when a user's clone/remote uses the other form. Non-default
 * ports stay part of the identity. Other kinds compare exactly.
 */
function canonical(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const source = parseMarketplaceSource(raw);
    if (source.kind !== 'git') return marketplaceSourceKey(source);
    const url = new URL(source.url);
    const path = url.pathname.replace(/\/+$/u, '').replace(/\.git$/iu, '');
    const port = url.port ? `:${url.port}` : '';
    const ref = source.ref === 'HEAD' ? '' : `@${source.ref}`;
    return `git:${url.hostname.toLowerCase()}${port}${path}${ref}`;
  } catch {
    return null;
  }
}

export function resolveInstallPolicy(
  folderInstallEnabled: boolean,
  env: NodeJS.ProcessEnv = process.env
): InstallPolicy {
  return {
    folderInstallEnabled,
    // ZCC_OFFICIAL_MARKETPLACE_URL REPLACES the trusted official source (the
    // override is the seeded feed, so it is the one trusted). `off` disables the
    // override and falls back to the shipped default, which stays trusted.
    officialSource: canonical(resolveOfficialMarketplaceUrl(env) ?? DEFAULT_OFFICIAL_MARKETPLACE_URL),
    communitySource: canonical(resolveCommunityMarketplaceSource(env)),
    internalSource: canonical(resolveInternalMarketplaceSource(env)),
    internalAllowlist: INTERNAL_CATALOG_ALLOWLIST
  };
}

function isSeededSource(source: string, policy: InstallPolicy): boolean {
  const c = canonical(source);
  if (!c) return false;
  return c === policy.officialSource || c === policy.communitySource || c === policy.internalSource;
}

/** True when `entryId` may be installed from a catalog served from `marketplaceSource`. */
export function catalogEntryAllowed(marketplaceSource: string, entryId: string, policy: InstallPolicy): boolean {
  if (openForTests()) return true;
  const c = canonical(marketplaceSource);
  if (!c) return false;
  if (c === policy.officialSource || c === policy.communitySource) return true;
  if (c === policy.internalSource) return policy.internalAllowlist.includes(entryId);
  return false;
}

/**
 * Narrow `catalogs` to the rows allowed to supply `entryId`. Resolution must run
 * on the filtered list so a spoofed catalog name cannot select a blocked row.
 */
export function allowedCatalogsForEntry(
  catalogs: MarketplaceCatalogRow[],
  entryId: string,
  policy: InstallPolicy
): MarketplaceCatalogRow[] {
  return catalogs.filter(row => catalogEntryAllowed(row.source, entryId, policy));
}

function refuse(what: string): never {
  throw new InstallPolicyError(
    `Installing ${what} is disabled by policy. Zana installs plugins only from built-in plugins and approved catalogs.`
  );
}

/**
 * Test seam: vitest.setup.ts opens the policy so the many existing fixtures that
 * install from arbitrary folders keep working; policy suites set it back to false.
 * Only honored under vitest, so it cannot unlock a shipped build.
 */
export const OPEN_POLICY_TEST_FLAG = Symbol.for('zcc.test.openInstallPolicy');
function openForTests(): boolean {
  return process.env.VITEST !== undefined && (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] === true;
}

/** Throw {@link InstallPolicyError} when the request is not permitted. */
export function assertInstallAllowed(request: InstallRequest, policy: InstallPolicy): void {
  if (openForTests()) return;
  switch (request.kind) {
    case 'builtin':
      return;
    case 'path':
    case 'create-local':
      if (policy.folderInstallEnabled) return;
      throw new InstallPolicyError(
        `Installing a plugin from a local folder is disabled by policy. ${INSTALL_POLICY_OPT_IN_HINT}`
      );
    case 'git':
      return refuse('a plugin from a Git repository');
    case 'npm':
      return refuse('a plugin from an npm package');
    case 'archive':
      return refuse('a plugin from an archive');
    case 'catalog':
      if (catalogEntryAllowed(request.marketplaceSource, request.entryId, policy)) return;
      return refuse(`"${request.entryId}" from this catalog`);
    case 'marketplace-add':
      if (isSeededSource(request.source, policy)) return;
      return refuse('a custom plugin catalog');
    default: {
      const unknown: never = request;
      return refuse(`an install of unknown kind "${String((unknown as { kind?: unknown }).kind)}"`);
    }
  }
}

/** Non-throwing form for callers that return a typed Result (desktop IPC). Null when allowed. */
export function installPolicyViolation(request: InstallRequest, folderInstallEnabled: boolean): string | null {
  try {
    assertInstallAllowed(request, resolveInstallPolicy(folderInstallEnabled));
    return null;
  } catch (error) {
    if (error instanceof InstallPolicyError) return error.message;
    throw error;
  }
}
