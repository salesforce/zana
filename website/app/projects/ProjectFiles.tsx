'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cancelReservation, inlineLimit, publishLargeFile, type UploadAttempt, type UploadLimits, type UploadProgress } from './project-file-upload';
import ServerFiles from './ServerFiles';
import {
  CollaborationError,
  endpoint,
  errorMessage,
  locationFor,
  post,
  submit,
  useResource,
  type Act,
  type Navigate,
  type Project,
  type Selection
} from './collaboration';
import s from './projects.module.css';

type FileRow = { id: string; path: string; version: number; byteCount: number; updatedAt: number };
type Directory = { directory: string; folders: { path: string; name: string }[]; files: FileRow[]; uploadLimits?: UploadLimits };
type FileDetail = FileRow & {
  latestVersion: number;
  versions: number[];
  previewUrl: string | null;
  comments: { id: string; authorId: string; body: string; createdAt: number }[];
};
type Props = {
  project: Project;
  selection: Selection;
  navigate: Navigate;
  epoch: number;
  refresh: () => void;
  act: Act;
  busy: boolean;
};
function bytesLabel(n: number) {
  const unit = n >= 1024 ** 3 ? 'GiB' : n >= 1024 ** 2 ? 'MiB' : n >= 1024 ? 'KiB' : 'B';
  const divisor = { GiB: 1024 ** 3, MiB: 1024 ** 2, KiB: 1024, B: 1 }[unit];
  return Number((n / divisor).toFixed(1)) + ' ' + unit;
}
const parentDir = (path: string) => path.split('/').slice(0, -1).join('/');

async function encodeFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('This file could not be read.'));
    reader.readAsDataURL(file);
  });
}

type TransferState = UploadProgress | { phase: 'failed' } | { phase: 'canceled' };
const progressLabels = {
  checking: 'Checking file',
  authorizing: 'Preparing upload',
  uploading: 'Uploading file',
  publishing: 'Publishing revision'
};

function PublishFile({
  directory,
  file,
  projectId,
  limits,
  act,
  busy,
  done
}: {
  directory: string;
  file?: FileDetail;
  projectId: string;
  limits?: UploadLimits;
  act: Act;
  busy: boolean;
  done: (f: FileRow) => void;
}) {
  const maxInline = limits?.inlineBytes ?? inlineLimit;
  const maxFile = limits?.directUpload ? limits.maxFileBytes : maxInline;
  const [state, setState] = useState<TransferState | null>(null);
  const running = useRef<AbortController | null>(null);
  const retry = useRef<{ key: string; attempt: UploadAttempt } | null>(null);

  useEffect(() => () => {
    if (running.current) running.current.abort();
    else cancelReservation(projectId, retry.current?.attempt);
    running.current = null;
    retry.current = null;
  }, [projectId]);

  function discardAttempt() {
    cancelReservation(projectId, retry.current?.attempt);
    retry.current = null;
    setState(null);
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void act(async () => {
      const picked = fields.get('file');
      if (!(picked instanceof File) || !picked.name) throw new Error('Choose a file to publish.');
      if (picked.size > maxFile) throw new Error('Choose a file up to ' + bytesLabel(maxFile) + '.');
      const publication = {
        projectId,
        path: file?.path ?? [directory, String(fields.get('path') || picked.name)].filter(Boolean).join('/'),
        expectedVersion: file?.latestVersion ?? 0,
        ...(file ? { fileId: file.id } : {}),
        previewUrl: String(fields.get('previewUrl') || '') || undefined
      };
      if (picked.size <= maxInline) {
        const saved = await post<FileRow>('publish', { ...publication, contentBase64: await encodeFile(picked) });
        if (form.isConnected) {
          form.reset();
          done(saved);
        }
        return;
      }
      const key = JSON.stringify([publication, picked.name, picked.lastModified, picked.size]);
      if (retry.current?.key !== key) {
        discardAttempt();
        retry.current = { key, attempt: { requestId: crypto.randomUUID() } };
      }
      const attempt = retry.current.attempt;
      const controller = new AbortController();
      running.current = controller;
      try {
        const saved = await publishLargeFile<FileRow>(picked, publication, attempt, controller.signal, progress => {
          if (running.current === controller) setState(progress);
        });
        if (running.current === controller) {
          retry.current = null;
          setState(null);
          form.reset();
          done(saved);
        }
      } catch (error) {
        if (controller.signal.aborted) {
          cancelReservation(projectId, attempt);
          if (running.current === controller) {
            retry.current = null;
            setState({ phase: 'canceled' });
          }
        } else if (running.current === controller) {
          if (error instanceof CollaborationError && [403, 404, 409, 410].includes(error.status)) {
            discardAttempt();
          }
          setState({ phase: 'failed' });
          throw error;
        }
      } finally {
        if (running.current === controller) running.current = null;
      }
    });
  }

  const status = state && state.phase !== 'failed' && state.phase !== 'canceled' ? state : null;
  return (
    <details>
      <summary>{file ? 'Publish a new version' : 'Upload a file'}</summary>
      <form className={s.form} onSubmit={publish} onChange={discardAttempt}>
        <label>
          Local file · up to {bytesLabel(maxFile)}
          <input type="file" required name="file" disabled={busy} />
        </label>
        {!file && (
          <label>
            Destination path in {directory || 'Project root'}
            <input name="path" disabled={busy} placeholder="Uses the selected file name" maxLength={1024} />
          </label>
        )}
        <label>
          Running preview URL (optional)
          <input
            type="url"
            name="previewUrl"
            disabled={busy}
            defaultValue={file?.previewUrl ?? ''}
            placeholder="https://"
            maxLength={2048}
          />
        </label>
        {status && (
          <div>
            <p role="status">{progressLabels[status.phase]}…</p>
            {'percent' in status && (
              <div className={s.row}>
                <progress max={100} value={status.percent} aria-label={progressLabels[status.phase]} />
                <span>{status.percent}%</span>
              </div>
            )}
          </div>
        )}
        {state?.phase === 'canceled' && <p role="status">Upload canceled.</p>}
        <div className={s.row}>
          <button className={s.primary} disabled={busy}>
            {state?.phase === 'failed' ? 'Retry upload' : file ? 'Publish version' : 'Publish file'}
          </button>
          {status && status.phase !== 'publishing' && (
            <button type="button" onClick={() => running.current?.abort()}>Cancel upload</button>
          )}
        </div>
      </form>
    </details>
  );
}

export function ProjectFiles(props: Props) {
  const { project, selection, epoch, navigate, refresh, act, busy } = props;
  const [directory, setDirectory] = useState('');
  const listing = useResource<Directory>(endpoint('files', { projectId: project.id, directory }), epoch);
  const detail = useResource<FileDetail>(
    selection.file
      ? endpoint('file', { projectId: project.id, fileId: selection.file, version: selection.version })
      : null,
    epoch
  );
  const selectedPath = detail.data?.path;
  useEffect(() => {
    if (selectedPath) setDirectory(parentDir(selectedPath));
  }, [selectedPath]);
  const pick = (file?: string, version?: number) =>
    navigate({ org: project.organizationId, project: project.id, file, version: version?.toString() });
  const go = (dir: string) => {
    setDirectory(dir);
    pick();
  };
  const saved = (f: FileRow) => {
    setDirectory(parentDir(f.path));
    pick(f.id, f.version);
    refresh();
  };
  return (
    <div className={s.stack}>
      <div className={s.split}>
        <section className={s.card}>
          <h2>{project.assetTeam ? 'Team files' : 'Project files'}</h2>
          <nav aria-label="Folder path" className={s.row}>
            <button className={s.link} onClick={() => go('')}>
              Root
            </button>
            {directory &&
              directory.split('/').map((part, i, parts) => (
                <span key={i}>
                  {' '}
                  /{' '}
                  <button className={s.link} onClick={() => go(parts.slice(0, i + 1).join('/'))}>
                    {part}
                  </button>
                </span>
              ))}
          </nav>
          {listing.error ? (
            <p role="alert">{errorMessage(listing.error)}</p>
          ) : !listing.data ? (
            <p role="status">Loading files…</p>
          ) : listing.data.folders.length + listing.data.files.length ? (
            <ul className={s.rows}>
              {listing.data.folders.map((f) => (
                <li className={s.listRow} key={f.path}>
                  <button className={s.link} aria-label={'Open folder ' + f.name} onClick={() => go(f.path)}>
                    {f.name} /
                  </button>
                </li>
              ))}
              {listing.data.files.map((f) => (
                <li className={s.listRow} key={f.id}>
                  <button className={s.link} aria-pressed={selection.file === f.id} onClick={() => pick(f.id)}>
                    {f.path.split('/').pop()}
                  </button>
                  <small>v{f.version}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.muted}>No files have been published here.</p>
          )}
          {project.canWrite && listing.data && (
            <PublishFile directory={directory} projectId={project.id} limits={listing.data.uploadLimits} act={act} busy={busy} done={saved} />
          )}
        </section>
        {!selection.file ? (
          <section className={s.card}>
            <h2>File review</h2>
            <p className={s.muted}>Choose a file to open its versions and review comments.</p>
          </section>
        ) : detail.error ? (
          <p className={s.card} role="alert">
            {errorMessage(detail.error)}
          </p>
        ) : !detail.data ? (
          <p className={s.card} role="status">
            Loading file…
          </p>
        ) : (
          <FileReview
            key={detail.data.id + '-' + detail.data.version}
            file={detail.data}
            limits={listing.data ? listing.data.uploadLimits : null}
            project={project}
            act={act}
            busy={busy}
            pick={pick}
            refresh={refresh}
            saved={saved}
            removed={() => go('')}
          />
        )}
      </div>
      {!project.assetTeam && <ServerFiles
        key={project.id}
        projectId={project.id}
        canManage={project.canManage}
        canPublish={project.canWrite}
        onPublished={refresh}
      />}
    </div>
  );
}

function FileReview({
  project,
  file,
  limits,
  act,
  busy,
  pick,
  refresh,
  saved,
  removed
}: {
  project: Project;
  file: FileDetail;
  limits?: UploadLimits | null;
  act: Act;
  busy: boolean;
  pick: (file: string, version?: number) => void;
  refresh: () => void;
  saved: (f: FileRow) => void;
  removed: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFallback, setCopyFallback] = useState('');
  const params = { projectId: project.id, fileId: file.id, version: file.version };
  const download = endpoint('download', params);
  const maxPreviewBytes = 256 * 1024;
  const showText =
    file.byteCount <= maxPreviewBytes &&
    /\.(?:txt|md|markdown|html?|css|[cm]?[jt]sx?|json|ya?ml|toml|csv|py|go|rs|java|xml|sh|sql|c|cpp|rb|diff|log)$/i.test(
      file.path
    );
  const latest = file.version === file.latestVersion;
  async function copyLink() {
    const link = new URL(
      locationFor({ project: project.id, file: file.id, version: String(file.version) }),
      location.origin
    ).href;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopyFallback(link);
    }
  }
  async function fetchPreview() {
    const res = await fetch(download, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      if (res.status === 401) window.dispatchEvent(new Event('collaboration-sign-in'));
      throw new CollaborationError(res.status, '');
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error('This version could not be previewed. Use Download file.');
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let bytes = 0;
      let decoded = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxPreviewBytes) throw new Error();
        decoded += decoder.decode(chunk.value, { stream: true });
      }
      decoded += decoder.decode();
      if (decoded.includes('\0')) throw new Error();
      setPreview(decoded);
    } catch {
      await reader.cancel().catch(() => {});
      throw new Error('This version cannot be previewed as text. Use Download file.');
    } finally {
      reader.releaseLock();
    }
  }
  return (
    <section className={s.card}>
      <div className={s.header}>
        <h2>{file.path}</h2>
        <label>
          Version
          <select aria-label="Version" value={file.version} onChange={(e) => pick(file.id, Number(e.target.value))}>
            {file.versions.map((v) => (
              <option key={v} value={v}>
                v{v}
                {v === file.latestVersion ? ' · latest' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={s.muted}>
        {bytesLabel(file.byteCount)} · {new Date(file.updatedAt).toLocaleString()}
      </p>
      <div className={s.row}>
        <a className={s.download} href={download} download>
          Download file
        </a>
        <button onClick={() => void copyLink()}>{copied ? 'Version link copied' : 'Copy version link'}</button>
        {showText && (
          <button disabled={busy} onClick={() => (preview === null ? void act(fetchPreview) : setPreview(null))}>
            {preview === null ? 'Preview text' : 'Hide text'}
          </button>
        )}
        {file.previewUrl && (
          <a className={s.download} href={file.previewUrl} target="_blank" rel="noreferrer noopener">
            Open running preview ↗
          </a>
        )}
      </div>
      {copyFallback && (
        <label>
          Version link
          <input readOnly value={copyFallback} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {preview !== null && <pre className={s.preview}>{preview || '(Empty file)'}</pre>}
      {project.canWrite && latest && limits !== null && (
        <PublishFile
          directory={parentDir(file.path)}
          file={file}
          limits={limits}
          projectId={project.id}
          act={act}
          busy={busy}
          done={saved}
        />
      )}
      <h3>Review comments · v{file.version}</h3>
      {file.comments.length ? (
        <ul className={s.rows}>
          {file.comments.map((c) => (
            <li key={c.id} className={s.listRow}>
              <div>
                <small className={s.muted}>
                  {c.authorId} · {new Date(c.createdAt).toLocaleString()}
                </small>
                <p style={{ whiteSpace: 'pre-wrap' }}>{c.body}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className={s.muted}>No comments on this version.</p>
      )}
      {project.canWrite && (
        <form
          className={s.form}
          onSubmit={(e) =>
            submit(e, act, async (data) => {
              await post('comment', { ...params, body: data.get('body') });
              refresh();
            })
          }
        >
          <label>
            Comment on v{file.version}
            <textarea required name="body" rows={2} maxLength={2000} />
          </label>
          <button className={s.primary} disabled={busy}>
            Post comment
          </button>
        </form>
      )}
      {project.canManage && latest && (
        <details>
          <summary>Remove file</summary>
          <p>Removing this file deletes all its versions and review comments.</p>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await post('remove', { projectId: project.id, fileId: file.id, expectedVersion: file.latestVersion });
                removed();
                refresh();
              })
            }
          >
            Delete all versions
          </button>
        </details>
      )}
    </section>
  );
}
