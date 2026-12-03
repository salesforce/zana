import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  publishAsset,
  type PublishedAsset,
  type AssetUploadLimits
} from '@zana-ai/zcc-control/project-assets';
import { errResult, jsonResult, textResult, type CliResult } from '../cli-result.js';
import { AssetApiError, assetClient, downloadAsset, type AssetDetails } from './asset-client.js';

const verbs = {
  project: { count: 0, flags: [] },
  list: { count: 0, flags: ['directory'] },
  show: { count: 1, flags: ['version'] },
  history: { count: 1, flags: [] },
  download: { count: 1, flags: ['version', 'out'] },
  publish: { count: 1, flags: ['path', 'request-id'] },
  revise: { count: 2, flags: ['expected-version', 'request-id'] },
  comment: { count: 1, flags: ['version', 'body'] }
} as const;
export const assetsUsage = `zcc assets project
zcc assets list [--directory <folder>]
zcc assets show <file-id> [--version N]
zcc assets history <file-id>
zcc assets download <file-id> [--version N] --out <new-local-file>
zcc assets publish <local-file> --path <project-path> [--request-id <uuid>]
zcc assets revise <file-id> <local-file> --expected-version N [--request-id <uuid>]
zcc assets comment <file-id> --version N --body <text>`;

function revision(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new AssetApiError(400, 'Expected a positive version number.');
  return Number(value);
}
type Directory = { folders: { path: string }[]; files: PublishedAsset[]; uploadLimits: AssetUploadLimits };
type History = {
  versions: Array<{
    version: number;
    updatedAt: number;
    authorId: string;
    sha256: string;
    byteCount: number;
  }>;
};
type ProjectInfo = { id: string; name: string; organizationName: string; scope: string };

export async function runAssetsCommand(
  verb: string | undefined,
  args: string[],
  json: boolean,
  fetchImpl = fetch
): Promise<CliResult> {
  const usageError = (message = assetsUsage): CliResult =>
    json
      ? { exitCode: 2, stdout: '', stderr: JSON.stringify({ error: 'invalid_arguments', message }) + '\n' }
      : errResult(message, 2);
  if (!verb || !Object.hasOwn(verbs, verb)) return usageError();
  const { count, flags } = verbs[verb as keyof typeof verbs];
  const options = Object.fromEntries(flags.map((flag) => [flag, { type: 'string' as const }]));
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch {
    return usageError();
  }
  const pos = parsed.positionals,
    values = parsed.values as Record<string, string | undefined>;
  if (pos.length !== count || pos.some((item) => !item)) return usageError();
  const params = { fileId: pos[0] };
  try {
    const version: Record<string, string> =
      values.version === undefined ? {} : { version: String(revision(values.version)) };
    if (
      (verb === 'download' && !values.out) ||
      (verb === 'publish' && !values.path) ||
      (verb === 'revise' && !values['expected-version']) ||
      (verb === 'comment' && (!values.body?.trim() || !values.version))
    )
      return usageError();
    const expectedVersion = verb === 'revise' ? revision(values['expected-version']) : 0;
    const requestId = values['request-id'];
    if (requestId !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))
      return usageError('Expected a UUID for --request-id.');
    const client = assetClient(fetchImpl);
    if (verb === 'project') {
      const p = await client.request<ProjectInfo>('agent-project');
      return json
        ? jsonResult(p)
        : textResult(p.organizationName + ' / ' + p.name + '\t' + p.id + '\t' + p.scope);
    }
    if (verb === 'list') {
      const dir = await client.request<Directory>(
        'files',
        values.directory ? { directory: values.directory } : {}
      );
      return json
        ? jsonResult(dir)
        : textResult(
            [
              ...dir.folders.map((f) => f.path + '/'),
              ...dir.files.map((f) => f.path + '\tv' + f.version + '\t' + f.id)
            ].join('\n') || 'No assets.'
          );
    }
    if (verb === 'history') {
      const result = await client.request<History>('file-history', params);
      return json
        ? jsonResult(result)
        : textResult(
            result.versions
              .map(
                (v) =>
                  'v' +
                  v.version +
                  '\t' +
                  new Date(v.updatedAt).toISOString() +
                  '\t' +
                  v.authorId +
                  '\t' +
                  v.sha256
              )
              .join('\n')
          );
    }
    if (verb === 'comment')
      return jsonResult(
        await client.request('comment', {}, { ...params, version: Number(values.version), body: values.body })
      );
    if (verb === 'show' || verb === 'download') {
      const file = await client.request<AssetDetails>('file', { ...params, ...version });
      return jsonResult(verb === 'show' ? file : await downloadAsset(client, file, values.out!));
    }
    const project = await client.request<ProjectInfo>('agent-project');
    if (project.scope !== 'write') throw new AssetApiError(403, 'Publishing requires a write key.');
    const file = verb === 'revise' ? await client.request<AssetDetails>('file', params) : undefined;
    const path = file?.path ?? values.path!;
    const source = pos[file ? 1 : 0];
    if (!(await stat(source)).isFile()) return usageError('Expected a regular local file.');
    const { uploadLimits } = await client.request<Directory>('files');
    return jsonResult(
      await publishAsset(client, project.id, path, await openAsBlob(source), uploadLimits, {
        expectedVersion,
        fileId: file?.id,
        put: fetchImpl,
        requestId
      })
    );
  } catch (error) {
    const status = error instanceof AssetApiError ? error.status : 0;
    const code =
      status === 401 || status === 403
        ? 5
        : status === 404
          ? 3
          : status === 400
            ? 2
            : status === 409 || status === 429
              ? 4
              : 1;
    const message = error instanceof Error ? error.message : 'Asset operation failed.';
    return json
      ? {
          exitCode: code,
          stdout: '',
          stderr:
            JSON.stringify({
              error: error instanceof AssetApiError && error.code ? error.code : message,
              ...(status ? { status } : {})
            }) + '\n'
        }
      : errResult(message, code);
  }
}
