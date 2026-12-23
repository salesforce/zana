// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import { VALID_PROFILES } from '@zana-ai/zcc-domain/launch-provider';
import { definePluginApp, emptyRegistrationSet, type PluginCliAgentTerminalProps } from '@zana-ai/zcc-plugin-sdk';
import { getActiveTerminalId, markActiveTerminal } from '../lib/findRegistry.js';
import { clearPluginSlots, interpretPluginApp, replacePluginSlots } from '../plugins/plugin-slots.js';
import { PersistentTerminal } from './PersistentTerminal.js';

vi.mock('./DeferredTerminalView.js', () => ({
  TerminalView: ({ session }: { session: TerminalSession }) => <div>Host terminal {session.id}</div>
}));

const session: TerminalSession = {
  id: 'one', projectId: 'example', profile: 'pi', status: 'running', createdAt: 1, cwd: '/repo', title: 'Review'
};
const openAttachment = vi.fn<() => Promise<{ id: string }>>();
const closeAttachment = vi.fn<() => Promise<void>>();
function TestSurface(props: PluginCliAgentTerminalProps) {
  return <button onClick={props.onUnavailable} data-testid="surface" data-active={props.active}>
    {props.pluginId} {props.projectId} {props.sessionId} {props.attachmentId} {props.profile} {props.title}
  </button>;
}
function register(component = TestSurface) {
  act(() => { interpretPluginApp('terminal-test', definePluginApp(app => {
    app.slots.experimental_cliAgentTerminal({ id: 'terminal', component });
  })); });
}
beforeEach(() => {
  openAttachment.mockReset().mockResolvedValue({ id: 'lease' });
  closeAttachment.mockReset().mockResolvedValue();
  vi.stubGlobal('cc', { terminals: { openAttachment, closeAttachment } });
});
afterEach(() => {
  cleanup();
  clearPluginSlots('terminal-test');
  vi.unstubAllGlobals();
});

describe('CLI Agent terminal provider', () => {
  it('validates registration ids, components, and duplicate providers', () => {
    const add = (registration: { id: string; component: typeof TestSurface }) =>
      interpretPluginApp('terminal-test', definePluginApp(app => app.slots.experimental_cliAgentTerminal(registration)));
    expect(() => add({ id: '../invalid', component: TestSurface })).toThrow();
    expect(() => add({ id: 'valid', component: null as never })).toThrow();
    expect(() => interpretPluginApp('terminal-test', definePluginApp(app => {
      const provider = { id: 'terminal', component: TestSurface };
      app.slots.experimental_cliAgentTerminal(provider);
      app.slots.experimental_cliAgentTerminal(provider);
    }))).toThrow(/duplicate/i);
  });

  it('returns to the host terminal when a reloaded plugin predates the CLI terminal slot', async () => {
    register();
    render(<PersistentTerminal session={session} target={null} area="a" />);
    await screen.findByTestId('surface');
    const previousFormat = emptyRegistrationSet('terminal-test', 2);
    Reflect.deleteProperty(previousFormat, 'cliAgentTerminals');
    act(() => replacePluginSlots('terminal-test', previousFormat));
    await screen.findByText('Host terminal one');
    expect(closeAttachment).toHaveBeenCalledWith('lease');
  });

  it('acquires a single scoped lease on first visibility and preserves the client across docks', async () => {
    register();
    const view = render(<PersistentTerminal session={session} target={null} area={undefined} />);
    expect(openAttachment).not.toHaveBeenCalled();
    const dock = document.createElement('div');
    document.body.appendChild(dock);
    view.rerender(<PersistentTerminal session={session} target={dock} area={undefined} />);
    const surface = await screen.findByTestId('surface');
    expect(dock.contains(surface)).toBe(true);
    markActiveTerminal('adjacent-shell');
    act(() => surface.focus());
    expect(getActiveTerminalId()).toBe('one');
    expect(surface.textContent).toBe('terminal-test example one lease pi Review');
    expect(openAttachment).toHaveBeenCalledWith('example', 'one');
    expect(screen.queryByText('Host terminal one')).toBeNull();
    view.rerender(<PersistentTerminal session={session} target={null} area={undefined} />);
    expect(surface.dataset.active).toBe('false');
    expect(getActiveTerminalId()).toBeNull();
    view.rerender(<PersistentTerminal session={session} target={null} area="b" />);
    expect(screen.getByTestId('surface')).toBe(surface);
    expect(surface.dataset.active).toBe('true');
    expect(openAttachment).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(closeAttachment).toHaveBeenCalledExactlyOnceWith('lease');
    dock.remove();
  });

  it.each(VALID_PROFILES.filter(p => p !== 'shell'))('accepts the %s CLI launch profile', async profile => {
    register();
    render(<PersistentTerminal session={{ ...session, profile }} target={null} area="a" />);
    expect((await screen.findByTestId('surface')).textContent).toContain(`lease ${profile} Review`);
  });

  it.each([
    { profile: 'shell' }, { status: 'starting' }, { status: 'exited' }, { providerSignIn: { providerId: 'example' } },
    { scheduled: true }, { headless: true }, { remembered: true }, { remotePid: 123 }, { remoteTunnel: { ok: true } },
    { environment: 'runtime-host' }
  ] satisfies Partial<TerminalSession>[])('keeps unsupported sessions in the standard terminal (%j)', patch => {
    register();
    render(<PersistentTerminal session={{ ...session, ...patch }} target={null} area="a" />);
    expect(screen.getByText('Host terminal one')).toBeTruthy();
    expect(openAttachment).not.toHaveBeenCalled();
  });

  it('keeps the standard terminal on hosts without the attachment API or an installed provider', async () => {
    render(<PersistentTerminal session={session} target={null} area="a" />);
    expect(screen.getByText('Host terminal one')).toBeTruthy();
    vi.stubGlobal('cc', { terminals: {} });
    register();
    expect(screen.getByText('Host terminal one')).toBeTruthy();
    expect(openAttachment).not.toHaveBeenCalled();
  });

  it('releases the lease on provider failure and retries only for a new provider generation', async () => {
    register();
    render(<PersistentTerminal session={session} target={null} area="a" />);
    fireEvent.click(await screen.findByTestId('surface'));
    expect(await screen.findByText('Host terminal one')).toBeTruthy();
    expect(closeAttachment).toHaveBeenCalledExactlyOnceWith('lease');
    register();
    expect(await screen.findByTestId('surface')).toBeTruthy();
    act(() => clearPluginSlots('terminal-test'));
    expect(screen.getByText('Host terminal one')).toBeTruthy();
    expect(closeAttachment).toHaveBeenCalledTimes(2);
  });

  it('returns to the standard terminal when the host declines an attachment', async () => {
    openAttachment.mockRejectedValue(new Error('unavailable'));
    register();
    render(<PersistentTerminal session={session} target={null} area="a" />);
    expect(await screen.findByText('Host terminal one')).toBeTruthy();
    expect(closeAttachment).not.toHaveBeenCalled();
  });

  it('releases a lease which arrives after unmount', async () => {
    let finish!: (lease: { id: string }) => void;
    openAttachment.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    register();
    const view = render(<PersistentTerminal session={session} target={null} area="a" />);
    await waitFor(() => expect(openAttachment).toHaveBeenCalledOnce());
    view.unmount();
    finish({ id: 'late' });
    await waitFor(() => expect(closeAttachment).toHaveBeenCalledExactlyOnceWith('late'));
  });

  it('releases the lease and restores the standard terminal if a plugin throws', async () => {
    register(() => { throw new Error('test terminal failed'); });
    render(<PersistentTerminal session={session} target={null} area="a" />, { onCaughtError: () => {} });
    // The boundary can render its fallback before the attachment effect cleans up.
    await waitFor(() => expect(closeAttachment).toHaveBeenCalledExactlyOnceWith('lease'));
    expect(screen.getByText('Host terminal one')).toBeTruthy();
  });
});
