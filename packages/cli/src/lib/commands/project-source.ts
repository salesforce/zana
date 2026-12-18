import type { ProjectSource } from '@zana-ai/zcc-domain/project';
import { errResult, type CliResult } from '../cli-result.js';
import { flagValue, stripFlags } from '../flag-parse.js';
import { productRequest, renderOrJson, type ProductHttpDeps } from '../product-http.js';
import { validateTargetFlags } from './environment-target.js';

const usage = 'Usage: zcc project source list PROJECT | add PROJECT --machine HOST_ID --path ABSOLUTE | default PROJECT SOURCE_ID | remove PROJECT SOURCE_ID';

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.:@-]{0,255}$/.test(value);
}

function validPath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
}

function sourceRow(row: Partial<ProjectSource> | null | undefined): ProjectSource | undefined {
  if (!row || !validId(row.id) || !validId(row.hostId) || !validPath(row.path) || typeof row.createdAt !== 'number') return;
  return { id: row.id, hostId: row.hostId, path: row.path, createdAt: row.createdAt };
}

function format(row: ProjectSource) {
  return [row.id, row.hostId, row.path].join('\t');
}

export async function runProjectSource(args: string[], json: boolean, deps?: ProductHttpDeps): Promise<CliResult> {
  const [action, projectId, ...rest] = args;
  if (!validId(projectId)) return errResult(usage, 2);
  const endpoint = `/api/v1/projects/${encodeURIComponent(projectId)}/sources`;
  if (action === 'list' && rest.length === 0) {
    const result = await productRequest<{ sources: ProjectSource[]; defaultSourceId?: string }>('GET', endpoint, { deps });
    if (!result.ok) return result.result;
    const rows = result.data?.sources;
    if (!Array.isArray(rows)) return errResult('Invalid Project checkout list');
    const sources = rows.map(sourceRow);
    if (!sources.every((row): row is ProjectSource => Boolean(row))) return errResult('Invalid Project checkout');
    const { defaultSourceId } = result.data;
    if (defaultSourceId === undefined) return renderOrJson(json, { sources }, sources.map(format).join('\n'));
    if (!validId(defaultSourceId)) return errResult('Invalid default checkout');
    const defaultMissing = !sources.some(row => row.id === defaultSourceId);
    const lines = sources.map(row => format(row) + (row.id === defaultSourceId ? '\tdefault' : ''));
    if (defaultMissing) lines.push('Default checkout unavailable. Choose a new default.');
    return renderOrJson(json, { sources, defaultSourceId, defaultMissing }, lines.join('\n'));
  }
  if (action === 'add') {
    const flags = ['--machine', '--path'];
    const invalid = validateTargetFlags(rest, flags);
    if (invalid) return invalid;
    const hostId = flagValue(rest, '--machine');
    const path = flagValue(rest, '--path');
    if (stripFlags(rest, flags, []).length || !validId(hostId) || !validPath(path)) return errResult(usage, 2);
    const result = await productRequest<{ project: { id: string; sources?: ProjectSource[] }; source?: ProjectSource }>(
      'POST', endpoint, { deps, body: { hostId, path } });
    if (!result.ok) return result.result;
    const project = result.data?.project;
    const source = sourceRow(result.data?.source);
    if (project?.id !== projectId || source?.hostId !== hostId) return errResult('Registration unconfirmed; check project source list');
    return renderOrJson(json, { source }, format(source));
  }
  const [sourceId] = rest;
  if (action === 'default' && rest.length === 1 && validId(sourceId)) {
    const result = await productRequest<{ projectId: string; defaultSourceId: string }>(
      'POST', endpoint + '/default', { deps, body: { sourceId } });
    if (!result.ok) return result.result;
    if (result.data?.projectId !== projectId || result.data.defaultSourceId !== sourceId) {
      return errResult('Default unconfirmed. Check project source list');
    }
    return renderOrJson(json, { projectId, defaultSourceId: sourceId }, 'Default checkout set to ' + sourceId);
  }
  if (action !== 'remove' || rest.length !== 1 || !validId(sourceId)) return errResult(usage, 2);
  if (sourceId.startsWith('original:')) return errResult('The original checkout cannot be removed', 2);
  const result = await productRequest<{ project: { id: string; sources: ProjectSource[] } }>(
    'DELETE', `${endpoint}/${encodeURIComponent(sourceId)}`, { deps, body: {} });
  if (!result.ok) return result.result;
  const project = result.data?.project;
  if (project?.id !== projectId || !Array.isArray(project.sources) || project.sources.some(row => row?.id === sourceId)) {
    return errResult('Removal unconfirmed; check project source list');
  }
  return renderOrJson(json, { projectId, removed: sourceId }, `Unregistered ${sourceId}; files retained`);
}
