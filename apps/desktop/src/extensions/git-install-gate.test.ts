import { afterEach, beforeEach, expect, it } from 'vitest';
import { OPEN_POLICY_TEST_FLAG } from '@zana-ai/zcc-server/plugins/install-policy';
import { assertGitInstallAllowed, createLocalPolicyRefusal } from './git-install-gate.js';

const flags = globalThis as Record<symbol, unknown>;
beforeEach(() => { flags[OPEN_POLICY_TEST_FLAG] = false; });
afterEach(() => { flags[OPEN_POLICY_TEST_FLAG] = true; });

it.each([false, true])('refuses git install (folder opt-in=%s)', (folder) => {
  expect(() => assertGitInstallAllowed(folder)).toThrow(/disabled by policy/);
});

it('passes when the policy is open', () => {
  flags[OPEN_POLICY_TEST_FLAG] = true;
  expect(() => assertGitInstallAllowed(false)).not.toThrow();
});

it('create-local refuses with INSTALL_POLICY unless the folder opt-in is on', () => {
  expect(createLocalPolicyRefusal(false)).toMatchObject({ ok: false, code: 'INSTALL_POLICY', message: expect.stringMatching(/disabled by policy/) });
  expect(createLocalPolicyRefusal(true)).toBeNull();
  flags[OPEN_POLICY_TEST_FLAG] = true;
  expect(createLocalPolicyRefusal(false)).toBeNull();
});
