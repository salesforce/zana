import { describe, expect, it } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { entries } from '../entries/agents.js';
import { CLI_FRIENDLY_MODE_HELP, CONFIRM_QUIT_RESTORE_HELP } from '../../cli-friendly-mode-copy';
import { searchSettings } from '../index.js';
import { SETTINGS_SUBSECTIONS } from '../../../views/settings/settings-navigation';

const snapshot = { config: {} as AppConfig };
const top = (q: string, n = 5) => searchSettings(q, snapshot, { entries }).slice(0, n).map((h) => h.entry.id);

describe('CLI-friendly mode and regrouped idle entries', () => {
  it.each(['cli friendly', 'keep closed', 'retention', 'cli'])('"%s" finds the new entry', (q) => {
    expect(searchSettings(q, snapshot, { entries }).map((h) => h.entry.id)).toContain('agents.cli-friendly-mode');
  });

  it('the old Stop idle thread sessions label still finds the renamed row', () => {
    expect(top('Stop idle thread')).toContain('agents.thread-session-release');
    expect(entries.find((e) => e.id === 'agents.thread-session-release')?.label).toBe('Stop idle Modern threads');
  });

  it.each(['idle handling', 'follow-ups'])('"%s" finds the renamed section', (q) => {
    expect(searchSettings(q, snapshot, { entries }).map((h) => h.entry.id)).toContain('agents.auto-close-idle.intro');
  });

  it('keeps both legacy anchors resolvable and every agents anchor in navigation', () => {
    const nav = new Set((SETTINGS_SUBSECTIONS.agents ?? []).map((s) => s.id));
    expect(nav.has('auto-close-idle')).toBe(true);
    expect(nav.has('agent-automation')).toBe(true);
    for (const entry of entries) if (entry.anchor) expect(nav.has(entry.anchor)).toBe(true);
    expect(entries.find((e) => e.id === 'agents.cli-friendly-mode')?.anchor).toBe('after-agent-finishes');
    expect(nav.has('after-agent-finishes')).toBe(true);
  });

  it('restore copy (#855): search entries carry the same text the view renders, with one verb and phrase', () => {
    const confirm = entries.find((e) => e.id === 'agents.confirm-quit')?.help ?? '';
    expect(confirm).toContain(CONFIRM_QUIT_RESTORE_HELP);
    expect(entries.find((e) => e.id === 'agents.cli-friendly-mode')?.help).toBe(CLI_FRIENDLY_MODE_HELP);
    for (const text of [CLI_FRIENDLY_MODE_HELP, CONFIRM_QUIT_RESTORE_HELP]) {
      expect(text).toContain('reopen on the same conversation the next time you start Zana');
      expect(text).not.toMatch(/relaunch|resume/i);
    }
  });
});
