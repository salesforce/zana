// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TimelineViewWorkRow } from '@zana-ai/zcc-thread-view';
import { choosePicklistValue } from '../../../../../../scripts/testing/picklist.js';
import { consumePendingOpenFile, resetThreadOpenFileBuffer } from '../secondary-panel/useThreadOpenFileSignal.js';
import { WorkRowBody } from './WorkRowBody.js';

vi.mock('../../../plugins/plugin-slots.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../plugins/plugin-slots.js')>();
  const openers = [{pluginId: 'tools', id: 'notes', title: 'Notes', extensions: ['md']}];
  return {...original, listFileOpeners: () => openers};
});

const row: TimelineViewWorkRow = {
  id: 'edit', threadId: 't1', turnId: 'turn', startedAt: 1, createdAt: 1, completedAt: 2,
  sourceSeqStart: 1, sourceSeqEnd: 2, kind: 'work', workKind: 'file-change', status: 'completed', callId: 'edit',
  change: { path: 'plan.md', kind: 'update', movePath: null, diff: null, diffStats: { added: 1, removed: 1 } },
  stdout: null, stderr: null, approvalStatus: null
};

afterEach(() => { cleanup(); resetThreadOpenFileBuffer(); });

it('opens a matching file in its thread and shows the selected opener', () => {
  const view = render(<WorkRowBody row={row}/>);
  const picker = screen.getByRole('button', {name: 'Open with'});
  choosePicklistValue(picker, 'tools/notes');
  expect(picker.textContent).toBe('Choose…');
  view.rerender(<WorkRowBody row={row} threadId="t1"/>);
  choosePicklistValue(picker, 'tools/notes');
  expect(consumePendingOpenFile('t1')).toEqual({source: 'workspace', path: 'plan.md', lineNumber: null});
  expect(picker.textContent).toBe('Notes');
  view.rerender(<WorkRowBody row={{...row, change: {...row.change, path: 'notes.txt'}}} threadId="t1"/>);
  expect(screen.queryByRole('button', {name: 'Open with'})).toBeNull();
});
