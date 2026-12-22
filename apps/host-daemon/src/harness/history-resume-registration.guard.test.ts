import { describe, expect, it } from 'vitest';
import { HARNESS_REGISTRATIONS, createHistoryProviders } from './registry.js';

// Resume ownership is checked through the history provider with the same id as the registration.
// A resume-capable registration without a matching provider + adapter would fail closed silently.
describe('resume-capable harness registrations have a matching history provider', () => {
  const providers = createHistoryProviders({ home: '/nonexistent-home', dataDir: '/nonexistent-data' });
  // Known gap: these declare nativeConversationResume but ship no native history adapter, so exact resume by
  // native id fails closed. Remove an entry when its adapter lands; the test below fails if the list goes stale.
  const FAILS_CLOSED_WITHOUT_ADAPTER = ['afcode'];
  const resumable = HARNESS_REGISTRATIONS.filter((registration) => registration.nativeConversationResume);

  it('has resume-capable registrations to check', () => {
    expect(resumable.length).toBeGreaterThan(0);
  });

  it.each(resumable.map((registration) => [registration.id]))('%s', (id) => {
    const matches = providers.filter((provider) => provider.id === id);
    expect(matches).toHaveLength(1);
    expect(matches[0].resume).toBeTypeOf('function');
    if (FAILS_CLOSED_WITHOUT_ADAPTER.includes(id)) expect(matches[0].adapter).toBeUndefined();
    else expect(matches[0].adapter?.validateConversation).toBeTypeOf('function');
  });
});
