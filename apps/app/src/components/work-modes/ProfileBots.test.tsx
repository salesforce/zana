// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { ProfileBotPicker, ProfileBotsSection } from './ProfileBots.js';
import { botRef, type ProfileBot, type ProfileBotDirectory } from '../../lib/profile-bots.js';
import { DEFAULT_VIEW } from '../../lib/view-profiles.js';
import { useUi } from '../../store.js';

const bot = (id: string):ProfileBot => ({id,name:'Agent '+id,contributorId:'crew',projectId:'project',color:'#4177bb'});
const source = (id:string, open:()=>Promise<string>):PluginNavPanelRegistration => ({
  id:'directory',pluginId:id,title:id,generation:1,component:()=>null,icon:'Bot',experimental_profileBots:{list:async()=>[],open}
});
const directory = (override:Partial<ProfileBotDirectory>={}):ProfileBotDirectory => ({
  bots:[bot('one')],providers:[source('crew',async()=>'main')],errors:[],loading:false,refresh:vi.fn(),...override
});
afterEach(() => { cleanup(); useUi.setState({ collapsedSections: {}, pinnedOnlySections: {} }); });

it('keeps selected bots visible during search and announces pin changes', async () => {
  const first = bot('one'), second = bot('two');
  const dir = directory({ bots: [first, second, bot('three')] });
  const change = vi.fn();
  const picker = (pins: ReturnType<typeof botRef>[]) =>
    <ProfileBotPicker profile={DEFAULT_VIEW} directory={dir} pins={pins} onChange={change} focus />;
  const { rerender } = render(picker([botRef(first)]));
  const card = within(screen.getByRole('region', { name: 'Pinned bots' }));
  const input = card.getByRole('searchbox', { name: 'Find bots to pin' });
  expect(card.getByRole<HTMLButtonElement>('button', { name: 'Reorder Agent one' }).disabled).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: 'TWO' } });
  expect(card.queryByRole('button', { name: 'Pin Agent three' })).toBeNull();
  expect(card.getByRole('button', { name: 'Unpin Agent one' })).toBeTruthy();

  fireEvent.click(card.getByRole('button', { name: 'Pin Agent two' }));
  const pinned = [botRef(first), botRef(second)];
  expect(change).toHaveBeenLastCalledWith(pinned);
  rerender(picker(pinned));
  expect(card.getByRole<HTMLButtonElement>('button', { name: 'Reorder Agent two' }).disabled).toBe(false);
  expect(card.getByText('Agent two pinned.')).toBeTruthy();
  expect(card.getByText('No matching bots to add.')).toBeTruthy();
  fireEvent.click(card.getByRole('button', { name: 'Unpin Agent two' }));
  expect(change).toHaveBeenLastCalledWith([botRef(first)]);
  expect(card.getByText('Agent two unpinned.')).toBeTruthy();
});

function measuredGrips() {
  const grips = screen.getAllByRole('button', { name: /^Reorder / });
  grips.forEach((grip, index) => {
    vi.spyOn(grip.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40 + index * 48, 400, 48));
  });
  return grips;
}

it('drags between bots with the same ID from different providers and ignores a drop on the original row', () => {
  const first = bot('one'), second = { ...first, name: 'Partner bot', contributorId: 'partner' };
  const pins = [botRef(first), botRef(second)];
  const change = vi.fn();
  render(<ProfileBotPicker profile={DEFAULT_VIEW} directory={directory({ bots: [first, second] })} pins={pins} onChange={change} focus={false} />);
  const handle = measuredGrips()[1]!;
  const point = (clientY: number) => ({ clientY, clientX: 24, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 });
  function drag(y: number) {
    fireEvent.pointerDown(handle, point(112));
    fireEvent.pointerMove(document, point(104));
    fireEvent.pointerMove(document, point(y));
    fireEvent.pointerUp(document, point(y));
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    drag(108);
    expect(change).not.toHaveBeenCalled();
    drag(64);
    expect(change).toHaveBeenCalledExactlyOnceWith([pins[1], pins[0]]);
    expect(screen.getByText('Partner bot moved to position 1 of 2.')).toBeTruthy();
  } finally {
    // Let dnd-kit release the document click guard it keeps briefly after pointerup.
    act(() => { vi.runOnlyPendingTimers(); });
    vi.useRealTimers();
  }
});

it('reorders pins with the keyboard and lets Escape cancel a drag before closing the editor', async () => {
  const first = bot('one'), second = bot('two');
  const pins = [botRef(first), botRef(second)];
  const change = vi.fn(), close = vi.fn();
  render(<div onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) close(); }}>
    <ProfileBotPicker profile={DEFAULT_VIEW} directory={directory({ bots: [first, second] })} pins={pins} onChange={change} focus={false} />
  </div>);
  const handle = measuredGrips()[0]!;
  handle.focus();
  const press = (code: string) => fireEvent.keyDown(handle, { code, key: code === 'Space' ? ' ' : code });
  async function lift() {
    press('Space');
    // The keyboard sensor registers its document listener on the next task.
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    expect(handle.parentElement!.classList.contains('is-dragging')).toBe(true);
  }
  await lift();
  press('ArrowDown');
  press('Escape');
  expect(close).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
  expect(screen.getByText('Reordering canceled. Pin order unchanged.')).toBeTruthy();
  await lift();
  press('ArrowDown');
  press('Space');
  expect(change).toHaveBeenCalledExactlyOnceWith([pins[1], pins[0]]);
  expect(screen.getByText('Agent one moved to position 2 of 2.')).toBeTruthy();
  press('Escape');
  expect(close).toHaveBeenCalledOnce();
});

it('keeps unavailable pins editable, caps new pins and provides directory recovery',()=>{
  const bots=Array.from({length:13},(_,i)=>bot(String(i)));
  const pins=[...bots.slice(0,11).map(botRef),{contributorId:'lost',botId:'old-bot'}];
  const dir=directory({bots:[...bots,{...bot('0'),contributorId:'other'}],errors:['crew']});
  const change=vi.fn();
  const {rerender}=render(<ProfileBotPicker profile={DEFAULT_VIEW} directory={dir} pins={pins} onChange={change} focus={false}/>);
  expect(screen.getByText(/Unavailable/)).toBeTruthy();
  expect(screen.getByRole('button',{name:'Pin Agent 12'}).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Move old-bot up'}));
  expect(change.mock.lastCall?.[0]?.[10]).toEqual(pins[11]);
  fireEvent.click(screen.getByRole('button',{name:'Unpin old-bot'}));
  expect(change.mock.lastCall?.[0]).toEqual(pins.slice(0,-1));
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));expect(dir.refresh).toHaveBeenCalledOnce();
  rerender(<ProfileBotPicker profile={DEFAULT_VIEW} directory={directory({loading:true,bots:[]})} pins={pins} onChange={change} focus={false}/>);
  expect(screen.getByText('Loading bots…')).toBeTruthy();
  rerender(<ProfileBotPicker profile={DEFAULT_VIEW} directory={directory({providers:[],bots:[]})} pins={pins} onChange={change} focus={false}/>);
  expect(screen.queryByLabelText('Find bots to pin')).toBeNull();
});

it('reports open errors, links multiple directories and discards completion after unmount',async()=>{
  let finish!:(id:string)=>void;
  const open=vi.fn().mockRejectedValueOnce(new Error('Host unavailable')).mockRejectedValueOnce(null)
    .mockImplementation(()=>new Promise<string>(resolve=>{finish=resolve;}));
  const dir=directory({providers:[source('crew',open),source('aux',open)]});
  const profile={...DEFAULT_VIEW,pinnedBots:[botRef(bot('one')),{contributorId:'lost',botId:'gone'}]};
  const view=render(<MemoryRouter><ProfileBotsSection profile={profile} directory={dir} edit={vi.fn()}/></MemoryRouter>);
  const button=screen.getByRole('button',{name:'Agent one'});
  fireEvent.click(button);expect((await screen.findByRole('alert')).textContent).toBe('Host unavailable');
  expect(screen.getByRole('link',{name:'crew'})).toBeTruthy();expect(screen.getByRole('link',{name:'aux'})).toBeTruthy();
  fireEvent.click(button);await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Could not open this bot.'));
  fireEvent.click(button);await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(true));
  view.unmount();await act(async()=>finish('main'));
});

it('keeps unpinned bots discoverable and distinguishes loading, empty and filtered directories', () => {
  const profile = {...DEFAULT_VIEW, pinnedBots: []};
  const section = (dir: ProfileBotDirectory) => <MemoryRouter><ProfileBotsSection profile={profile} directory={dir} edit={vi.fn()}/></MemoryRouter>;
  const mounted = render(section(directory({bots: [], loading: true})));
  expect(screen.getByText('Loading bots…')).toBeTruthy();
  mounted.rerender(section(directory({bots: []})));
  expect(screen.getByText('No bots yet.')).toBeTruthy();
  mounted.rerender(section(directory()));
  expect(screen.getByRole('button', {name: 'Agent one'})).toBeTruthy();
  const filter = screen.getByRole('button', {name: 'Pinned only'});
  fireEvent.click(filter);
  expect(filter.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('No pinned bots.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Bots'}));
  expect(screen.queryByRole('link', {name: 'All bots'})).toBeNull();
});

it('keeps the Bots section collapsed across a remount (e.g. navigating away and back)', () => {
  const profile = {...DEFAULT_VIEW, id: 'remount-profile', pinnedBots: []};
  const section = () => <MemoryRouter><ProfileBotsSection profile={profile} directory={directory()} edit={vi.fn()}/></MemoryRouter>;
  const sectionKey = `profile-bots:${profile.id}`;
  try {
    const mounted = render(section());
    fireEvent.click(screen.getByRole('button', {name: 'Bots'}));
    expect(screen.getByRole('button', {name: 'Bots'}).getAttribute('aria-expanded')).toBe('false');
    mounted.unmount();
    render(section());
    expect(screen.getByRole('button', {name: 'Bots'}).getAttribute('aria-expanded')).toBe('false');
  } finally {
    useUi.setState((s) => {
      const next = {...s.collapsedSections};
      delete next[sectionKey];
      return {collapsedSections: next};
    });
  }
});

it('keeps the Pinned only filter for its View across a remount', () => {
  const section = (id: string) => <MemoryRouter><ProfileBotsSection profile={{...DEFAULT_VIEW, id, pinnedBots: []}} directory={directory()} edit={vi.fn()}/></MemoryRouter>;
  const filter = () => screen.getByRole('button', {name: 'Pinned only'});
  const mounted = render(section('view-a'));
  fireEvent.click(filter());
  expect(filter().getAttribute('aria-pressed')).toBe('true');
  mounted.unmount();
  const returned = render(section('view-a'));
  expect(filter().getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('No pinned bots.')).toBeTruthy();
  returned.unmount();
  const other = render(section('view-b'));
  expect(filter().getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', {name: 'Agent one'})).toBeTruthy();
  other.unmount();
  render(section('view-a'));
  fireEvent.click(filter());
  expect(useUi.getState().pinnedOnlySections).toEqual({});
});
