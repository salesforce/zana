import { describe, expect, it } from 'vitest';
import { boundSyncError, CONSENT_REQUIRED_ERROR, classifyDelivery, deliveryReasonCode, diagnoseFault, docActionLabel, isOfflineSyncError, isParkedError, receiverParkedError, isStageToken, MAX_STALL_STRIKES, MAX_SYNC_ERROR_LENGTH, parkedStallError, parseStall, STALL_ERROR_PREFIX, stallError } from './sync-classify.js';

describe('isParkedError and docActionLabel', () => {
  it('one predicate for a local and a receiver park; one button name per case, and each hint names it', () => {
    const local = parkedStallError('handshake', 2), receiver = receiverParkedError('apply-transfer', 2);
    expect(isParkedError(local)).toBe(true);
    expect(isParkedError(receiver)).toBe(true);
    for (const other of [null, undefined, '', stallError('handshake', 1), 'peer request failed: 409', 'boom']) expect(isParkedError(other)).toBe(false);
    expect(docActionLabel(local)).toBe('Retry this doc');
    expect(docActionLabel(receiver)).toBe('Sync this doc');
    expect(docActionLabel('peer request failed: 409')).toBe('Sync this doc');
    expect(diagnoseFault(local)!.hint).toContain(`Choose ${docActionLabel(local)}`);
    expect(diagnoseFault(receiver)!.hint).toContain(`Choose ${docActionLabel(receiver)}`);
    expect(receiver).toContain('choose Sync this doc on both computers');
  });
});

describe('classifyDelivery', () => {
  it('is waiting for no error, stage tokens and offline errors; failed for anything else', () => {
    for (const message of [null, undefined, '', 'conflict', 'received', 'blocked', 'peer grant unavailable', 'request timed out', 'ECONNRESET']) {
      expect(classifyDelivery(message)).toBe('waiting');
    }
    for (const message of ['receiver rejected it', 'peer request failed: 400', 'peer request failed: 401: peer-auth-failed', 'peer request failed: 403']) {
      expect(classifyDelivery(message)).toBe('failed');
    }
  });
  it('treats a receiver-cancelled 409, 408 and 429 as waiting; other 409s and 5xx stay failed', () => {
    for (const message of ['peer request failed: 409: peer-request-cancelled', 'peer request failed: 408', 'peer request failed: 429: slow-down']) {
      expect(isOfflineSyncError(message)).toBe(true);
      expect(classifyDelivery(message)).toBe('waiting');
    }
    for (const message of ['peer request failed: 409', 'peer request failed: 409: nope', 'peer request failed: 500: boom', 'peer request failed: 4290']) {
      expect(isOfflineSyncError(message)).toBe(false);
    }
  });
  it('agrees with isOfflineSyncError and isStageToken', () => {
    expect(isOfflineSyncError('not connected')).toBe(true);
    expect(isStageToken('merged')).toBe(true);
    expect(isStageToken('merged soon')).toBe(false);
    expect(isStageToken(null)).toBe(false);
  });
});

describe('diagnoseFault', () => {
  it('names a revoked or changed pairing, and a missing grant, and nothing else', () => {
    expect(diagnoseFault('peer enrollment changed or revoked')).toMatchObject({ code: 'enrollment' });
    expect(diagnoseFault('peer enrollment changed')).toMatchObject({ code: 'enrollment' });
    expect(diagnoseFault('peer grant unavailable')).toMatchObject({ code: 'grant' });
    expect(diagnoseFault('peer request failed: 409')).toBeNull();
    expect(diagnoseFault(null)).toBeNull();
    expect(diagnoseFault('')).toBeNull();
  });
  it('enrollment advice says restart may clear it, else pair again; grant advice says Sync Now retries', () => {
    expect(diagnoseFault('peer enrollment changed or revoked')!.hint).toMatch(/after Zana restarts.*pair the two computers again/);
    expect(diagnoseFault('peer grant unavailable')!.hint).toMatch(/Sync Now retries/);
  });
});

describe('boundSyncError credentials', () => {
  it('redacts quoted values containing spaces and URL userinfo', () => {
    const text = boundSyncError('failed password="private value" secret=\'two words\' at https://user:pass@example.test/x');
    expect(text).not.toMatch(/private value|two words|user:pass|pass@/);
    expect(text).toContain('https://[redacted]@example.test');
  });
});

describe('boundSyncError', () => {
  it('redacts credentials and query strings', () => {
    const text = boundSyncError('failed https://h/x?token=SECRET&a=1 Authorization: Bearer abc123456789 password=hunter2 {"api_key":"KEY999"}');
    expect(text).not.toMatch(/SECRET|abc123456789|hunter2|KEY999|a=1/);
    expect(text).toContain('[redacted]');
  });
  it('collapses whitespace and truncates at the limit', () => {
    expect(boundSyncError('a \n\n b')).toBe('a b');
    const long = boundSyncError('y'.repeat(1000));
    expect(long.length).toBe(MAX_SYNC_ERROR_LENGTH);
    expect(long.endsWith('…')).toBe(true);
    expect(boundSyncError('short')).toBe('short');
  });
});

describe('consent-required delivery', () => {
  it('is waiting, not failed, with a fixed reason code and a Sync-now hint', () => {
    expect(classifyDelivery(CONSENT_REQUIRED_ERROR)).toBe('waiting');
    expect(isOfflineSyncError(CONSENT_REQUIRED_ERROR)).toBe(true);
    expect(deliveryReasonCode(CONSENT_REQUIRED_ERROR)).toBe('needs-consent');
    expect(diagnoseFault(CONSENT_REQUIRED_ERROR)).toMatchObject({ code: 'consent', hint: expect.stringContaining('Sync now') });
  });
  it('does not capture an unrelated error that merely mentions consent', () => {
    expect(classifyDelivery('invalid manual consent packet')).toBe('failed');
    expect(diagnoseFault('invalid manual consent packet')).toBeNull();
  });
});

describe('worker stall marker', () => {
  it('round-trips step and strikes through stallError and parseStall', () => {
    const text = stallError('transfer', 2);
    expect(text.startsWith(STALL_ERROR_PREFIX)).toBe(true);
    expect(parseStall(text)).toEqual({ step: 'transfer', strikes: 2, parked: false });
    expect(MAX_STALL_STRIKES).toBe(2);
  });
  it('round-trips the parked form and flags it', () => {
    const text = parkedStallError('Await-Transfer', 2);
    expect(text.startsWith(STALL_ERROR_PREFIX)).toBe(true);
    expect(text).toContain('(parked after 2 strikes)');
    expect(parseStall(text)).toEqual({ step: 'await-transfer', strikes: 2, parked: true });
    expect(parseStall(parkedStallError('x', 0))).toEqual({ step: 'x', strikes: 1, parked: true });
    expect(parseStall(parkedStallError('x', 3.9))!.strikes).toBe(3);
    expect(parseStall(stallError('x', 1))!.parked).toBe(false);
  });
  it('sanitises and lowercases the step name, bounds it and floors the strike count at one', () => {
    expect(parseStall(stallError('Peer lookup!', 1))).toEqual({ step: 'peer-lookup-', strikes: 1, parked: false });
    expect(parseStall(stallError('x'.repeat(80), 3.9))!.step).toHaveLength(32);
    expect(parseStall(stallError('step', 3.9))!.strikes).toBe(3);
    expect(parseStall(stallError('step', 0))!.strikes).toBe(1);
    expect(parseStall(stallError('step', -4))!.strikes).toBe(1);
  });
  it('parses only a leading marker and returns null for anything else', () => {
    for (const message of [null, undefined, '', 'peer grant unavailable', 'a worker stalled in x (strike 1)', 'worker stalled in (strike 1)', 'worker stalled in x (strike )',
      'worker stalled in x (parked after  strikes)', 'worker stalled in x (parked)']) {
      expect(parseStall(message)).toBeNull();
    }
  });
  it('an in-flight marker is waiting with no fault and reason sending; isOfflineSyncError stays false', () => {
    for (const text of [stallError('handshake', 1), 'worker stalled in transfer (strike 2): extra']) {
      expect(classifyDelivery(text)).toBe('waiting');
      expect(diagnoseFault(text)).toBeNull();
      expect(deliveryReasonCode(text)).toBe('sending');
      expect(isOfflineSyncError(text)).toBe(false);
    }
  });
  it('a parked marker is a failure with its own fault code, reason code and hint', () => {
    const text = parkedStallError('handshake', 2);
    expect(classifyDelivery(text)).toBe('failed');
    expect(isOfflineSyncError(text)).toBe(false);
    expect(deliveryReasonCode(text)).toBe('stalled');
    expect(diagnoseFault(text)).toMatchObject({ code: 'stall', hint: expect.stringContaining('Choose Retry this doc') });
    expect(diagnoseFault('worker stalled without a marker')).toBeNull();
    expect(deliveryReasonCode('worker stalled without a marker')).toBe('error');
    expect(classifyDelivery('worker stalled without a marker')).toBe('failed');
  });
  it('keeps the other reason codes unchanged', () => {
    expect(deliveryReasonCode('peer request failed: 409: peer-request-cancelled')).toBe('peer-cancelled');
    expect(deliveryReasonCode('peer enrollment changed or revoked')).toBe('enrollment');
    expect(deliveryReasonCode('ECONNRESET')).toBe('offline');
    expect(deliveryReasonCode('boom')).toBe('error');
    expect(deliveryReasonCode(null)).toBeDefined();
  });
});
