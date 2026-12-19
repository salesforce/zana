import { useState } from 'react';
import type { AppConfig, CliFinishedRetention } from '@zana-ai/zcc-domain/product';
import { effectiveCliFinishedRetention } from '@zana-ai/zcc-domain/product';
import { product } from '@/lib/product-client';
import { Field } from '@/components/settings/FormFields';
import { PopoverPicklist } from '@/components/ui/PopoverPicklist';
import { CLI_FINISHED_RETENTION_HELP, retentionConfirmText } from '@/lib/cli-friendly-mode-copy';

export const KEEP_LAST_PRESETS = [0, 5, 10, 20, 50] as const;
export const KEEP_FOR_PRESETS = [1, 3, 7, 14, 30] as const;
const NO_LIMIT = 'none';

export function keepLastOptions(current: number): { value: string; label: string }[] {
  const out = KEEP_LAST_PRESETS.map((n) => ({ value: String(n), label: n === 0 ? 'None' : String(n) }));
  if (!(KEEP_LAST_PRESETS as readonly number[]).includes(current)) out.push({ value: String(current), label: `${current} (custom)` });
  return out.sort((a, b) => Number(a.value) - Number(b.value));
}

export function keepForOptions(current: number | undefined): { value: string; label: string }[] {
  const day = (n: number) => (n === 1 ? '1 day' : `${n} days`);
  const out = KEEP_FOR_PRESETS.map((n) => ({ value: String(n), label: day(n) }));
  if (current !== undefined && !(KEEP_FOR_PRESETS as readonly number[]).includes(current)) out.push({ value: String(current), label: `${day(current)} (custom)` });
  out.sort((a, b) => Number(a.value) - Number(b.value));
  return [...out, { value: NO_LIMIT, label: 'No age limit' }];
}

/** True when `next` keeps strictly fewer cards than `cur` could. */
export function isTighter(cur: CliFinishedRetention, next: CliFinishedRetention): boolean {
  if (next.maxCount < cur.maxCount) return true;
  if (next.maxCount === 0) return false;
  if (next.maxAgeDays === undefined) return false;
  return cur.maxAgeDays === undefined || next.maxAgeDays < cur.maxAgeDays;
}

/** Two retention pickers under the "Keep finished CLI agents" toggle (#854). */
export function CliFinishedRetentionSettings({ config, enabled, onUpdate }: {
  config: AppConfig;
  enabled: boolean;
  onUpdate: (patch: Partial<AppConfig>) => Promise<void>;
}) {
  const current = effectiveCliFinishedRetention(config);
  const [pending, setPending] = useState<{ policy: CliFinishedRetention; count: number | null } | null>(null);
  // Serializes edits: each request captures `current`, so overlapping ones would undo each other.
  const [busy, setBusy] = useState(false);

  const commit = (policy: CliFinishedRetention) => {
    setPending(null);
    void onUpdate({ cliFinishedRetention: policy });
  };
  const request = async (policy: CliFinishedRetention) => {
    if (busy) return;
    if (!isTighter(current, policy)) return commit(policy);
    setBusy(true);
    let count: number | null = null;
    try { count = await product.config.previewCliFinishedRetention(policy); } catch { count = null; }
    setBusy(false);
    if (count === 0) return commit(policy);
    setPending({ policy, count });
  };

  const locked = busy || pending !== null;
  const ageOff = !enabled || current.maxCount === 0 || locked;
  return (
    <>
      <Field label="Keep last" searchId="agents.cli-finished-retention.count" help="Most recent finished CLI agents kept per project.">
        <PopoverPicklist
          value={String(current.maxCount)}
          ariaLabel="Keep last"
          searchable={false}
          disabled={!enabled || locked}
          options={keepLastOptions(current.maxCount)}
          onChange={(v) => void request({ ...current, maxCount: Number(v) })}
        />
      </Field>
      <Field
        label="Keep for"
        searchId="agents.cli-finished-retention.age"
        help={current.maxCount === 0 && enabled ? 'Age does not matter while Keep last is None, because nothing is kept.' : 'Finished CLI agents older than this leave the board.'}
      >
        <PopoverPicklist
          value={current.maxAgeDays === undefined ? NO_LIMIT : String(current.maxAgeDays)}
          ariaLabel="Keep for"
          searchable={false}
          disabled={ageOff}
          options={keepForOptions(current.maxAgeDays)}
          onChange={(v) => {
            const { maxAgeDays: _drop, ...rest } = current;
            void request(v === NO_LIMIT ? rest : { ...rest, maxAgeDays: Number(v) });
          }}
        />
      </Field>
      <p className="settings-help">{CLI_FINISHED_RETENTION_HELP}</p>
      {pending && (
        <div className="peers-confirm" role="alertdialog" aria-label="Remove finished agents from the board">
          <p className="peers-confirm-text">{retentionConfirmText(pending.count)}</p>
          <div className="peers-dialog-actions">
            <button type="button" className="btn" onClick={() => setPending(null)}>Cancel</button>
            <button type="button" className="btn danger" onClick={() => commit(pending.policy)}>Remove from board</button>
          </div>
        </div>
      )}
    </>
  );
}
