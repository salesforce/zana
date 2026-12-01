import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { materializeMarketplaceSource } from './marketplace-source.js';
import { createMarketplaceStore, marketplaceStorePath, toPublicMarketplaceCatalog } from './marketplace-store.js';
import type { ViewProfileCatalog } from '@zana-ai/zcc-domain';

const index = { schemaVersion: 1 as const, name: 'fixture', displayName: 'Fixture', plugins: [] };
const profile = { id: 'team', version: '1.0.0', provider: 'engineering', name: 'Team', description: 'Team inbox', home: 'app:inbox',
  destinations: [{ id: 'app:inbox', visible: true }], requires: [], showContext: false };
const viewProfiles: ViewProfileCatalog = { schemaVersion: 1, profiles: [profile] };
const suggestions = { schemaVersion: 1 as const, profiles: [{ id: profile.id, version: profile.version,
  bots: [{ contributorId: 'assistants', templateKey: 'reviewer', label: 'Reviewer' }] }] };
const dirs: string[] = [];
function directory() {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-profile-catalog-')); dirs.push(dir); return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('view discovery', () => {
  it('refreshes profiles published next to an HTTPS manifest, while old catalogs remain usable', async () => {
    const source = { kind: 'https' as const, manifestUrl: 'https://test.example/team/marketplace.json' };
    const options = { includeViewProfiles: true };
    const fetcher = vi.fn(async (url: string) => url.endsWith('view-profiles.json') ? viewProfiles : url.endsWith('profile-bot-suggestions.json') ? suggestions : index);
    expect(await materializeMarketplaceSource(source, fetcher, options)).toMatchObject({ viewProfiles, profileBotSuggestions: suggestions });
    expect(fetcher.mock.calls.flat()).toEqual([source.manifestUrl, 'https://test.example/team/view-profiles.json', 'https://test.example/team/profile-bot-suggestions.json']);
    const missing = await materializeMarketplaceSource(source, async url => {
      if (url !== source.manifestUrl) throw new Error('marketplace fetch failed: 404');
      return index;
    }, options);
    expect(missing).toMatchObject({ index, viewProfiles: null, viewProfilesError: null, profileBotSuggestions: null });
    const bad = await materializeMarketplaceSource(source, async url => url === source.manifestUrl ? index : { ...viewProfiles, connectionId: 'local' }, options);
    expect(bad).toMatchObject({ index, viewProfiles: null, viewProfilesError: 'Unable to read a valid view-profiles.json sidecar' });
  });

  it('uses the same checkout as the catalog for Git profiles, and confines directory reads', async () => {
    const runGit = vi.fn(async (args: string[]) => {
      writeFileSync(join(args.at(-1)!, 'marketplace.json'), JSON.stringify(index));
      writeFileSync(join(args.at(-1)!, 'view-profiles.json'), JSON.stringify(viewProfiles));
      return '';
    });
    const git = { kind: 'git' as const, url: 'https://test.example/catalog.git', ref: 'release' };
    expect((await materializeMarketplaceSource(git, undefined, { includeViewProfiles: true, runGit })).viewProfiles).toEqual(viewProfiles);
    expect(runGit).toHaveBeenCalledOnce();
    const dir = directory();
    const outside = directory();
    writeFileSync(join(dir, 'marketplace.json'), JSON.stringify(index));
    writeFileSync(join(outside, 'profiles'), JSON.stringify(viewProfiles));
    symlinkSync(join(outside, 'profiles'), join(dir, 'view-profiles.json'));
    expect((await materializeMarketplaceSource({ kind: 'path', directory: dir }, undefined, { includeViewProfiles: true })).viewProfiles).toBeNull();
  });

  it('persists validated templates, preserves the latest good copy on errors and clears on confirmed deletion', async () => {
    const source = 'https://test.example/index.json';
    const file = marketplaceStorePath(directory());
    const store = createMarketplaceStore({ file });
    await store.add(source, index, { viewProfiles });
    expect(toPublicMarketplaceCatalog(createMarketplaceStore({ file }).list()[0]!).viewProfiles).toEqual(viewProfiles);
    const failed = await store.beginRefresh(source)!.complete(index, { viewProfiles: null, viewProfilesError: 'Unable to read a valid view-profiles.json sidecar' });
    expect(toPublicMarketplaceCatalog(failed)).toMatchObject({ viewProfiles, viewProfilesError: expect.any(String) });
    const updated = { ...viewProfiles, profiles: [{ ...profile, version: '2.0.0' }] };
    const next = await store.beginRefresh(source)!.complete(index, { viewProfiles: updated, viewProfilesError: null });
    expect(toPublicMarketplaceCatalog(next).viewProfiles).toEqual(updated);
    expect(toPublicMarketplaceCatalog(next)).not.toHaveProperty('viewProfilesError');
    const removed = await store.beginRefresh(source)!.complete(index, { viewProfiles: null, viewProfilesError: null });
    expect(toPublicMarketplaceCatalog(removed)).not.toHaveProperty('viewProfiles');
  });

  it('suppresses a malformed companion independently of a valid layout and clears prior suggestions', async () => {
    const file = marketplaceStorePath(directory());
    const dir = directory();
    const source = { kind: 'path' as const, directory: dir };
    writeFileSync(join(dir, 'marketplace.json'), JSON.stringify(index));
    writeFileSync(join(dir, 'view-profiles.json'), JSON.stringify(viewProfiles));
    writeFileSync(join(dir, 'profile-bot-suggestions.json'), JSON.stringify(suggestions));
    const store = createMarketplaceStore({ file });
    await store.add('path:' + dir, index, await materializeMarketplaceSource(source, undefined, { includeViewProfiles: true }));
    const publicRow = () => toPublicMarketplaceCatalog(createMarketplaceStore({ file }).list()[0]!);
    expect(publicRow()).toMatchObject({ viewProfiles, profileBotSuggestions: suggestions });
    writeFileSync(join(dir, 'profile-bot-suggestions.json'), JSON.stringify({ ...suggestions, localBotId: 'private' }));
    const next = await materializeMarketplaceSource(source, undefined, { includeViewProfiles: true });
    await store.beginRefresh('path:' + dir)!.complete(index, next);
    expect(publicRow()).not.toHaveProperty('profileBotSuggestions');
    expect(publicRow().viewProfiles).toEqual(viewProfiles);
  });

  it('discards invalid persisted profiles without exposing arbitrary cache data', () => {
    const dir = directory(); mkdirSync(join(dir, 'plugins'));
    const file = marketplaceStorePath(dir);
    writeFileSync(file, JSON.stringify({ version: 3, catalogs: [{ source: 'https://test.example/index.json', cachedIndex: index, cachedViewProfiles: { secrets: 'x' }, cachedProfileBotSuggestions: { localId: 'x' }, viewProfilesError: 'private' }] }));
    const row = toPublicMarketplaceCatalog(createMarketplaceStore({ file }).list()[0]!);
    expect(row.viewProfiles).toBeUndefined();
    expect(row.profileBotSuggestions).toBeUndefined();
    expect(row.viewProfilesError).toEqual('Unable to read a valid view-profiles.json sidecar');
  });
});
