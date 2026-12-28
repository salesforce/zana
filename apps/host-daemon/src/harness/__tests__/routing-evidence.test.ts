import { describe, expect, it, vi } from 'vitest';
import { providerFor } from '../registry.js';
import { withHarnessEngine, withInstalledEngine, withLiveModelTargets } from '../launch-provider.js';
import { CursorProvider, GROK_ENGINE_FLOOR } from '../cursor/provider.js';
import { cursorHarness } from '../cursor/registration.js';
import { evaluateFacetEvidence, evaluateTargetEvidence } from '../routing-evidence.js';

describe('structured routing evidence', () => {
  it('accepts approved facet evidence at or above the reviewed floor and rejects older versions', () => {
    const provider = providerFor('opencode');
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'local', '1.18.0')).toMatchObject({
      classification: 'available', evidence: { id: 'opencode.facet.opening-prompt' }
    });
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'local', '1.18.15')).toMatchObject({
      classification: 'available', evidence: { id: 'opencode.facet.opening-prompt' }
    });
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'local', '1.2.3')).toEqual({
      classification: 'unavailable', reason: 'CLI version below reviewed floor (installed 1.2.3, requires >= 1.18.0)'
    });
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'remote', '1.18.0')).toMatchObject({
      classification: 'available', evidence: { id: 'opencode.facet.opening-prompt-remote' }
    });
    expect(evaluateFacetEvidence(
      provider,
      'opening-prompt',
      'local',
      'Usage: mastracode --prompt <text> [options]\n--help'
    )).toMatchObject({ classification: 'available' });
  });

  it('checks standalone Grok opening prompts against the reviewed CLI version, not the review date', () => {
    const provider = providerFor('grok');
    for (const version of ['1.0.24', '1.0.52', '2.0.21']) {
      expect(evaluateFacetEvidence(provider, 'opening-prompt', 'local', version)).toMatchObject({
        classification: 'available', evidence: { id: 'grok.facet.opening-prompt', versionRange: '1.0.24' }
      });
    }
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'local', '1.0.23')).toEqual({
      classification: 'unavailable', reason: 'CLI version below reviewed floor (installed 1.0.23, requires >= 1.0.24)'
    });
    expect(evaluateFacetEvidence(provider, 'opening-prompt', 'remote', '2.0.21')).toMatchObject({
      classification: 'unavailable'
    });
  });

  it('accepts approved model targets for local and remote launches', () => {
    const provider = withLiveModelTargets(providerFor('opencode'), ['fixture-provider/fixture-model']);
    const role = provider.adapter.descriptor.targets!.roles[0];
    const model = provider.adapter.descriptor.targets!.models[0];
    expect(evaluateTargetEvidence(provider, role, 'local', '1.2.3')).toEqual({
      classification: 'unavailable', reason: 'CLI version below reviewed floor (installed 1.2.3, requires >= 1.18.0)'
    });
    expect(evaluateTargetEvidence(provider, model, 'local', '1.18.0')).toMatchObject({
      classification: 'available', evidence: { id: model.id, scope: 'local' }
    });
    expect(evaluateTargetEvidence(provider, model, 'remote', '1.18.0')).toMatchObject({
      classification: 'available', evidence: { id: model.id, scope: 'remote' }
    });
  });

  it('selects the matching-scope evidence row when local and remote share an id', () => {
    const claude = providerFor('claude');
    const model = claude.adapter.descriptor.targets!.models[0];
    expect(evaluateTargetEvidence(claude, model, 'local', '2.1.220')).toMatchObject({
      classification: 'available', evidence: { id: model.id, scope: 'local' }
    });
    expect(evaluateTargetEvidence(claude, model, 'remote', '2.1.220')).toMatchObject({
      classification: 'available', evidence: { id: model.id, scope: 'remote' }
    });
  });

  it('accepts a live Cursor --list-models overlay that lacked evidence on the raw row', () => {
    const cursor = new CursorProvider();
    cursor.setDiscoveredModels([
      { id: 'auto', label: 'Auto', scope: ['local'] },
      { id: 'cursor-grok-4.6-medium', label: 'Cursor Grok 4.6', scope: ['local'] }
    ]);
    const model = cursor.adapter.descriptor.targets!.models.find(({ id }) => id === 'auto')!;
    expect(evaluateTargetEvidence(cursor, model, 'local', '2026.01.23')).toMatchObject({
      classification: 'available', evidence: { id: 'auto', scope: 'local' }
    });
  });

  describe('Cursor binary that is Grok Build', () => {
    const grok = (version: string) => `grok-engine:${version}`;
    const fresh = () => {
      const cursor = new CursorProvider();
      cursor.setDiscoveredModels([
        { id: 'default', label: 'Default', scope: ['local'] },
        { id: 'grok-build-fast', label: 'Grok Fast', scope: ['local'] }
      ]);
      return cursor;
    };

    it('judges the opening-prompt facet against the Grok Build version, not the legacy date floor', () => {
      const cursor = fresh();
      expect(cursor.engineEvidenceFloors('cursor.facet.opening-prompt')).toEqual({ grok: GROK_ENGINE_FLOOR });
      expect(evaluateFacetEvidence(cursor, 'opening-prompt', 'local', grok('2.0.21'))).toMatchObject({
        classification: 'available', evidence: { id: 'cursor.facet.opening-prompt' }
      });
      expect(evaluateFacetEvidence(cursor, 'opening-prompt', 'local', grok('2.3.0'))).toMatchObject({ classification: 'available' });
      expect(evaluateFacetEvidence(cursor, 'opening-prompt', 'local', grok('2.0.20'))).toEqual({
        classification: 'unavailable',
        reason: `CLI version below reviewed floor (installed Grok Build 2.0.20, requires >= ${GROK_ENGINE_FLOOR})`
      });
      // Legacy Cursor keeps its own date floor.
      expect(evaluateFacetEvidence(cursor, 'opening-prompt', 'local', '2026.01.23')).toMatchObject({ classification: 'available' });
      expect(evaluateFacetEvidence(cursor, 'opening-prompt', 'local', '2025.01.01')).toMatchObject({ classification: 'unavailable' });
    });

    it('accepts the live-discovered models and the auto sentinels on Grok Build', () => {
      const cursor = withHarnessEngine(fresh(), 'grok');
      const models = cursor.adapter.descriptor.targets!.models;
      for (const id of ['default', 'grok-build-fast']) {
        const model = models.find((candidate) => candidate.id === id)!;
        expect(evaluateTargetEvidence(cursor, model, 'local', grok('2.0.21'))).toMatchObject({ classification: 'available' });
        expect(evaluateTargetEvidence(cursor, model, 'local', grok('1.0.1'))).toMatchObject({ classification: 'unavailable' });
      }
      expect(cursor.engineEvidenceFloors('auto')).toEqual({ grok: GROK_ENGINE_FLOOR });
      expect(cursor.engineEvidenceFloors('grok-build-fast')).toEqual({ grok: GROK_ENGINE_FLOOR });
    });

    it('does not read the shared discovered inventory for Grok floors outside a Grok-scoped launch view', () => {
      const shared = fresh();
      expect(shared.engineEvidenceFloors('grok-build-fast')).toEqual({});
      expect(withHarnessEngine(shared, undefined).engineEvidenceFloors('grok-build-fast')).toEqual({});
      expect(withHarnessEngine(shared, 'grok').engineEvidenceFloors('grok-build-fast')).toEqual({ grok: GROK_ENGINE_FLOOR });
    });

    it('does not claim a static Cursor model id the Grok engine never listed', () => {
      const cursor = new CursorProvider();
      expect(cursor.engineEvidenceFloors('claude-opus-5-high')).toEqual({});
      const model = cursor.adapter.descriptor.targets!.models.find(({ id }) => id === 'claude-opus-5-high')!;
      expect(evaluateTargetEvidence(cursor, model, 'local', grok('2.0.21'))).toEqual({
        classification: 'unavailable', reason: 'no reviewed evidence for Grok Build (installed 2.0.21)'
      });
      expect(evaluateTargetEvidence(cursor, model, 'local', '2026.11.22')).toMatchObject({ classification: 'available' });
    });

    it('never applies a Grok engine tag to a family without engine floors', () => {
      expect(evaluateFacetEvidence(providerFor('opencode'), 'opening-prompt', 'local', grok('2.0.21'))).toEqual({
        classification: 'unavailable', reason: 'no reviewed evidence for Grok Build (installed 2.0.21)'
      });
    });

  describe('Cursor catalog per engine', () => {
    const ids = (provider: CursorProvider) => provider.adapter.descriptor.targets!.models.map(({ id }) => id);

    it('offers only the sentinels on Grok Build, and the full static catalog on legacy Cursor', () => {
      const legacy = new CursorProvider();
      expect(ids(legacy)).toContain('claude-sonnet-5-high');
      expect(legacy.engineAdapter('grok').descriptor.targets!.models.map(({ id }) => id)).toEqual(['auto', 'default']);
      expect(withHarnessEngine(legacy, undefined)).toBe(legacy);
      expect(ids(withHarnessEngine(legacy, 'grok') as CursorProvider)).toEqual(['auto', 'default']);
      expect(ids(legacy)).toContain('claude-sonnet-5-high'); // the shared provider is not mutated
      expect(withHarnessEngine(providerFor('opencode'), 'grok')).toBe(providerFor('opencode'));
    });

    it('merges live-listed Grok models after the sentinels in the Grok launch view only', () => {
      const cursor = new CursorProvider();
      cursor.setDiscoveredModels([
        { id: 'default', label: 'Default', scope: ['local'] },
        { id: 'grok-build-high', label: 'Grok Build High', scope: ['local'] }
      ]);
      const view = withHarnessEngine(cursor, 'grok');
      expect(ids(view)).toEqual(['auto', 'default', 'grok-build-high']);
      const listed = view.adapter.descriptor.targets!.models.find(({ id }) => id === 'grok-build-high')!;
      expect(evaluateTargetEvidence(view, listed, 'local', grok('2.0.21'))).toMatchObject({ classification: 'available' });
      expect(ids(cursor)).toEqual(['default', 'grok-build-high']);
    });

    it('probing a local Grok Build leaves a later legacy or remote launch on the Cursor catalog', () => {
      const shared = cursorHarness.implementation as CursorProvider;
      const before = ids(shared);
      expect(cursorHarness.probeEngine!('grok 2.0.21 (x) [unified]')).toBe('grok');
      expect(ids(shared)).toEqual(before);
      expect(ids(shared)).toContain('claude-sonnet-5-high');
      expect(ids(withHarnessEngine(shared, undefined) as CursorProvider)).toContain('claude-sonnet-5-high');
      expect(cursorHarness.probeEngine!('2026.11.22-e9042b2')).toBeUndefined();
      expect(ids(shared)).toEqual(before);
    });

    it('treats an unknown engine like the shared catalog', () => {
      expect(new CursorProvider().engineAdapter('legacy' as never).descriptor.targets!.models.length).toBeGreaterThan(2);
    });
  });

    it('withInstalledEngine reads the version only for engine-aware providers and falls back on failure', async () => {
      const cursor = new CursorProvider();
      const view = await withInstalledEngine(cursor, async () => 'grok-engine:2.0.21');
      expect(view.adapter.descriptor.targets!.models.map(({ id }) => id)).toEqual(['auto', 'default']);
      expect(await withInstalledEngine(cursor, async () => '2026.11.22')).toBe(cursor);
      expect(await withInstalledEngine(cursor, async () => undefined)).toBe(cursor);
      expect(await withInstalledEngine(cursor, async () => { throw new Error('offline'); })).toBe(cursor);
      expect(await withInstalledEngine(cursor, undefined)).toBe(cursor);
      const read = vi.fn(async () => 'grok-engine:2.0.21');
      expect(await withInstalledEngine(providerFor('opencode'), read)).toBe(providerFor('opencode'));
      expect(read).not.toHaveBeenCalled();
    });
  });
});
