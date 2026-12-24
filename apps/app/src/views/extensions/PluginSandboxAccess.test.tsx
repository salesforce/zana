/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { PluginSandboxAccess } from './PluginSandboxAccess.js';

afterEach(cleanup);
const plugin = (sandboxAccess?: PluginAppEntry['sandboxAccess'], sandbox?: PluginAppEntry['sandbox']): PluginAppEntry => ({
  id: 'hello', name: 'Hello', icon: 'Puzzle', description: '', enabled: true, provenance: 'direct', status: 'running', sourceKind: 'builtin', projectTab: undefined, appUrl: null, skillNames: [], mcpServers: [], cliNames: [],
  ...(sandboxAccess ? { sandboxAccess } : {}), ...(sandbox ? { sandbox } : {})
} as unknown as PluginAppEntry);
const base = { declaresGrants: true, fsRead: [], fsWrite: [], net: false, netHosts: [], exec: [], env: [], dropped: [] };

describe('PluginSandboxAccess', () => {
  it('renders nothing for a plugin that declares no grants', () => {
    const { container } = render(<PluginSandboxAccess plugin={plugin()} />);
    expect(container.innerHTML).toBe('');
  });
  it('renders nothing when there is no installed plugin row', () => {
    const { container } = render(<PluginSandboxAccess plugin={undefined} />);
    expect(container.innerHTML).toBe('');
  });
  it('lists each declared grant and states network is blocked by default', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, fsRead: ['~/.config/gh'], fsWrite: ['~/.codex'], exec: ['gh'], env: ['GH_HOST'], envFrom: ['GH_TOKEN <- gh auth token'] })} />);
    expect(screen.getByRole('heading', { name: 'Sandbox access' })).toBeTruthy();
    expect(screen.getByText('~/.config/gh')).toBeTruthy();
    expect(screen.getByText('~/.codex')).toBeTruthy();
    expect(screen.getByText('gh')).toBeTruthy();
    expect(screen.getByText('GH_HOST')).toBeTruthy();
    expect(screen.getByText('GH_TOKEN <- gh auth token')).toBeTruthy();
    expect(screen.getByText('Blocked when the sandbox is on')).toBeTruthy();
    expect(screen.getByText('Off (turned off by ZCC_PLUGIN_SANDBOX or the pluginSandbox config): the access above is declared, not enforced')).toBeTruthy();
    expect(screen.queryByTestId('plugin-sandbox-dropped')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
  it('lists the files Zana reads for the plugin', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, net: true, hostFiles: ['bridge <- b.json (port, token)'] })} />);
    expect(screen.getByText('Read for it by Zana')).toBeTruthy();
    expect(screen.getByText('bridge <- b.json (port, token)')).toBeTruthy();
  });
  it('lists the service calls Zana makes for the plugin, by service and action name only', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, hostServices: ['calendar: events, status'] })} />);
    expect(screen.getByText('Calls Zana makes for it')).toBeTruthy();
    expect(screen.getByText('calendar: events, status')).toBeTruthy();
  });
  it('says Blocked only when the sandbox is enforced, and explains an unavailable backend', () => {
    const { unmount } = render(<PluginSandboxAccess plugin={plugin(base, { mode: 'enforced' })} />);
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(screen.getByText('On: the access above is enforced')).toBeTruthy();
    unmount();
    render(<PluginSandboxAccess plugin={plugin(base, { mode: 'unavailable', reason: 'bubblewrap cannot create a sandbox here' })} />);
    expect(screen.getByText('Blocked when the sandbox is on')).toBeTruthy();
    expect(screen.getByText(/Unavailable on this machine \(bubblewrap cannot create a sandbox here\): the access above is declared, not enforced/u)).toBeTruthy();
  });
  it('says declared hosts are not enforced when network is allowed', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, net: true, netHosts: ['api.github.com'] })} />);
    expect(screen.getByText('Allowed; says it talks to api.github.com (not enforced)')).toBeTruthy();
  });
  it('shows plain Allowed with no hosts', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, net: true })} />);
    expect(screen.getByText('Allowed')).toBeTruthy();
  });
  it('shows only the reason, with no network claim, for an exception-only block', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, declaresGrants: false, exception: 'Runs agent CLIs' })} />);
    expect(screen.getByRole('note').textContent).toContain('Not sandboxed: runs programs you choose.');
    expect(screen.getByRole('note').textContent).toContain('Runs agent CLIs');
    expect(screen.getByTestId('plugin-not-sandboxed')).toBeTruthy();
    expect(screen.queryByText(/^Blocked/u)).toBeNull();
    expect(screen.queryByText('Network')).toBeNull();
  });
  it('shows the exception reason and every refused entry', () => {
    render(<PluginSandboxAccess plugin={plugin({ ...base, exception: 'Downloads and runs a binary', dropped: ['/: too broad (HOME or a parent of it)', '~/.zcc/x: overlaps a protected root'] })} />);
    expect(screen.getByRole('note').textContent).toContain('Downloads and runs a binary');
    expect(screen.getByTestId('plugin-sandbox-dropped').querySelectorAll('li')).toHaveLength(2);
  });
});
