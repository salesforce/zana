import { useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { assetBridge, useAssetCatalog } from '../../../lib/project-assets.js';
import { ipcErrorMessage } from '../../../lib/ipc-error.js';
import type { AssetThreadFile } from '@zana-ai/zcc-desktop-contract';

export function ThreadAssetAction(file: Omit<AssetThreadFile, 'sharedProjectId'>) {
  const target = useAssetCatalog((s) => s.data?.projects.find((p) => p.localId === file.projectId && p.canWrite));
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState('');
  if (!target) return null;
  async function publish() {
    if (!target || state !== 'idle') return;
    setState('busy');
    setError('');
    try {
      const published = await assetBridge()!.publishThread({ ...file, sharedProjectId: target.id });
      setState(published ? 'done' : 'idle');
    } catch (e) {
      setError(ipcErrorMessage(e, 'Could not publish this file.'));
      setState('idle');
    }
  }
  return (
    <>
      <button
        type="button"
        className="asset-publish"
        title={'Publish this file to ' + target.name}
        disabled={state !== 'idle'}
        onClick={() => void publish()}
      >
        <FilePlus2 size={13} />
        {state === 'done' ? 'Added to Assets' : state === 'busy' ? 'Publishing…' : 'Add to Assets'}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
