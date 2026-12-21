// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { AgentsTab } from '@/views/settings/AgentsSettingsView';
import { entries as agentsEntries } from '@/lib/settings-search/entries/agents';
import { CLI_FRIENDLY_MODE_HELP } from '@/lib/cli-friendly-mode-copy';
import { SETTINGS_SUBSECTIONS } from '@/views/settings/settings-navigation';
import { findSecretValueViolations } from '@/lib/settings-search/secrets';

vi.mock('@/components/ui/PopoverPicklist', () => ({ PopoverPicklist: (props: any) => <select aria-label={props.ariaLabel} value={props.value} onChange={event => props.onChange(event.target.value)}>
  {props.options.map((row: any) => <option key={row.value} value={row.value}>{row.label}</option>)}
</select> }));

const hp = vi.hoisted(() => ({ preview: vi.fn() }));
// `product` is a Proxy, so wrap it rather than spread it.
vi.mock('@/lib/product-client', async (orig) => {
  const mod = await orig<typeof import('@/lib/product-client')>();
  const product = new Proxy(mod.product, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      return key === 'config' ? { ...value, previewCliFinishedRetention: (p: unknown) => hp.preview(p) } : value;
    }
  });
  return { ...mod, product };
});
afterEach(() => { cleanup(); hp.preview.mockReset(); });

const config: AppConfig = {
  version: 1,
  theme: 'system',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null,
  worktreeIsolationDefault: true
};

describe('AgentsTab worktree isolation', () => {
  it('renders the global default as an accessible checked control', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('Git worktrees');
    expect(html).toContain('Prefer a new git worktree by default');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Prefer a new git worktree by default"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('Durable squads use their own project and squad settings');
  });

  it('places PTY session ceilings under CLI Agent', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('CLI Agent');
    expect(html).toContain('Max live sessions');
    expect(html).toContain('Agent heap limit (MB)');
    expect(html).toContain('Remote defaults');
    expect(html).not.toContain('Performance &amp; limits');
  });

  it('offers a global toggle to include scheduled agents in Agent View', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('settings-anchor-scheduled');
    expect(html).toContain('>Scheduled<');
    expect(html).toContain('Include scheduled agents in Agent View');
    expect(html).toContain('aria-label="Include scheduled agents in Agent View"');
    expect(html).toContain('Scheduled column');
    expect(html).toContain('Off hides every scheduled session from Agent View');
    expect(html).toContain('including one that is currently working');
    expect(html).toContain('Scheduled runs never appear under a project in the sidebar');
    expect(html).toContain(
      'aria-checked="true" aria-label="Include scheduled agents in Agent View"'
    );
  });

  describe('Scheduled runs use my Claude config', () => {
    const toggle = () => screen.getByRole('switch', { name: 'Scheduled runs use my Claude config' });
    const mount = (cfg: AppConfig, onUpdate = vi.fn().mockResolvedValue(undefined)) => {
      render(<AgentsTab config={cfg} onConfigDraft={vi.fn()} onUpdate={onUpdate} />);
      return onUpdate;
    };

    it('defaults off, explains the trade-off, and persists a toggle on', () => {
      const onUpdate = mount(config);
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      expect(document.body.textContent).toContain('MCP servers, plugins or hooks');
      expect(document.body.textContent).toContain('giving up that isolation');
      fireEvent.click(toggle());
      expect(onUpdate).toHaveBeenCalledWith({ automatedUseUserConfig: true });
    });

    it('reflects a persisted on value and toggles off', () => {
      const onUpdate = mount({ ...config, automatedUseUserConfig: true });
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      fireEvent.click(toggle());
      expect(onUpdate).toHaveBeenCalledWith({ automatedUseUserConfig: false });
    });

    it('has a settings-search entry in the Scheduled subsection that reports the value', () => {
      const entry = agentsEntries.find(e => e.id === 'agents.scheduled.use-user-config')!;
      expect(entry.anchor).toBe('scheduled');
      expect(entry.label).toBe('Scheduled runs use my Claude config');
      expect(entry.value!({ config } as never)).toBe('Off');
      expect(entry.value!({ config: { ...config, automatedUseUserConfig: true } } as never)).toBe('On');
    });
  });

  it('exposes a Default plan mode picklist that defaults to Infer (freeform)', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('Default plan mode');
    expect(html).toContain('aria-label="Default plan mode"');
    // Absent config → the picklist shows the infer default (today's behavior).
    expect(html).toContain('Infer plan from goal');
  });

  it('reflects a persisted structured default in the plan-mode picklist', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={{ ...config, teamDefaultCoordinationMode: 'structured' }}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('Plan provided in goal');
  });

  it('uses orchestrator (not coordinator) in Teams organization help text', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('each orchestrator and its workers together');
    expect(html).toContain('one orchestrator row per run');
    expect(html).not.toContain('each coordinator and its workers');
    expect(html).not.toContain('one coordinator row per run');
  });

  it('groups CLI Agent, Overseer, and Auto mode after general settings, Auto mode last', () => {
    const html = renderToStaticMarkup(
      <AgentsTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const guidance = html.indexOf('settings-anchor-agent-guidance');
    const worktrees = html.indexOf('settings-anchor-git-worktrees');
    const idle = html.indexOf('settings-anchor-auto-close-idle');
    const cli = html.indexOf('settings-anchor-legacy-agent');
    const overseer = html.indexOf('settings-anchor-overseer');
    const autoMode = html.indexOf('settings-anchor-auto-mode');
    expect(guidance).toBeGreaterThan(-1);
    expect(worktrees).toBeGreaterThan(guidance);
    expect(idle).toBeGreaterThan(worktrees);
    expect(cli).toBeGreaterThan(idle);
    expect(overseer).toBeGreaterThan(cli);
    expect(autoMode).toBeGreaterThan(overseer);
    expect(html.lastIndexOf('<h3>')).toBe(html.indexOf('<h3>Auto mode</h3>'));
  });
});

describe('AgentsTab phone notification settings', () => {
  const render = (over: Partial<AppConfig> = {}) =>
    renderToStaticMarkup(
      <AgentsTab
        config={{ ...config, ...over }}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );

  it('shows the shipped defaults under Agent attention', () => {
    const html = render();
    const attention = html.indexOf('settings-anchor-agent-attention');
    const scheduled = html.indexOf('settings-anchor-scheduled');
    for (const label of [
      'Phone notifications: default level',
      'Phone notifications: child thread level',
      'Show previews in phone notifications'
    ]) {
      const at = html.indexOf(label);
      expect(at).toBeGreaterThan(attention);
      expect(at).toBeLessThan(scheduled);
    }
    expect(html).toContain('All activity');
    expect(html).toContain('Needs input only');
    expect(html).toContain('aria-label="Show previews in phone notifications"');
    expect(html).toContain('aria-checked="true" aria-label="Show previews in phone notifications"');
  });

  it('reflects configured levels and the previews opt-out', () => {
    const html = render({
      notificationDefaultLevel: 'muted',
      notificationChildLevel: 'inherit',
      notificationPreviews: false
    });
    expect(html).toContain('Muted');
    expect(html).toContain('Same as default');
    expect(html).toContain('aria-checked="false" aria-label="Show previews in phone notifications"');
  });

  it('falls back to the shipped defaults when the stored values are not valid levels', () => {
    const html = render({
      notificationDefaultLevel: 'loud' as never,
      notificationChildLevel: 7 as never
    });
    expect(html).toContain('All activity');
    expect(html).toContain('Needs input only');
  });
});

describe('Agents settings search entries', () => {
  const snapshot = (over: Partial<AppConfig> = {}) => ({ config: { ...config, ...over } });
  const byId = new Map(agentsEntries.map((e) => [e.id, e]));
  const valueOf = (id: string, over: Partial<AppConfig> = {}) => byId.get(id)?.value?.(snapshot(over));

  it('has unique ids and every dependsOn points at an entry', () => {
    expect(byId.size).toBe(agentsEntries.length);
    for (const e of agentsEntries) if (e.dependsOn) expect(byId.has(e.dependsOn)).toBe(true);
  });

  it('never exposes a value on a secret-looking entry', () => {
    expect(findSecretValueViolations(agentsEntries)).toEqual([]);
  });

  it('renders a data-settings-target for every entry when all gates are open', () => {
    const open: AppConfig = {
      ...config,
      idleTriageEnabled: true,
      heartbeatEnabled: true,
      autoCloseIdleEnabled: true,
      overseerMode: 'on',
      overseerLlmTierEnabled: true,
      autoModeEnabled: true,
      apiErrorResume: { enabled: true, rules: [{ id: 'r1', match: 'overloaded', matchMode: 'contains', message: 'continue', delaySeconds: 30, enabled: true }], maxPerWindow: 3, windowMinutes: 15 }
    };
    const html = renderToStaticMarkup(
      <AgentsTab config={open} onConfigDraft={vi.fn()} onUpdate={vi.fn().mockResolvedValue(undefined)} />
    );
    for (const e of agentsEntries) expect(html).toContain(`data-settings-target="${e.id}"`);
  });

  it('reads defaults when config fields are absent', () => {
    expect(valueOf('agents.worktree-default')).toBe('On');
    expect(valueOf('agents.auto-name-tabs')).toBe('On');
    expect(valueOf('agents.list-organization')).toBe('By status');
    expect(valueOf('agents.project-navigation')).toBe('Sessions');
    expect(valueOf('agents.flow-all-view')).toBe('Combined canvas');
    expect(valueOf('agents.default-plan-mode')).toBe('Infer plan from goal');
    expect(valueOf('agents.idle-triage-delay')).toBe('20');
    expect(valueOf('agents.idle-triage-sensitivity')).toBe('Medium');
    expect(valueOf('agents.squad-idle-timeout')).toBe('45');
    expect(valueOf('agents.squad-blocked-wait')).toBe('240');
    expect(valueOf('agents.max-autonomous-rounds')).toBe('30');
    expect(valueOf('agents.max-live-sessions')).toBeUndefined();
    expect(valueOf('agents.overseer-mode')).toBe('Off');
    expect(valueOf('agents.auto-mode-enabled')).toBe('On');
    expect(valueOf('agents.inject-bundled-skills')).toBe('On');
    expect(valueOf('agents.notification-default-level')).toBe('All activity');
    expect(valueOf('agents.notification-child-level')).toBe('Needs input only');
    expect(valueOf('agents.notification-previews')).toBe('On');
  });

  it('idle timeout help does not claim heartbeats reset the clock and explains blockers', () => {
    const help = byId.get('agents.squad-idle-timeout')!.help!;
    expect(help).not.toMatch(/heartbeat/i);
    expect(help).toMatch(/question awaits a person/);
    expect(byId.get('agents.squad-blocked-wait')?.help).toContain('Default is 240 minutes');
  });

  it('edits the blocked wait in minutes and clamps on blur', () => {
    const onConfigDraft = vi.fn();
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<AgentsTab config={config} onConfigDraft={onConfigDraft} onUpdate={onUpdate} />);
    const input = screen.getByText('Squad max blocked wait (minutes, 0 = 24 hours)').closest('label, div')!.parentElement!.querySelector('input') as HTMLInputElement
      ?? document.querySelector('[data-settings-target="agents.squad-blocked-wait"] input') as HTMLInputElement;
    expect(input.value).toBe('240');
    fireEvent.change(input, { target: { value: '30' } });
    expect(onConfigDraft).toHaveBeenCalledWith(expect.objectContaining({ autonomousBlockedWaitMs: 30 * 60000 }));
    fireEvent.change(input, { target: { value: '0' } });
    expect(onConfigDraft).toHaveBeenCalledWith(expect.objectContaining({ autonomousBlockedWaitMs: 0 }));
    fireEvent.blur(input, { target: { value: '99999' } });
    expect(onUpdate).toHaveBeenCalledWith({ autonomousBlockedWaitMs: 1440 * 60000 });
    fireEvent.blur(input, { target: { value: '' } });
    expect(onUpdate).toHaveBeenCalledWith({ autonomousBlockedWaitMs: 240 * 60000 });
    fireEvent.blur(input, { target: { value: '0' } });
    expect(onUpdate).toHaveBeenCalledWith({ autonomousBlockedWaitMs: 0 });
  });

  it('indexes current worktree help for Squad defaults', () => {
    expect(byId.get('agents.git-worktrees.intro')?.help).toContain('Durable squads use their own project and squad settings');
    expect(byId.get('agents.worktree-default')?.help).toContain('Squads use it when their project and Squad settings use default behavior');
  });

  it('reads configured values', () => {
    expect(valueOf('agents.list-organization', { agentsListOrganization: 'team-run' })).toBe('By Squad run');
    expect(valueOf('agents.project-navigation', { projectNavigationOrganization: 'team-runs' })).toBe('Squad runs');
    expect(valueOf('agents.flow-all-view', { flowAllOrganization: 'team-runs' })).toBe('Separate Squad runs');
    expect(valueOf('agents.default-plan-mode', { teamDefaultCoordinationMode: 'structured' })).toBe('Plan provided in goal');
    expect(valueOf('agents.idle-triage-sensitivity', { idleAttentionSensitivity: 'high' })).toBe('High');
    expect(valueOf('agents.squad-idle-timeout', { autonomousTimeoutMs: 0 })).toBe('0');
    expect(valueOf('agents.squad-idle-timeout', { autonomousTimeoutMs: 120_000 })).toBe('2');
    expect(valueOf('agents.squad-blocked-wait', { autonomousBlockedWaitMs: 0 })).toBe('0');
    expect(valueOf('agents.squad-blocked-wait', { autonomousBlockedWaitMs: 90 * 60_000 })).toBe('90');
    expect(valueOf('agents.max-live-sessions', { maxLiveSessions: 12 })).toBe('12');
    expect(valueOf('agents.overseer-mode', { overseerMode: 'dryRun' })).toBe('Dry-run (observe only)');
    expect(valueOf('agents.overseer-deny-patterns', { overseerDenyPatterns: ['git push'] })).toEqual(['git push']);
    expect(valueOf('agents.heartbeat-message', { heartbeatMessage: 'Keep going' })).toBe('Keep going');
    expect(valueOf('agents.inject-product-guidance', { injectProductGuidance: false })).toBe('Off');
    expect(valueOf('agents.auto-mode-enabled', { autoModeEnabled: false })).toBe('Off');
    expect(valueOf('agents.notification-default-level', { notificationDefaultLevel: 'muted' })).toBe('Muted');
    expect(valueOf('agents.notification-child-level', { notificationChildLevel: 'inherit' })).toBe('Same as default');
    expect(valueOf('agents.notification-child-level', { notificationChildLevel: 'muted' })).toBe('Muted');
    expect(valueOf('agents.notification-previews', { notificationPreviews: false })).toBe('Off');
  });

  it('evaluates every value accessor without throwing', () => {
    for (const e of agentsEntries) expect(() => e.value?.(snapshot())).not.toThrow();
  });
});

describe('AgentsTab scheduled run limit', () => {
  const mount = (c: AppConfig = config) => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const onConfigDraft = vi.fn();
    render(<AgentsTab config={c} onConfigDraft={onConfigDraft} onUpdate={onUpdate} />);
    return { onUpdate, onConfigDraft };
  };

  it('defaults to 5 runs and automatic overflow', () => {
    mount();
    expect((screen.getByLabelText('Max scheduled runs at once') as HTMLInputElement).value).toBe('5');
    expect((screen.getByRole('combobox', { name: 'When the limit is reached' }) as HTMLSelectElement).value).toBe('auto');
  });

  it('shows saved values', () => {
    mount({ ...config, scheduledRunConcurrency: 8, scheduledRunOverflow: 'skip' });
    expect((screen.getByLabelText('Max scheduled runs at once') as HTMLInputElement).value).toBe('8');
    expect((screen.getByRole('combobox', { name: 'When the limit is reached' }) as HTMLSelectElement).value).toBe('skip');
  });

  it('drafts while typing and clamps on blur', () => {
    const { onUpdate, onConfigDraft } = mount();
    const input = screen.getByLabelText('Max scheduled runs at once');
    fireEvent.change(input, { target: { value: '7' } });
    expect(onConfigDraft).toHaveBeenCalledWith({ ...config, scheduledRunConcurrency: 7 });
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(onConfigDraft).toHaveBeenCalledTimes(1);
    // Empty or invalid falls back to the default (5); numbers clamp to 1-20.
    for (const [raw, want] of [['7', 7], ['0', 1], ['50', 20], ['', 5], ['abc', 5]] as const) {
      fireEvent.blur(input, { target: { value: raw } });
      expect(onUpdate).toHaveBeenLastCalledWith({ scheduledRunConcurrency: want });
    }
  });

  it('writes each overflow choice', () => {
    const { onUpdate } = mount();
    const select = screen.getByRole('combobox', { name: 'When the limit is reached' });
    for (const v of ['queue', 'skip', 'auto']) {
      fireEvent.change(select, { target: { value: v } });
      expect(onUpdate).toHaveBeenLastCalledWith({ scheduledRunOverflow: v });
    }
  });
});

describe('AgentsTab idle Modern threads', () => {
  it('defaults to 30 minutes, offers Never, and saves the picked minutes', () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<AgentsTab config={config} onConfigDraft={vi.fn()} onUpdate={onUpdate} />);
    const picker = screen.getByLabelText('Stop idle Modern threads') as HTMLSelectElement;
    expect(picker.value).toBe('30');
    expect([...picker.options].map((option) => option.textContent)).toEqual([
      'After 30 minutes', 'After 1 hour', 'After 2 hours', 'After 4 hours', 'After 8 hours', 'Never'
    ]);
    fireEvent.change(picker, { target: { value: '0' } });
    expect(onUpdate).toHaveBeenCalledWith({ threadSessionReleaseMinutes: 0 });
  });

  it('keeps a hand-edited value selectable and labels it in search', () => {
    render(<AgentsTab config={{ ...config, threadSessionReleaseMinutes: 45 }} onConfigDraft={vi.fn()} onUpdate={vi.fn()} />);
    const picker = screen.getByLabelText('Stop idle Modern threads') as HTMLSelectElement;
    expect(picker.value).toBe('45');
    expect(picker.options[0]?.textContent).toBe('After 45 minutes');
    const entry = agentsEntries.find((row) => row.id === 'agents.thread-session-release');
    expect(entry?.value?.({ config } as never)).toBe('After 30 minutes');
    expect(entry?.value?.({ config: { ...config, threadSessionReleaseMinutes: 0 } } as never)).toBe('Never');
  });
});

describe('AgentsTab resume after API errors', () => {
  it('renders the section for a config with no apiErrorResume and no window.cc', () => {
    const html = renderToStaticMarkup(
      <AgentsTab config={config} onConfigDraft={vi.fn()} onUpdate={vi.fn().mockResolvedValue(undefined)} />
    );
    expect(html).toContain('Resume after API errors');
    expect(html).toContain('settings-anchor-api-error-resume');
  });
});

describe('AgentsTab CLI-friendly mode and regrouped close settings', () => {
  const html = () =>
    renderToStaticMarkup(
      <AgentsTab config={config} onConfigDraft={vi.fn()} onUpdate={vi.fn().mockResolvedValue(undefined)} />
    );

  const toggleOn = async (cfg: AppConfig = config) => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<AgentsTab config={cfg} onConfigDraft={vi.fn()} onUpdate={onUpdate} />);
    const toggle = screen.getByLabelText('Keep finished CLI agents on the board');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(toggle); });
    return onUpdate;
  };

  it('toggle on seeds the default retention policy when it would remove nothing', async () => {
    hp.preview.mockResolvedValue(0);
    const onUpdate = await toggleOn();
    expect(hp.preview).toHaveBeenCalledWith({ maxCount: 20, maxAgeDays: 7 });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({ cliFriendlyModeEnabled: true, cliFinishedRetention: { maxCount: 20, maxAgeDays: 7 } });
  });

  it('toggle on keeps the legacy policy when the default would remove cards', async () => {
    hp.preview.mockResolvedValue(3);
    const onUpdate = await toggleOn();
    expect(onUpdate).toHaveBeenCalledWith({ cliFriendlyModeEnabled: true });
  });

  it('toggle on keeps the legacy policy when the preview fails', async () => {
    hp.preview.mockRejectedValue(new Error('down'));
    const onUpdate = await toggleOn();
    expect(onUpdate).toHaveBeenCalledWith({ cliFriendlyModeEnabled: true });
  });

  it('toggle on with a stored policy skips the preview', async () => {
    const onUpdate = await toggleOn({ ...config, cliFinishedRetention: { maxCount: 10 } });
    expect(hp.preview).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith({ cliFriendlyModeEnabled: true });
  });

  it('retention search entries report the effective values', () => {
    const count = agentsEntries.find((e) => e.id === 'agents.cli-finished-retention.count')!;
    const age = agentsEntries.find((e) => e.id === 'agents.cli-finished-retention.age')!;
    expect(count.value?.({ config } as never)).toBe('50');
    expect(count.value?.({ config: { ...config, cliFinishedRetention: { maxCount: 0 } } } as never)).toBe('None');
    expect(age.value?.({ config } as never)).toBe('No age limit');
    expect(age.value?.({ config: { ...config, cliFinishedRetention: { maxCount: 5, maxAgeDays: 1 } } } as never)).toBe('1 day');
    expect(age.value?.({ config: { ...config, cliFinishedRetention: { maxCount: 5, maxAgeDays: 7 } } } as never)).toBe('7 days');
  });

  it('reflects a saved on value and shows the canonical help', () => {
    render(<AgentsTab config={{ ...config, cliFriendlyModeEnabled: true }} onConfigDraft={vi.fn()} onUpdate={vi.fn()} />);
    expect(screen.getByLabelText('Keep finished CLI agents on the board').getAttribute('aria-checked')).toBe('true');
    // The cross-reference renders as a link, so the help is split across elements: match whole-paragraph text.
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === CLI_FRIENDLY_MODE_HELP)).toBeTruthy();
  });

  it('renders every cross-reference as a link that scrolls to its section', () => {
    render(<AgentsTab config={{ ...config, autoCloseIdleEnabled: true }} onConfigDraft={vi.fn()} onUpdate={vi.fn()} />);
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      for (const [name, href] of [
        ['Keep finished CLI agents on the board', '#after-agent-finishes'],
        ['Idle, closing & follow-ups', '#auto-close-idle'],
        ['Auto-close idle agents', '#auto-close-idle'],
        ['After an agent finishes', '#after-agent-finishes']
      ] as const) {
        const links = screen.getAllByRole('link', { name });
        expect(links.every((l) => l.getAttribute('href') === href), name).toBe(true);
      }
      fireEvent.click(screen.getAllByRole('link', { name: 'Auto-close idle agents' })[0]!);
      expect(scroll).toHaveBeenCalled();
      expect(screen.getByRole('link', { name: 'Experimental > Wrap up before closing' }).getAttribute('href')).toBe('/settings/experimental#experimental.close-wrap-up');
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('routes the Wrap up before closing link through history and marks the origin row for Back', () => {
    const seen: string[] = [];
    let back: () => void = () => undefined;
    function Probe() {
      const l = useLocation();
      const go = useNavigate();
      back = () => void go(-1);
      seen.push(`${l.pathname}${l.hash}`);
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/settings/agents']}>
        <Probe />
        <AgentsTab config={config} onConfigDraft={vi.fn()} onUpdate={vi.fn()} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Experimental > Wrap up before closing' }));
    expect(seen.at(-1)).toBe('/settings/experimental#experimental.close-wrap-up');
    // The origin entry was stamped with the row the link sits in, so Back reveals it.
    act(() => back());
    expect(seen.at(-1)).toBe('/settings/agents#agents.close-idle-peers');
  });

  it('orders sections idle, after-finishes, automation, CLI Agent', () => {
    const out = html();
    const at = (id: string) => out.indexOf(`settings-anchor-${id}`);
    const order = ['scheduled', 'agent-heartbeat', 'api-error-resume', 'auto-close-idle', 'after-agent-finishes', 'agent-automation', 'legacy-agent'].map(at);
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(SETTINGS_SUBSECTIONS.agents?.map((x) => x.id).slice(5, 12)).toEqual([
      'scheduled', 'agent-heartbeat', 'api-error-resume', 'auto-close-idle', 'after-agent-finishes', 'agent-automation', 'legacy-agent'
    ]);
  });

  it('renders renamed section, sub-headings and the static quit copy', () => {
    const out = html();
    expect(out).toContain('Idle, closing &amp; follow-ups');
    expect(out).not.toContain('Idle handling &amp; follow-ups');
    expect(out).toContain('When idle (timer)');
    expect(out).toContain('When an agent asks (MCP tools; relaunch to apply)');
    expect(out).toContain('Let agents launch squads via MCP.');
    expect(out).toContain('Quitting closes running sessions in Zana.');
    expect(out).toContain('reopen on the same conversation the next time you start Zana');
    expect(out).toContain('Only running processes count.');
    const idle = out.indexOf('settings-anchor-auto-close-idle');
    const after = out.indexOf('settings-anchor-after-agent-finishes');
    const auto = out.indexOf('settings-anchor-agent-automation');
    const slice = (a: number, b: number) => out.slice(a, b);
    expect(slice(idle, after)).toContain('Agent self-close (MCP)');
    expect(slice(idle, after)).toContain('Agent close-idle-peers (MCP)');
    expect(slice(idle, after)).toContain('Stop idle Modern threads');
    expect(slice(after, auto)).toContain('Confirm before quitting with live sessions');
    expect(slice(auto, out.indexOf('settings-anchor-legacy-agent'))).toContain('Agent launch-squad (MCP)');
    expect(slice(auto, out.indexOf('settings-anchor-legacy-agent'))).not.toContain('Agent self-close');
  });

  it('moved rows keep onUpdate keys', () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<AgentsTab config={config} onConfigDraft={vi.fn()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByLabelText('Agent self-close (MCP)'));
    expect(onUpdate).toHaveBeenLastCalledWith({ agentSelfCloseEnabled: true });
    fireEvent.click(screen.getByLabelText('Agent close-idle-peers (MCP)'));
    expect(onUpdate).toHaveBeenLastCalledWith({ closeIdlePeersEnabled: true });
    fireEvent.click(screen.getByLabelText('Confirm before quitting with live sessions'));
    expect(onUpdate).toHaveBeenLastCalledWith({ confirmQuitOnLiveSessions: false });
    fireEvent.click(screen.getByLabelText('Agent launch-squad (MCP)'));
    expect(onUpdate).toHaveBeenLastCalledWith({ teamLaunchEnabled: true });
  });

  it('search entries: new anchors, ids kept, anchors resolve', () => {
    const anchorOf = (id: string) => agentsEntries.find((e) => e.id === id)?.anchor;
    expect(anchorOf('agents.self-close')).toBe('auto-close-idle');
    expect(anchorOf('agents.close-idle-peers')).toBe('auto-close-idle');
    expect(anchorOf('agents.confirm-quit')).toBe('after-agent-finishes');
    expect(anchorOf('agents.launch-squad')).toBe('agent-automation');
    expect(anchorOf('agents.cli-friendly-mode')).toBe('after-agent-finishes');
    const nav = SETTINGS_SUBSECTIONS.agents?.map((x) => x.id) ?? [];
    expect(nav).toContain('auto-close-idle');
    expect(nav).toContain('agent-automation');
    const entry = agentsEntries.find((e) => e.id === 'agents.cli-friendly-mode')!;
    expect(entry.help).toBe(CLI_FRIENDLY_MODE_HELP);
    expect(entry.value?.({ config } as never)).toBe('Off');
    expect(entry.value?.({ config: { ...config, cliFriendlyModeEnabled: true } } as never)).toBe('On');
  });
});
