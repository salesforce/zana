// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "handleDisabledFileLoadingAsSuccess": true } }
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AGENT, createHarness } from './test-harness.js';
import { UI_USER } from '../server/rpc.js';
import { ProjectTab } from './slots.js';
import { CommentsTool, HistoryTool } from './ReviewTools.js';
import { CommentMarkers } from './CommentMarkers.js';
import { PassageActions } from './PassageActions.js';
import { DraftCache } from './drafts.js';
import { markerPositions } from './highlight.js';
import { parseFromPage } from '../shared/frame-protocol.js';

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const file = (name: string) => {
  fireEvent.click(screen.getByTitle('Files in this doc'));
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Files' })).getByRole('button', { name: new RegExp('^' + name) }));
};
const docRow = (name: string) => screen.getByText(name, { selector: '.dd-doc-row-title' });

function setup() {
  const h = createHarness({ panelTools: true, panelAgent: true, contextReferences: true });
  const a = h.store.create({ title: 'Draft A', projectId: 'p1', files: [
    { path: 'README.md', content: 'First paragraph' }, { path: 'b.md', content: 'Other passage' }
  ] }, UI_USER);
  const b = h.store.create({ title: 'Draft B', projectId: 'p1', template: 'blank' }, UI_USER);
  localStorage.setItem('zcc.design-docs.project-location:p1', JSON.stringify(a.id));
  const app = (tool: string) => <div className="plugin-panel-host-layout">
    <ProjectTab projectId="p1" pluginId="design-docs" />
    <CommentsTool pluginId="design-docs" threadId="" params={null} active={tool === 'comments'} />
    <HistoryTool pluginId="design-docs" threadId="" params={null} active={tool === 'history'} />
  </div>;
  const view = h.render(app(''));
  return { ...h, a, b, open: (tool: string) => view.rerender(app(tool)) };
}

describe('workbench review workflow', () => {
  it('keeps unsaved edits during navigation, detects a later edit and lets the user cancel or discard', async () => {
    const h = setup();
    await screen.findByText('First paragraph');
    click('Edit');
    type(await screen.findByLabelText('Edit README.md'), 'Keep this');
    fireEvent.click(docRow('Draft B'));
    click('Cancel');
    expect((screen.getByLabelText('Edit README.md') as HTMLTextAreaElement).value).toBe('Keep this');
    fireEvent.click(docRow('Draft B')); click('Keep draft');
    await waitFor(() => expect(screen.getByTitle('Edit title').textContent).toBe('Draft B'));
    h.store.writeFile(h.a.id, { path: 'README.md', content: 'Changed remotely' }, AGENT);
    fireEvent.click(docRow('Draft A'));
    await screen.findByRole('alert');
    expect((screen.getByLabelText('Edit README.md') as HTMLTextAreaElement).value).toBe('Keep this');
    fireEvent.click(docRow('Draft B')); click('Discard');
    await waitFor(() => expect(screen.getByTitle('Edit title').textContent).toBe('Draft B'));
    fireEvent.click(docRow('Draft A'));
    await waitFor(() => expect((screen.getByLabelText('Edit README.md') as HTMLTextAreaElement).value).toBe('Changed remotely'));
  });

  it('restores a filtered library and scroll position', async () => {
    setup();
    await screen.findByText('First paragraph');
    const search = () => screen.getByLabelText('Search design docs') as HTMLInputElement;
    type(search(), 'Draft A');
    await waitFor(() => expect(document.querySelectorAll('.dd-doc-row')).toHaveLength(1));
    const scroll = document.querySelector<HTMLElement>('.dd-list-scroll')!;
    scroll.scrollTop = 19; fireEvent.scroll(scroll);
    click('Hide doc list'); click('Show doc list');
    expect(search().value).toBe('Draft A');
    await waitFor(() => expect(document.querySelector('.dd-list-scroll')?.scrollTop).toBe(19));
    click('Clear search'); click('Hide doc list'); click('Show doc list');
    expect(search().value).toBe('');
  });

  it('uses the native review tabs and keeps comment and reply drafts bound to the correct file', async () => {
    const h = setup();
    await screen.findByText('First paragraph');
    click('Comments (0 open)');
    expect(h.navigateCalls).toContainEqual({ method:'openPanelTool', options:{ actionId:'doc-comments' } });
    h.open('comments');
    expect(document.querySelector('.dd-rail')).toBeNull();
    const composer = () => screen.getByPlaceholderText(/^Comment on/) as HTMLTextAreaElement;
    type(composer(), 'For README');
    file('b.md');
    await screen.findByText('Other passage');
    expect(composer().value).toBe('');
    type(composer(), 'For B'); click('Comment');
    await screen.findByText('For B', { selector: '.dd-comment-body p' });
    expect(h.store.get(h.a.id).comments[0].path).toBe('b.md');
    file('README.md'); await screen.findByText('First paragraph');
    expect(composer().value).toBe('For README');
    click('Comment');
    await screen.findByText('For README', { selector: '.dd-comment-body p' });
    const first = screen.getByText('For B', { selector: '.dd-comment-body p' }).closest('article')!;
    fireEvent.click(within(first).getByRole('button',{name:'Reply'}));
    type(screen.getByLabelText('Reply', { selector:'textarea' }), 'Remember this');
    click('Version history'); h.open('history');
    expect(h.navigateCalls).toContainEqual({ method:'openPanelTool',options:{ actionId:'doc-history' } });
    expect(document.querySelector('.dd-history')).toBeTruthy();
    h.open('comments');
    expect((screen.getByLabelText('Reply',{selector:'textarea'}) as HTMLTextAreaElement).value).toBe('Remember this');
    await screen.findByText('2 open');
    click('Next unresolved comment');
    expect(screen.getByText('1 of 2')).toBeTruthy();
    click('Previous unresolved comment');
    expect(screen.getByText('2 of 2')).toBeTruthy();
    click('Cancel');
    h.open('history'); h.open('comments');
    expect(screen.queryByLabelText('Reply',{selector:'textarea'})).toBeNull();
  });

  it('reviews a suggestion, captures a checkpoint, then restores saved content', async () => {
    const h = setup();
    await screen.findByText('First paragraph');
    h.open('history');
    fireEvent.click(document.querySelector('.dd-checkpoints summary')!);
    type(screen.getByLabelText('Checkpoint name'), 'First milestone');
    click('Save checkpoint');
    await screen.findByText('First milestone');
    await h.asAgent(store => store.addComment(h.a.id, { path:'README.md', quote:'First paragraph', body:'```suggestion\nProposed text\n```' }, AGENT));
    h.open('comments');
    fireEvent.click(await screen.findByRole('button',{name:'Accept edit'}));
    click('Apply edit');
    await waitFor(() => expect(h.store.readFile(h.a.id,'README.md').content).toBe('Proposed text'));
    expect(h.store.get(h.a.id).openComments).toBe(0);
    await screen.findByText('Proposed text');
    h.open('history');
    fireEvent.click(document.querySelector('.dd-checkpoints summary')!);
    fireEvent.click(await screen.findByText('First milestone'));
    click('Restore files');
    await waitFor(() => expect(h.store.readFile(h.a.id,'README.md').content).toBe('First paragraph'));
  });

  it('groups writes by turn, opens individual changes and offers atomic undo', async () => {
    const h = setup();
    await screen.findByText('First paragraph');
    await h.asAgent(store => store.withTurn('A', () => {
      store.writeFile(h.a.id,{path:'README.md',content:'Updated'},AGENT);
      store.writeFile(h.a.id,{path:'b.md',content:'Second file'},AGENT);
    }));
    await screen.findByText('Updated');
    click('Review changes');
    fireEvent.click(await screen.findByText(/Architect · 2 files/));
    fireEvent.click(screen.getByText('README.md · rev 2'));
    await screen.findByRole('table',{name:'Changes in revision 2'});
    click('Close revision');
    click('Review changes');
    fireEvent.click(await screen.findByText(/Architect · 2 files/));
    click('Undo turn');
    fireEvent.click(within(screen.getByRole('dialog',{name:'Undo all file changes from this turn?'})).getByRole('button',{name:'Undo turn'}));
    await screen.findByText('First paragraph');
    expect(h.store.readFile(h.a.id,'b.md').content).toBe('Other passage');
  });

  it('keeps named drafts bounded, validates untrusted markers, and opens the selected passage', () => {
    const cache = new DraftCache<string>(1);
    cache.set('x','one'); cache.set('y','two');
    expect(cache.get('x')).toBeUndefined();
    const ranges = new Map([['hello', {getBoundingClientRect:()=>({top:21,height:16})} as Range]]);
    const positions = markerPositions(['hello','absent'],ranges,4,200);
    expect(parseFromPage({type:'markers',positions})).toEqual({type:'markers',positions:[{index:0,top:25}]});
    for (const bad of [[...positions,...positions],[{index:0,top:-1}],[{index:500,top:1}],null]) {
      expect(parseFromPage({type:'markers',positions:bad})).toBeNull();
    }
    const h = createHarness(), onOpen = vi.fn(), ask = vi.fn();
    h.render(<><CommentMarkers markers={positions} quotes={['hello']} onOpen={onOpen} />
      <PassageActions docId="a" path="a.md" apply={handler=>handler('hello')} ask={ask} /></>);
    click('Open comment on hello');
    expect(onOpen).toHaveBeenCalledWith('hello');
    click('Passage actions'); click('Rewrite'); click('Challenge this assumption');
    expect(ask).toHaveBeenCalledWith('hello',expect.stringContaining('rewrite'));
    expect(ask).toHaveBeenCalledWith('hello',expect.stringContaining('Challenge'));
  });
});

it('distinguishes a previously approved version from subsequent edits and allows explicit reapproval', async () => {
  const h = setup();
  await screen.findByText('First paragraph');
  fireEvent.click(screen.getByTitle('Change status'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Approved' }));
  await screen.findByText(/Approved at revision 1/);
  await h.asAgent(store => store.writeFile(h.a.id, { path: 'README.md', content: 'Changed after approval' }, AGENT));
  await screen.findByText('Changed after approval');
  fireEvent.click(await screen.findByRole('button', { name: /^Approve revision/ }));
  await waitFor(() => expect(h.store.reviewInfo(h.a.id).approval?.current).toBe(true));
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Approve revision/ })).toBeNull());
  click('More actions');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Publish' }));
  expect(await screen.findByRole('dialog', { name: 'Publish site' })).toBeTruthy();
});

it('rejects a suggestion without modifying source and reports a plain-text fallback', async () => {
  const h = setup();
  await screen.findByText('First paragraph');
  await h.asAgent(store => store.addComment(h.a.id, { path:'README.md', quote:'First paragraph', body:'```suggestion\nReplacement\n```' }, AGENT));
  h.open('comments');
  fireEvent.click(await screen.findByRole('button',{name:'Reject edit'}));
  click('Reject');
  await waitFor(() => expect(h.store.get(h.a.id).openComments).toBe(0));
  expect(h.store.readFile(h.a.id,'README.md').content).toBe('First paragraph');
  const copy = vi.fn().mockResolvedValue(undefined);
  const saved = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  try {
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:copy}});
    h.render(<PassageActions docId={h.a.id} path="README.md" apply={fn=>fn('First paragraph')} />);
    click('Passage actions');
    click('Copy reference');
    await waitFor(() => expect(h.toasts.at(-1)?.message).toContain('plain text'));
    expect(copy).toHaveBeenCalledWith('First paragraph');
  } finally {
    if (saved) Object.defineProperty(navigator,'clipboard',saved);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});
