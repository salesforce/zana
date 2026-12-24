// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { PluginCliAgentAccess } from './PluginCliAgentAccess.js';

const plugin = (cliAgents?: PluginAppEntry['cliAgents']) => ({ id: 'x', cliAgents }) as PluginAppEntry;

describe('PluginCliAgentAccess', () => {
  afterEach(cleanup);

  it('renders nothing when the plugin declares no agent access', () => {
    expect(render(<PluginCliAgentAccess plugin={plugin()} />).container.innerHTML).toBe('');
    expect(render(<PluginCliAgentAccess plugin={plugin([])} />).container.innerHTML).toBe('');
    expect(render(<PluginCliAgentAccess plugin={null} />).container.innerHTML).toBe('');
  });

  it('shows the insert copy', () => {
    render(<PluginCliAgentAccess plugin={plugin(['insert'])} />);
    expect(screen.getByTestId('plugin-cli-agent-access')).toBeTruthy();
    expect(screen.getByText('Add text to the message box of your agent sessions (you press Enter to send)')).toBeTruthy();
    expect(screen.queryByText(/asking you first/)).toBeNull();
  });

  it('shows both rows, and ignores an unknown token', () => {
    render(<PluginCliAgentAccess plugin={plugin(['insert', 'submit', 'other' as never])} />);
    expect(screen.getByText('Send messages to your agent sessions, asking you first each time')).toBeTruthy();
    expect(screen.getAllByRole('term')).toHaveLength(2);
  });
});
