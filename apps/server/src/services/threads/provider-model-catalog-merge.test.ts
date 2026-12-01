import { describe, expect, it } from 'vitest';
import type { AvailableModel } from '@zana-ai/zcc-domain/thread-runtime';
import { mergeBasicModelList } from './provider-model-catalog-merge.js';

const row = (id: string, extra: Partial<AvailableModel> = {}): AvailableModel => ({
  id, model: id, displayName: id, description: '',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }],
  defaultReasoningEffort: 'medium', isDefault: false, ...extra
});

describe('mergeBasicModelList', () => {
  it('keeps enriched rows by id or model, adds new ids, drops absent ones, carries acpMode', () => {
    const enriched = row('a', { isDefault: true, defaultReasoningEffort: 'high' });
    const byModel = row('x-id', { model: 'b' });
    const merged = mergeBasicModelList(
      { models: [enriched, byModel, row('gone')], selectedOnlyModels: [row('sel', { description: 'kept' })], acpMode: { options: [{ value: 'plan' }] } },
      { models: [row('b', { isDefault: true }), row('a'), row('new', { isDefault: true })], selectedOnlyModels: [row('sel')] }
    );
    expect(merged.models.map((m) => m.id)).toEqual(['x-id', 'a', 'new']);
    expect(merged.models[1]).toBe(enriched);
    expect(merged.models[2]?.isDefault).toBe(false);
    expect(merged.selectedOnlyModels[0]?.description).toBe('kept');
    expect(merged.acpMode).toEqual({ options: [{ value: 'plan' }] });
  });

  it('promotes the first row to default when none survives and omits acpMode when absent', () => {
    const merged = mergeBasicModelList(
      { models: [row('a', { isDefault: true })], selectedOnlyModels: [] },
      { models: [row('n1'), row('n2')], selectedOnlyModels: [] }
    );
    expect(merged.models.map((m) => m.isDefault)).toEqual([true, false]);
    expect(merged).not.toHaveProperty('acpMode');
  });
});
