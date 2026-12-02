import { useEffect, useState } from 'react';
import type { PluginWorkMode } from '../../lib/work-mode.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';

export function ProfileConnectionPicker({ mode, value, label, onChange }: {
  mode?: PluginWorkMode;
  value: string;
  label: string;
  onChange(id: string): void;
}) {
  const list = mode?.panel.experimental_workMode?.listConnections;
  const owner = mode?.panel.pluginId;
  const [connections, setConnections] = useState<readonly { id: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setConnections([]);
    setError(false);
    setBusy(!!list && !!owner);
    if (list && owner) {
      void Promise.resolve().then(() => list(owner)).then(options => {
        if (live) setConnections(options);
      }).catch(() => { if (live) setError(true); }).finally(() => { if (live) setBusy(false); });
    }
    return () => { live = false; };
  }, [list, owner, attempt]);
  if (!list && !value) return null;
  const options = [
    { value: '', label: busy ? 'Loading connections…' : 'Choose later' },
    ...(value && !connections.some(row => row.id === value) ? [{ value, label: value }] : []),
    ...connections.map(row => ({ value: row.id, label: row.label })),
  ];
  return <>
    <label>{label}
      <PopoverPicklist ariaLabel={label} value={value} disabled={busy} onChange={onChange}
        options={options} searchable={options.length > 8} />
    </label>
    {error && <p role="alert">Connections could not be loaded. <button className="btn small" type="button"
      onClick={() => setAttempt(attempt + 1)}>Retry</button></p>}
  </>;
}
