// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowDemo } from './WorkflowDemo';

function example(kind: 'bot' | 'plugin') {
  const html = renderToStaticMarkup(createElement(WorkflowDemo, { kind }));
  return new DOMParser().parseFromString(html, 'text/html').querySelector('figure')!;
}

describe('Why Zana examples', () => {
  it.each(['bot', 'plugin'] as const)('renders the %s story without playback controls or scripts', kind => {
    const figure = example(kind);
    expect(figure.getAttribute('aria-label')).toContain('example');
    expect(figure.querySelector('button, script')).toBeNull();
  });

  it('keeps all messages readable as the bot highlights each source', () => {
    const messages = example('bot').querySelectorAll('li');
    expect(Array.from(messages, item => item.querySelector('b')?.textContent))
      .toEqual(['Gmail', 'Slack', 'Draft reply']);
    expect(messages[2].textContent).toContain('For your review');
    expect(messages[2].textContent).toContain('Would you like an invite?');
  });

  it('shows a custom plugin moving from its author to a teammate', () => {
    const board = example('plugin');
    expect(board.textContent).toContain('Request board');
    expect(Array.from(board.querySelectorAll('span[style]'), el => el.textContent))
      .toEqual(['Build', 'Share', 'Install']);
    expect(Array.from(board.querySelectorAll('p'), item => item.textContent)).toEqual([
      expect.stringContaining('build a plugin'),
      expect.stringContaining('team’s marketplace'),
      expect.stringContaining('Maya installs your plugin')
    ]);
  });
});
