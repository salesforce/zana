// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
afterEach(cleanup);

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
