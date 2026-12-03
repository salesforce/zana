import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, FileText, Folder, RefreshCw, Upload, Users } from 'lucide-react';
import type { AssetDirectory, AssetProject } from '@zana-ai/zcc-desktop-contract';
import { assetBridge, refreshAssets, useAssetCatalog } from '../../lib/project-assets.js';
import { ipcErrorMessage } from '../../lib/ipc-error.js';
import './project-assets.css';

export function ProjectAssetsView() {
  const { assetProjectId } = useParams();
  const { data, loaded, error, revision } = useAssetCatalog();
  const project = data?.projects.find((row) => row.id === assetProjectId);
  if (!data || !project)
    return (
      <section className="project-assets-page">
        <h1>Project assets</h1>
        <p role="status">
          {error || (!loaded ? 'Checking project access…' : 'This project is unavailable for your account.')}
        </p>
        <button className="btn" onClick={() => void refreshAssets()}>
          Refresh
        </button>
      </section>
    );
  return (
    <AssetFiles
      key={project.id + data.accountId}
      project={project}
      revision={revision}
      organization={data.organizations.find((o) => o.id === project.organizationId)?.name}
    />
  );
}

function AssetFiles({
  project,
  revision,
  organization
}: {
  project: AssetProject;
  revision: number;
  organization?: string;
}) {
  const [path, setPath] = useState('');
  const [listing, setListing] = useState<AssetDirectory>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let current = true;
    setListing(undefined);
    setError('');
    assetBridge()!
      .directory(project.id, path)
      .then(
        (result) => {
          if (current) setListing(result);
        },
        (e) => {
          if (current) setError(ipcErrorMessage(e, 'Could not read project assets.'));
        }
      );
    return () => {
      current = false;
    };
  }, [project.id, path, retry, revision]);
  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (e) {
      setError(ipcErrorMessage(e, 'Could not complete the action.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="project-assets-page" aria-label={project.name + ' assets'}>
      <p className="asset-location">{[organization, project.name].filter(Boolean).join(' / ')}</p>
      <header>
        <h1>Assets</h1>
        <div className="asset-actions">
          {project.canManage && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => void run(() => assetBridge()!.open(project.id, 'access'))}
            >
              <Users size={14} />
              Manage access
            </button>
          )}
          {project.canWrite && (
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (await assetBridge()!.upload(project.id, path)) {
                    setMessage('File published.');
                    setRetry((n) => n + 1);
                  }
                })
              }
            >
              <Upload size={14} />
              Upload file
            </button>
          )}
        </div>
      </header>
      <div className="asset-dir-heading">
        <h2>{path || 'Project files'}</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Refresh assets"
          onClick={() => {
            void refreshAssets();
          }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {path && (
        <button className="btn" onClick={() => setPath(path.split('/').slice(0, -1).join('/'))}>
          <ArrowLeft size={14} />
          Up one folder
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!listing && !error && <p role="status">Loading files…</p>}
      {listing && (
        <div className="asset-file-list">
          {listing.folders.map((folder) => (
            <button key={folder.path} onClick={() => setPath(folder.path)}>
              <Folder size={16} />
              {folder.name}
            </button>
          ))}
          {listing.files.map((file) => (
            <button
              key={file.id}
              onClick={() => void run(() => assetBridge()!.open(project.id, 'files', file.id))}
            >
              <FileText size={16} />
              <span>{file.path.split('/').at(-1)}</span>
              <small>Version {file.version}</small>
            </button>
          ))}
          {!listing.folders.length && !listing.files.length && (
            <p>
              {project.canWrite
                ? 'Upload the first file or add a file from a thread.'
                : 'No files have been published yet.'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
