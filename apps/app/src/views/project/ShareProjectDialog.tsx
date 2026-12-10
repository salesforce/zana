import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../components/Modal.js';
import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { assetBridge, refreshAssets, useAssetCatalog } from '../../lib/project-assets.js';
import { product } from '../../lib/product-client.js';
import { ipcErrorMessage } from '../../lib/ipc-error.js';
import type { ProjectAssetsApi } from '@zana-ai/zcc-desktop-contract';
import './project-assets.css';

export function ShareProjectDialog({
  local,
  onClose,
  onCreated
}: {
  local?: { id: string; name: string };
  onClose(): void;
  onCreated(id: string): void;
}) {
  const { data, loaded, error: catalogError } = useAssetCatalog();
  const [creationId] = useState(() => crypto.randomUUID());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const needsName = !local || local.name.length > 120;
  const [name, setName] = useState(needsName ? '' : local.name);
  const [chosenOrg, setChosenOrg] = useState('');
  const [member, setMember] = useState('');
  const [members, setMembers] = useState<Awaited<ReturnType<ProjectAssetsApi['members']>>>([]);
  const [memberError, setMemberError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const orgs = data?.organizations.filter((o) => o.role !== 'viewer') ?? [];
  const org = orgs.find((o) => o.id === chosenOrg)?.id ?? orgs[0]?.id ?? '';
  useEffect(() => {
    let active = true;
    setMembers([]);
    setMember('');
    setMemberError('');
    if (org)
      assetBridge()!
        .members(org)
        .then(
          (next) => {
            if (active) setMembers(next.filter((m) => m.id !== data?.accountId));
          },
          (e) => {
            if (active) setMemberError(ipcErrorMessage(e, 'Could not load organization members.'));
          }
        );
    return () => {
      active = false;
    };
  }, [org, data?.accountId]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(ipcErrorMessage(e, 'Could not share the project.'));
    } finally {
      setBusy(false);
    }
  }
  const title = local ? 'Share ' + local.name : 'New shared project';
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {data && org && (
            <button
              className="btn primary"
              disabled={busy || !name.trim()}
              onClick={() =>
                void run(async () => {
                  const result = await assetBridge()!.create({
                    organizationId: org,
                    localId: local?.id,
                    creationId,
                    name: name.trim(),
                    memberId: member || undefined
                  });
                  await refreshAssets();
                  if (mounted.current) onCreated(result.id);
                })
              }
            >
              {local ? 'Share project' : 'Create project'}
            </button>
          )}
        </>
      }
    >
      {catalogError ? (
        <>
          <p role="alert">{catalogError}</p>
          <button className="btn" onClick={() => void refreshAssets()}>
            Try again
          </button>
        </>
      ) : !loaded ? (
        <p role="status">Checking account…</p>
      ) : !data ? (
        <button
          className="btn primary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await product.sharedClient.signIn();
              await refreshAssets();
            })
          }
        >
          Sign in to Zana
        </button>
      ) : !org ? (
        <>
          <p>Create or join an organization with permission to publish projects.</p>
          <button className="btn" onClick={() => void run(() => assetBridge()!.open())}>
            Open organizations
          </button>
        </>
      ) : (
        <div className="asset-form">
          {needsName && (
            <label>
              {local ? 'Shared project name' : 'Project name'}
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <label>
            Organization
            <PopoverPicklist
              ariaLabel="Organization"
              value={org}
              options={orgs.map((o) => ({ value: o.id, label: o.name }))}
              onChange={setChosenOrg}
            />
          </label>
          <label>
            Share with
            <PopoverPicklist
              ariaLabel="Share with"
              value={member}
              options={[
                { value: '', label: 'Choose teammates later' },
                ...members.map((m) => ({ value: m.id, label: m.name, description: m.role }))
              ]}
              onChange={setMember}
            />
          </label>
          {memberError && <p role="alert">{memberError}</p>}
          <p>
            Named members can open the project and its published assets. Threads and machine access keep their
            current permissions.
          </p>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}
