import { describe, expect, it } from 'vitest';
import { cursorModelIdsFromListOutput, cursorModelsFromListOutput } from '../cursor-model-catalog.js';

describe('cursorModelsFromListOutput', () => {
  it('folds effort variants into one family and keeps Grok 4.6 on the live catalog', () => {
    expect(cursorModelsFromListOutput([
      'auto - Auto (default)',
      'cursor-grok-4.5-high - Cursor Grok 4.5',
      'cursor-grok-4.6-low - Cursor Grok 4.6 Low',
      'cursor-grok-4.6-medium - Cursor Grok 4.6 Medium',
      'cursor-grok-4.6-high - Cursor Grok 4.6',
      'cursor-grok-4.5-medium - Cursor Grok 4.5 Medium',
      'gpt-5.6-sol-medium - GPT-5.6 Sol 1M'
    ].join('\n'))).toEqual([
      { id: 'auto', label: 'Auto', scope: ['local'], evidenceVersion: '2026.01.23' },
      { id: 'cursor-grok-4.5-medium', label: 'Cursor Grok 4.5', scope: ['local'], evidenceVersion: '2026.01.23' },
      { id: 'cursor-grok-4.6-medium', label: 'Cursor Grok 4.6', scope: ['local'], evidenceVersion: '2026.01.23' },
      { id: 'gpt-5.6-sol-medium', label: 'GPT-5.6 Sol', scope: ['local'], evidenceVersion: '2026.01.23' }
    ]);
  });

  it('reads the list Grok Build prints behind cursor-agent (observed on grok 2.0.21)', () => {
    const observed = 'You are not authenticated.\n\nDefault model: default\n\nAvailable models:\n  * default (default)\n  ';
    expect(cursorModelsFromListOutput(observed)).toEqual([
      { id: 'default', label: 'default', scope: ['local'], evidenceVersion: '2026.01.23' }
    ]);
    expect(cursorModelsFromListOutput('  - grok-fast (Grok Fast)\n  * grok-big (Grok Big)').map(({ id }) => id)).toEqual(['grok-fast', 'grok-big']);
    expect(cursorModelsFromListOutput('Default model: default\nAvailable models:')).toEqual([]);
    // Prose without a bullet or `*` marker is never an id.
    expect(cursorModelsFromListOutput('Error (not logged in)\nPlease run (grok login)')).toEqual([]);
    expect(cursorModelIdsFromListOutput('Error (not logged in)')).toEqual([]);
  });

  it('reads the bulleted list a logged-in Grok Build prints (observed on grok 2.0.21 after `grok login`)', () => {
    const observed = [
      'You are logged in with cursor.com.', '', 'Default model: grok-4.7', '', 'Available models:',
      '  - default', '  * grok-4.7 (default)', '  - grok-4.6', '  - grok-4.5', ''
    ].join('\n');
    expect(cursorModelIdsFromListOutput(observed)).toEqual(['default', 'grok-4.7', 'grok-4.6', 'grok-4.5']);
    expect(cursorModelsFromListOutput(observed).map(({ id, label }) => [id, label])).toEqual([
      ['default', 'default'], ['grok-4.7', 'grok-4.7'], ['grok-4.6', 'grok-4.6'], ['grok-4.5', 'grok-4.5']
    ]);
  });

  it('never reads a prose line as a model id', () => {
    expect(cursorModelIdsFromListOutput('Loading\nAvailable models:\nYou are logged in with cursor.com.\n- ')).toEqual([]);
  });
});
