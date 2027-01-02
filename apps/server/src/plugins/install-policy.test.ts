import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  allowedCatalogsForEntry,
  assertInstallAllowed,
  catalogEntryAllowed,
  INTERNAL_CATALOG_ALLOWLIST,
  OPEN_POLICY_TEST_FLAG,
  installPolicyViolation,
  InstallPolicyError,
  resolveInstallPolicy
} from './install-policy.js';
import {
  DEFAULT_COMMUNITY_MARKETPLACE_SOURCE,
  DEFAULT_INTERNAL_MARKETPLACE_SOURCE,
  DEFAULT_OFFICIAL_MARKETPLACE_URL
} from './default-marketplaces.js';
import type { MarketplaceCatalogRow } from './marketplace-store.js';

const env = {} as NodeJS.ProcessEnv;
const locked = resolveInstallPolicy(false, env);
const folder = resolveInstallPolicy(true, env);
const row = (source: string, name = 'x') => ({ source, name }) as MarketplaceCatalogRow;

beforeEach(() => { (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = false; });
afterEach(() => { (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = true; });

describe('install policy', () => {
  it('always allows builtin installs', () => {
    expect(() => assertInstallAllowed({ kind: 'builtin' }, locked)).not.toThrow();
  });

  it.each(['git', 'npm', 'archive'] as const)('refuses %s installs even with the folder opt-in', kind => {
    expect(() => assertInstallAllowed({ kind }, locked)).toThrow(InstallPolicyError);
    expect(() => assertInstallAllowed({ kind }, folder)).toThrow(/disabled by policy/);
  });

  it('refuses (fails closed) an unknown install kind', () => {
    expect(() => assertInstallAllowed({ kind: 'bogus' } as never, folder)).toThrow(InstallPolicyError);
  });

  it('official override replaces the trusted official source; off falls back to the default', () => {
    const custom = resolveInstallPolicy(false, { ZCC_OFFICIAL_MARKETPLACE_URL: 'https://mirror.example/m.json' } as NodeJS.ProcessEnv);
    expect(custom.officialSource).toContain('mirror.example');
    expect(catalogEntryAllowed(DEFAULT_OFFICIAL_MARKETPLACE_URL, 'x', custom)).toBe(false);
    const off = resolveInstallPolicy(false, { ZCC_OFFICIAL_MARKETPLACE_URL: 'off' } as NodeJS.ProcessEnv);
    expect(catalogEntryAllowed(DEFAULT_OFFICIAL_MARKETPLACE_URL, 'x', off)).toBe(true);
  });

  it('allows path and create-local only with the experimental opt-in, and names it in the error', () => {
    for (const kind of ['path', 'create-local'] as const) {
      expect(() => assertInstallAllowed({ kind }, locked)).toThrow(/Install plugins from a local folder/);
      expect(() => assertInstallAllowed({ kind }, folder)).not.toThrow();
    }
  });

  it('allows any entry from the official and community catalogs', () => {
    for (const src of [DEFAULT_OFFICIAL_MARKETPLACE_URL, DEFAULT_COMMUNITY_MARKETPLACE_SOURCE]) {
      expect(catalogEntryAllowed(src, 'anything', locked)).toBe(true);
    }
  });

  it('allows only the named entries from the internal catalog', () => {
    expect(INTERNAL_CATALOG_ALLOWLIST).toEqual(['caveman', 'enterprise-integrations', 'gus', 'page-host', 'salesforce', 'salesforce-cockpits', 'salesforce-workspaces', 'work']);
    for (const id of INTERNAL_CATALOG_ALLOWLIST) {
      expect(() => assertInstallAllowed({ kind: 'catalog', marketplaceSource: DEFAULT_INTERNAL_MARKETPLACE_SOURCE, entryId: id }, locked)).not.toThrow();
    }
    for (const id of ['aida', 'sf-estimator']) {
      expect(catalogEntryAllowed(DEFAULT_INTERNAL_MARKETPLACE_SOURCE, id, locked)).toBe(false);
      expect(() => assertInstallAllowed({ kind: 'catalog', marketplaceSource: DEFAULT_INTERNAL_MARKETPLACE_SOURCE, entryId: id }, locked)).toThrow(/disabled by policy/);
    }
  });

  it('refuses an allowlisted id from a user catalog and unparseable or unknown sources', () => {
    expect(catalogEntryAllowed('https://evil.example/marketplace.json', 'gus', locked)).toBe(false);
    expect(catalogEntryAllowed('https://evil.example/marketplace.json', 'salesforce-cockpits', locked)).toBe(false);
    expect(catalogEntryAllowed('not a source', 'gus', locked)).toBe(false);
    expect(catalogEntryAllowed('', 'gus', locked)).toBe(false);
  });

  it('identifies catalogs by source, so a spoofed name cannot select a blocked row', () => {
    const spoof = row('https://evil.example/marketplace.json', 'internal');
    const real = row(DEFAULT_INTERNAL_MARKETPLACE_SOURCE, 'internal');
    expect(allowedCatalogsForEntry([spoof, real], 'page-host', locked)).toEqual([real]);
    expect(allowedCatalogsForEntry([spoof, real], 'aida', locked)).toEqual([]);
  });

  it('allows adding only the seeded catalogs', () => {
    for (const source of [DEFAULT_OFFICIAL_MARKETPLACE_URL, DEFAULT_COMMUNITY_MARKETPLACE_SOURCE, DEFAULT_INTERNAL_MARKETPLACE_SOURCE]) {
      expect(() => assertInstallAllowed({ kind: 'marketplace-add', source }, locked)).not.toThrow();
    }
    expect(() => assertInstallAllowed({ kind: 'marketplace-add', source: 'https://evil.example/m.json' }, folder)).toThrow(/custom plugin catalog/);
    expect(() => assertInstallAllowed({ kind: 'marketplace-add', source: 'nonsense' }, locked)).toThrow(InstallPolicyError);
  });

  it('treats a switched-off seeded catalog as having no trusted source', () => {
    const off = resolveInstallPolicy(false, { ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off' } as NodeJS.ProcessEnv);
    expect(off.internalSource).toBeNull();
    expect(catalogEntryAllowed(DEFAULT_INTERNAL_MARKETPLACE_SOURCE, 'gus', off)).toBe(false);
  });

  it('installPolicyViolation returns a message or null and rethrows unexpected errors', () => {
    expect(installPolicyViolation({ kind: 'builtin' }, false)).toBeNull();
    expect(installPolicyViolation({ kind: 'git' }, true)).toMatch(/Git repository/);
    expect(installPolicyViolation({ kind: 'path' }, true)).toBeNull();
  });
});

describe('install policy git source equivalence', () => {
  const https = DEFAULT_INTERNAL_MARKETPLACE_SOURCE;
  const forms = [
    'git:ssh://git@git.soma.salesforce.com/chatbots/zana-internal-marketplace.git',
    'git@git.soma.salesforce.com:chatbots/zana-internal-marketplace.git',
    'git:https://GIT.soma.salesforce.com/chatbots/zana-internal-marketplace',
    'git:https://git.soma.salesforce.com/chatbots/zana-internal-marketplace.git/'
  ];

  it.each(forms)('treats %s as the seeded internal catalog', source => {
    expect(catalogEntryAllowed(source, 'caveman', locked)).toBe(true);
    expect(catalogEntryAllowed(source, 'salesforce-workspaces', locked)).toBe(true);
    expect(catalogEntryAllowed(source, 'salesforce-cockpits', locked)).toBe(true);
    expect(catalogEntryAllowed(source, 'not-allowlisted', locked)).toBe(false);
    expect(catalogEntryAllowed(https, 'salesforce-workspaces', locked)).toBe(true);
  });

  it('still refuses a different repo, ref, host or port', () => {
    for (const source of [
      'git:https://git.soma.salesforce.com/chatbots/other.git',
      'git:https://git.soma.salesforce.com/chatbots/zana-internal-marketplace.git@evil',
      'git:https://git.example.com/chatbots/zana-internal-marketplace.git',
      'git:ssh://git@git.soma.salesforce.com:2222/chatbots/zana-internal-marketplace.git'
    ]) {
      expect(catalogEntryAllowed(source, 'caveman', locked)).toBe(false);
      expect(catalogEntryAllowed(source, 'salesforce-workspaces', locked)).toBe(false);
    }
  });

  it('lets marketplace-add accept the ssh form of a seeded source', () => {
    expect(() => assertInstallAllowed({ kind: 'marketplace-add', source: forms[1]! }, locked)).not.toThrow();
  });
});

