import type { ProviderListModelsResult } from '@zana-ai/zcc-contracts/host-rpc';

type Catalog = Pick<ProviderListModelsResult, 'models' | 'selectedOnlyModels' | 'acpMode'>;
type Row = ProviderListModelsResult['models'][number];

/**
 * Merge a session-free `detail: 'basic'` listing (ids only) into the previous
 * full catalog. Ids present in both keep the previous enriched row (reasoning
 * variants, defaults); ids new to the listing are added as basic rows; ids the
 * listing no longer reports are dropped. Mode options are carried over.
 */
export function mergeBasicModelList(previous: Catalog, listed: Catalog): Catalog {
  const known = new Map<string, Row>();
  for (const row of [...previous.models, ...previous.selectedOnlyModels]) {
    known.set(row.id, row);
    if (!known.has(row.model)) known.set(row.model, row);
  }
  const merge = (rows: Row[]): Row[] =>
    rows.map((row) => known.get(row.id) ?? known.get(row.model) ?? { ...row, isDefault: false });
  const models = merge(listed.models);
  const selectedOnlyModels = merge(listed.selectedOnlyModels);
  if (models.length > 0 && !models.some((row) => row.isDefault)) {
    models[0] = { ...models[0]!, isDefault: true };
  }
  return {
    models,
    selectedOnlyModels,
    ...(previous.acpMode ? { acpMode: previous.acpMode } : {})
  };
}
