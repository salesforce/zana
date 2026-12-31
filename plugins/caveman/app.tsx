import { CompressionPreview } from './CompressionPreview.js';
import { useEffect, useRef, useState } from 'react';
import { definePluginApp, requestApproval, useRpc, useZccContext } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { isMode, modes, toolLabels, purgeBinding, type Mode, type Project, type Summary } from './model.js';

const descriptions = {
  off: 'No new instructions or measurements. Previous records remain until cleared or expired.',
  concise: 'Answer concisely. No output filtering.',
  compact: 'Answer concisely and ask the agent to pipe noisy output through the filter.',
};
const row = { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } as const;
const card = {
  border: '1px solid var(--border)',
  borderRadius: 12,
  padding: 18,
  marginTop: 16,
  background: 'var(--bg-panel)',
};
const muted = { color: 'var(--text-muted)', lineHeight: 1.55 };
const format = (count: number | null) => (count === null ? '—' : count.toLocaleString());

export function CavemanPanel() {
  const rpc = useRpc();
  const { projectId } = useZccContext();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState('');
  const [data, setData] = useState<Summary>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const seq = useRef(0);
  async function load(id: string, op = 'stats', mode?: Mode) {
    const ticket = ++seq.current;
    setBusy(true);
    setError('');
    try {
      let project = projects.find((p) => p.id === id);
      if (!id) {
        const list = (await rpc.call('projects')) as Project[];
        if (ticket !== seq.current) return;
        setProjects(list);
        project = list.find((p) => p.id === projectId) ?? (list.length === 1 ? list[0] : undefined);
        if (!project) {
          setData(undefined);
          setSelected('');
          return;
        }
      }
      if (!project) return;
      if (selected !== project.id) {
        setData(undefined);
        setSelected(project.id);
      }
      let token: string | undefined;
      if (op === 'purge') {
        const decision = await requestApproval('caveman', {
          binding: purgeBinding(project),
          title: 'Clear local Caveman usage?',
          summary:
            'Clears this Project’s history and temporary originals and stops measuring open threads. The saved mode is unchanged.',
          tone: 'danger',
          confirmLabel: 'Clear history',
        });
        if (!decision.approved) {
          if (decision.reason !== 'cancelled') setError('History unchanged. Desktop approval is required.');
          return;
        }
        token = decision.token;
      }
      const result = (await rpc.call('project', { projectId: project.id, op, mode, token })) as Summary;
      if (ticket === seq.current) setData(result);
    } catch {
      if (ticket === seq.current) setError('Could not load or update this Project. Refresh to retry.');
    } finally {
      if (ticket === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    void load('');
    return () => {
      seq.current++;
    };
  }, [rpc, projectId]);
  return (
    <section style={{ height: '100%', overflow: 'auto', padding: '24px 18px' }}>
      <div style={{ margin: 'auto', maxWidth: 720 }}>
        <div style={{ ...row, justifyContent: 'space-between' }}>
          <h1 style={{ margin: 0 }}>Caveman</h1>
          <button disabled={busy} onClick={() => void load(selected)}>
            Refresh
          </button>
        </div>
        <p style={muted}>Reduce what new Codex threads read from noisy commands.</p>
        {error && <p role="alert">{error}</p>}
        {busy && <small role="status">Updating…</small>}
        {projects.length ? (
          <PopoverPicklist
            ariaLabel="Project"
            placeholder="Choose a Project"
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            value={selected}
            disabled={busy}
            searchable={projects.length > 6}
            onChange={(id) => void load(id)}
          />
        ) : (
          !busy && !error && <p>Add a Project to get started.</p>
        )}
        {data && (
          <>
            <div style={card}>
              <div style={row}>
                <h2 style={{ fontSize: 15, margin: 0 }}>Mode for new threads</h2>
                <PopoverPicklist
                  ariaLabel="Caveman mode"
                  value={data.mode}
                  disabled={busy}
                  searchable={false}
                  options={modes.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
                  onChange={(value) => {
                    if (isMode(value)) void load(selected, 'mode', value);
                  }}
                />
              </div>
              <p aria-live="polite">{descriptions[data.mode]}</p>
              <small style={muted}>
                Open threads keep their instructions. When enabled, Caveman saves local token counts and tool
                statistics. History contains no prompts or tool text.
              </small>
            </div>
            {data.mode === 'compact' && (
              <div style={card}>
                <CompressionPreview key={selected} stats={data.compression} />
              </div>
            )}
            <div style={card}>
              <h2 style={{ fontSize: 15, margin: 0 }}>Observed usage · Codex</h2>
              <p style={muted}>
                Latest totals from {data.measured} measured threads · {data.incomplete} incomplete · last 30
                days
              </p>
              {data.measured > 0 ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit,minmax(145px,1fr))',
                    gap: 12,
                  }}
                >
                  {(
                    [
                      ['Fresh input', data.fresh],
                      ['Output', data.output],
                      ['Cached input', data.cached],
                    ] as const
                  ).map(([label, n]) => (
                    <div key={label}>
                      <small>{label}</small>
                      <strong style={{ display: 'block', fontSize: 22, overflowWrap: 'anywhere' }}>
                        {format(n)}
                      </strong>
                    </div>
                  ))}
                </div>
              ) : (
                <p>No complete samples yet. Enable a mode and finish a turn in a new Codex thread.</p>
              )}
              <details style={{ marginTop: 16 }}>
                <summary style={{ cursor: 'pointer' }}>Measurement details</summary>
                <p style={muted}>
                  Reasoning tokens included in output · {format(data.reasoning)}
                  <br />
                  Reported tool bytes · {format(data.bytes)} ({data.sized} of {data.tools} observed calls)
                </p>
                <p style={muted}>
                  Snapshots update when a thread goes idle or fails. Tool reports can be missing. Usage alone
                  cannot establish savings or cost.
                </p>
                <button
                  disabled={busy || !(data.measured + data.incomplete + (data.compression?.calls ?? 0))}
                  onClick={() => void load(selected, 'purge')}
                >
                  Clear history
                </button>
              </details>
            </div>
            {data.groups.length > 0 && (
              <section style={card} aria-label="Tool activity">
                <h2 style={{ fontSize: 15, margin: 0 }}>Tool activity</h2>
                <p style={muted}>
                  Sizes reported for {format(data.sized)} of {format(data.tools)} observed calls. Missing
                  sizes are unknown.
                </p>
                {data.groups.map((group) => (
                  <details
                    key={group.category}
                    style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}
                  >
                    <summary style={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
                      {toolLabels[group.category]} ·{' '}
                      {group.bytes === null ? 'Size unknown' : format(group.bytes) + ' bytes'}
                    </summary>
                    {group.bytes !== null && data.bytes !== null && data.bytes > 0 && (
                      <div
                        aria-hidden
                        style={{
                          height: 6,
                          background: 'var(--bg-base)',
                          borderRadius: 4,
                          overflow: 'hidden',
                          marginTop: 10,
                        }}
                      >
                        <div
                          style={{
                            width: (100 * group.bytes) / data.bytes + '%',
                            height: '100%',
                            background: 'var(--accent, #328b7e)',
                          }}
                        />
                      </div>
                    )}
                    <p style={muted}>
                      {format(group.tools)} calls · {format(group.sized)} sizes reported ·{' '}
                      {format(group.durationMs)} ms total
                    </p>
                    <small style={muted}>
                      {group.category === 'legacy'
                        ? format(group.failed) + ' failed or cancelled'
                        : format(group.failed) + ' failed · ' + format(group.cancelled) + ' cancelled'}
                    </small>
                  </details>
                ))}
                <small style={muted}>
                  Commands include searches and tests. Caveman does not read the command text.
                </small>
              </section>
            )}
          </>
        )}
      </div>
    </section>
  );
}
export default definePluginApp((app) => {
  const panel = { id: 'usage', title: 'Caveman', component: CavemanPanel };
  app.slots.navPanel({ ...panel, icon: 'Gauge', placement: 'extensions' });
  app.slots.settingsSection(panel);
});
