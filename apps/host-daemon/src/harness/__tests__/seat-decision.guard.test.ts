import { describe, expect, it } from 'vitest';
import { registeredAdapters } from '../registry.js';

/**
 * Every registered harness must make an explicit Squad seat decision (#804, R11):
 * declare a seat capability, or record why it cannot be a seat. A new harness is
 * never silently un-seatable.
 *
 * Harnesses that have not yet been built as seats record their reason next to the tracking issue:
 * Grok #993, Pi #994, Mastracode #995, AFCode #996 (see each provider's `seatRefusalReason`).
 */
describe('Squad seat decision per harness', () => {
  const providers = registeredAdapters();

  it('registers at least the shipped harnesses', () => {
    expect(providers.length).toBeGreaterThan(0);
  });

  for (const provider of providers) {
    it(`${provider.id} declares a seat capability or a refusal reason`, () => {
      const seat = provider.squadSeat;
      const declared = !!seat && (seat.instructions || seat.executionTools || seat.commandDeny !== 'none' || seat.foldPersonaIntoGuidance);
      expect(declared || !!provider.seatRefusalReason, `${provider.id} needs a seat decision`).toBe(true);
    });

    it(`${provider.id} records a reason when refused for Squads`, () => {
      if (provider.refusedForSquads) expect(provider.seatRefusalReason, `${provider.id} refusedForSquads needs a reason`).toBeTruthy();
    });
  }
});
