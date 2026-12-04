import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function fakePermissionModes(): Promise<readonly string[] | undefined> {
  vi.resetModules();
  const { getThreadProvider } = await import('./thread-provider-catalog.js');
  return getThreadProvider('fake')?.capabilities?.permissionModes;
}

it('exposes only Full Access on the fake provider by default', async () => {
  vi.stubEnv('ZCC_FAKE_PROVIDER', '1');
  vi.stubEnv('ZCC_FAKE_PERMISSION_MODES', '');
  expect(await fakePermissionModes()).toEqual(['full']);
});

it('exposes every permission mode on the fake provider when ZCC_FAKE_PERMISSION_MODES=all', async () => {
  vi.stubEnv('ZCC_FAKE_PROVIDER', '1');
  vi.stubEnv('ZCC_FAKE_PERMISSION_MODES', 'all');
  expect(await fakePermissionModes()).toEqual(['accept-edits', 'auto', 'full']);
});
