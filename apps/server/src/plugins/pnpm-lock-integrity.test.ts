import { describe, expect, it } from 'vitest';
import { pnpmLockIntegrity } from './pnpm-lock-integrity.js';

const lock = `lockfileVersion: '9.0'

packages:

  '@scope/pkg@1.2.3':
    resolution: {integrity: sha512-scoped+/=}
    engines: {node: '>=18'}

  is-number@7.0.0:
    resolution: {integrity: sha512-plain}

  is-number@7.0.0-beta.1:
    resolution: {integrity: sha512-beta}

  from-git@1.0.0:
    resolution: {tarball: https://example.test/x.tgz}

snapshots:

  is-number@7.0.0: {}
`;

describe('pnpmLockIntegrity', () => {
  it('reads plain, scoped and prerelease entries without cross-matching versions', () => {
    expect(pnpmLockIntegrity(lock, 'is-number', '7.0.0')).toBe('sha512-plain');
    expect(pnpmLockIntegrity(lock, 'is-number', '7.0.0-beta.1')).toBe('sha512-beta');
    expect(pnpmLockIntegrity(lock, '@scope/pkg', '1.2.3')).toBe('sha512-scoped+/=');
  });
  it('returns null for a missing package, a missing version, or an entry without integrity', () => {
    expect(pnpmLockIntegrity(lock, 'absent', '1.0.0')).toBeNull();
    expect(pnpmLockIntegrity(lock, 'is-number', '9.9.9')).toBeNull();
    expect(pnpmLockIntegrity(lock, 'from-git', '1.0.0')).toBeNull();
  });
  it('does not read an integrity belonging to the following entry', () => {
    expect(pnpmLockIntegrity('  a@1.0.0:\n    engines: {node: 1}\n  b@1.0.0:\n    resolution: {integrity: sha512-b}\n', 'a', '1.0.0')).toBeNull();
  });
});
