import { describe, expect, it } from 'vitest';
import { HARNESS_FAMILIES_WITH_NATIVE_HISTORY, HARNESS_FAMILIES_WITH_NATIVE_RESUME } from '@zana-ai/zcc-domain/launch-provider';
import { HARNESS_REGISTRATIONS } from '../registry.js';

describe('native History capability stays in sync with the renderer constant', () => {
  it('lists exactly the harnesses that register a History adapter', () => {
    const withAdapter = HARNESS_REGISTRATIONS.filter((r) => r.createHistoryAdapter)
      .map((r) => r.id)
      .sort();
    expect([...HARNESS_FAMILIES_WITH_NATIVE_HISTORY].sort()).toEqual(withAdapter);
  });
});

describe('native resume capability stays in sync with the server constant', () => {
  it('lists exactly the harnesses that register an exact-resume projection', () => {
    const withResume = HARNESS_REGISTRATIONS.filter((r) => r.nativeConversationResume)
      .map((r) => r.id)
      .sort();
    expect([...HARNESS_FAMILIES_WITH_NATIVE_RESUME].sort()).toEqual(withResume);
  });

  it('only declares an id pattern on a harness that can resume', () => {
    for (const r of HARNESS_REGISTRATIONS.filter((reg) => reg.resumeSessionIdPattern)) {
      expect(r.nativeConversationResume, r.id).toBeDefined();
    }
  });
});
