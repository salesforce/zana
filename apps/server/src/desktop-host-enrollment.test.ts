import { expect, it } from 'vitest';
import { desktopHostEnrollment } from './desktop-host-enrollment.js';

const productInstanceId = '33333333-3333-4333-8333-333333333333';
it('returns the persistent identity and actual listener, with no host key material', () => {
  const serverUrl = 'http://127.0.0.1:42123/';
  expect(desktopHostEnrollment({ productInstanceId }, serverUrl)).toEqual({ serverInstanceId: productInstanceId, serverUrl });
});
it('rejects a non-loopback listener address', () => {
  expect(() => desktopHostEnrollment({ productInstanceId }, 'http://example.com/')).toThrow();
});
