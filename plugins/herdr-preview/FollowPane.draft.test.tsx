// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Follower } from './FollowPane';

const panes = [
  { id: 'w1:p1', label: 'SF Pi', terminalId: 'term_pi' },
  { id: 'w1:p2', label: 'Shell', terminalId: 'term_shell' },
];
const props = { pluginId: 'herdr-preview', projectId: 'project', initial: panes[0].id };
const nav = { supportsContextReferences: true, addThreadContext: vi.fn(), openPanelTool: vi.fn(), openPanelAgent: vi.fn(), toCompose: vi.fn() };
const rpc = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockImplementation((_plugin: string, method: string, params: { id: string }) => Promise.resolve(
    method === 'overview' ? { terminalProjectId: props.projectId, panes } : { text: 'Output for ' + params.id },
  ));
  vi.stubGlobal('cc', { config: { get: async () => ({}), onChanged: () => () => {} } });
  vi.stubGlobal('__ZCC_PLUGIN_HOST__', { callRpc: rpc });
  vi.stubGlobal('__ZCC_PLUGIN_RUNTIME__', {
    useZccNavigate: () => nav,
    useZccDeepLinks: () => ({ base: () => null }),
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['change pane', 'unmount', 'deactivate'] as const)('discards a pending recent-output draft after %s', async action => {
  const view = render(<Follower {...props}/>);
  await screen.findByText('Output for w1:p1');
  let resolve!: (reply: { text: string }) => void;
  rpc.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  fireEvent.click(screen.getByRole('button', { name: 'Use in chat' }));
  expect(rpc).toHaveBeenLastCalledWith(props.pluginId, 'pane', { projectId: props.projectId, id: 'w1:p1', terminalId: 'term_pi' });

  if (action === 'change pane') {
    fireEvent.click(screen.getByRole('button', { name: 'Choose pane to follow' }));
    fireEvent.click(screen.getByRole('option', { name: 'Shell' }));
    await screen.findByText('Output for w1:p2');
  } else if (action === 'unmount') view.unmount();
  else view.rerender(<Follower {...props} active={false} />);
  await act(async () => { resolve({ text: 'Output from the previous pane' }); });

  for (const navigate of [nav.addThreadContext, nav.openPanelTool, nav.openPanelAgent, nav.toCompose]) {
    expect(navigate).not.toHaveBeenCalled();
  }
});
