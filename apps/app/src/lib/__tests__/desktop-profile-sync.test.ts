// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { mergeViewProfilePreferences, type ViewProfilePreferences } from '@zana-ai/zcc-domain';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { desktopProfileHost, syncDesktopProfiles } from '../desktop-profile-sync.js';
import { ENGINEERING, deleteViewProfile, installViewProfile, localProfilePreferences, readDefaultProfile, saveViewProfile } from '../view-profiles.js';

function hostWith(preferences?: ViewProfilePreferences) {
  let state = {viewProfilePreferences:preferences} as AppConfig;
  const host = {
    get:vi.fn(async()=>state),
    set:vi.fn(async(patch:Partial<AppConfig>)=> {
      state={...state,viewProfilePreferences:mergeViewProfilePreferences(state.viewProfilePreferences,patch.viewProfilePreferences!)};
      return state;
    }),
    onChanged:vi.fn((_: (config:AppConfig)=>void)=>()=>{}),
  };
  return host;
}
beforeEach(()=>{localStorage.clear();sessionStorage.clear();});
it('hydrates a different origin and serializes independent creations, changes and deletions through desktop config',async()=>{
  const host=hostWith({entries:{engineering:{...ENGINEERING,name:'Original'}},defaultId:'engineering'});
  const ready=vi.fn(), failed=vi.fn();
  let stop=syncDesktopProfiles(host,ready,failed);
  await vi.waitFor(()=>expect(ready).toHaveBeenCalled());
  expect(localProfilePreferences().entries.engineering?.name).toBe('Original');
  const id=installViewProfile({...ENGINEERING,name:'Team'});
  saveViewProfile({...ENGINEERING,id,name:'Team',connectionId:'local-org'},true);
  await vi.waitFor(()=>expect(host.set).toHaveBeenCalledTimes(2));
  stop();localStorage.clear();sessionStorage.clear();ready.mockClear();
  stop=syncDesktopProfiles(host,ready,failed);
  await vi.waitFor(()=>expect(ready).toHaveBeenCalled());
  expect(readDefaultProfile()).toBe(id);
  expect(localProfilePreferences().entries[id]?.connectionId).toBe('local-org');
  deleteViewProfile(id);
  await vi.waitFor(()=>expect(host.set).toHaveBeenCalledTimes(3));
  expect((await host.get()).viewProfilePreferences?.entries[id]).toBeUndefined();
  expect((await host.get()).viewProfilePreferences?.defaultId).toBe('engineering');
  expect(failed).not.toHaveBeenCalled();
  stop();
});
it('migrates existing renderer layouts once and rolls back a rejected write',async()=>{
  saveViewProfile({...ENGINEERING,name:'Saved locally'});
  const host=hostWith();
  const ready=vi.fn(), failed=vi.fn();
  const stop=syncDesktopProfiles(host,ready,failed);
  await vi.waitFor(()=>expect(ready).toHaveBeenCalled());
  expect(host.set).toHaveBeenCalledTimes(1);
  host.set.mockRejectedValueOnce(new Error('disk full'));
  saveViewProfile({...ENGINEERING,name:'New name'});
  await vi.waitFor(()=>expect(localProfilePreferences().entries.engineering?.name).toBe('Saved locally'));
  expect(failed).toHaveBeenCalled();
  host.onChanged.mock.calls[0]![0]({viewProfilePreferences:{entries:{},defaultId:'engineering'}} as AppConfig);
  expect(localProfilePreferences().entries).toEqual({});
  stop();
});

it('applies a newer config event while initial hydration is pending', async () => {
  const host = hostWith();
  let release!: (value: AppConfig) => void;
  host.get.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const ready = vi.fn();
  const stop = syncDesktopProfiles(host, ready, vi.fn());
  await vi.waitFor(() => expect(host.get).toHaveBeenCalled());
  const listener = host.onChanged.mock.calls[0]![0];
  listener({} as AppConfig);
  listener({ viewProfilePreferences: {
    entries: { engineering: { ...ENGINEERING, name: 'Updated in another window' } },
  } } as AppConfig);
  release({ viewProfilePreferences: { entries: {} } } as AppConfig);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect(localProfilePreferences().entries.engineering?.name).toBe('Updated in another window');
  stop();
});

it('retains the local mirror during an outage and releases the initial read on unmount', async () => {
  const host = hostWith();
  const failed = vi.fn();
  const ready = vi.fn();
  const stop = syncDesktopProfiles(host, ready, failed);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  host.set.mockRejectedValueOnce(new Error('Broker unavailable'));
  host.get.mockRejectedValueOnce(new Error('Broker unavailable'));
  saveViewProfile({ ...ENGINEERING, name: 'Offline layout' });
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
  expect(localProfilePreferences().entries.engineering?.name).toBe('Offline layout');
  stop();
  const readyAfterClose = vi.fn();
  const initialRead = syncDesktopProfiles(host, readyAfterClose, failed);
  initialRead();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(readyAfterClose).not.toHaveBeenCalled();
});

it('uses the desktop configuration bridge only after it exposes a reader', () => {
  const host = hostWith();
  try {
    vi.stubGlobal('cc', {});
    expect(desktopProfileHost()).toBeUndefined();
    vi.stubGlobal('cc', { config: host });
    expect(desktopProfileHost()).toBe(host);
  } finally { vi.unstubAllGlobals(); }
});

it('reports a failed initial desktop read and keeps the local layout available', async () => {
  saveViewProfile({ ...ENGINEERING, name: 'Local engineering' });
  const host = hostWith();
  host.get.mockRejectedValueOnce(new Error('Desktop unavailable'));
  const failed = vi.fn(), ready = vi.fn();
  const stop = syncDesktopProfiles(host, ready, failed);
  try {
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(failed).toHaveBeenCalledOnce();
    expect(localProfilePreferences().entries.engineering?.name).toBe('Local engineering');
    expect(host.set).not.toHaveBeenCalled();
  } finally { stop(); }
});
