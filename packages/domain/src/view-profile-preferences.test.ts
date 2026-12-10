import { expect,it } from 'vitest';
import {DEFAULT_VIEW_ID,mergeViewProfilePreferences,parseViewProfilePreferences,startupViewId} from './view-profile-preferences.js';
const entry={name:'Records',provider:'sample/records',home:'today',destinations:[{id:'today',visible:true}],showContext:true};
it('starts upgrades in Default, retains saved layouts and honors a new startup choice', () => {
  const legacy = { entries: { 'sample/records': entry }, defaultId: 'sample/records' };
  expect(startupViewId(legacy)).toBe(DEFAULT_VIEW_ID);
  expect(mergeViewProfilePreferences(legacy, { entries: {} })).toEqual({
    version: 2, entries: legacy.entries, defaultId: DEFAULT_VIEW_ID
  });
  const chosen = mergeViewProfilePreferences(legacy, { entries: {}, defaultId: 'sample/records', version: 2 });
  expect(startupViewId(parseViewProfilePreferences(chosen))).toBe('sample/records');
});
it('round-trips Basic selections, including an explicit unchecked page and older entries', () => {
  for (const basic of [true, false, undefined]) {
    const value = { ...entry, destinations: [{ ...entry.destinations[0], ...(basic === undefined ? {} : { basic }) }] };
    expect(parseViewProfilePreferences({ entries: { sample: value } })?.entries.sample).toEqual(value);
  }
  const invalid = { ...entry, destinations: [{ ...entry.destinations[0], basic: 'yes' }] };
  expect(parseViewProfilePreferences({ entries: { sample: invalid } })).toBeUndefined();
});
it('validates and restores bounded local connection and context preferences per provider', () => {
  const providerSettings = { 'sample/Desk': {connectionId:'org one',showContext:false}, 'alt/two': {showContext:true} };
  const parse = (settings:unknown) => parseViewProfilePreferences({entries:{mine:{...entry,providerSettings:settings}}})?.entries.mine;
  expect(parse(providerSettings)).toMatchObject({providerSettings});
  for (const invalid of [{bad:{}},{'../escape':{}},{'sample/a':{password:'extra'}},{'sample/a':{showContext:'no'}},
    {'sample/a':{connectionId:' '}},Object.fromEntries(Array.from({length:129},(_,i)=>['sample/'+i,{}]))]) {
    expect(parse(invalid)).toBeUndefined();
  }
  expect(parseViewProfilePreferences({entries:{mine:{...entry,home:'section:sample/Desk',
    destinations:[{id:'section:sample/Desk',visible:true}]}}})).toBeUndefined();
});
it('preserves absent, explicitly empty and ordered pins and rejects invalid local references', () => {
  const pin = {contributorId:'directory', botId:'my_bot'};
  for (const pins of [undefined, [], [pin, {contributorId:'other',botId:'my_bot'}]]) {
    const value = { ...entry, ...(pins === undefined ? {} : {pinnedBots:pins}) };
    expect(parseViewProfilePreferences({entries:{sales:value}})?.entries.sales).toEqual(value);
  }
  for (const pins of ['not an array',[pin,pin],[{...pin, botId:'bad id'}],[{...pin, credential:'extra'}],Array(13).fill(pin)]) {
    expect(parseViewProfilePreferences({entries:{sales:{...entry,pinnedBots:pins}}})).toBeUndefined();
  }
});
it('normalizes local settings, drops unknown fields and rejects unbounded or malformed patches',()=>{
  expect(parseViewProfilePreferences({entries:{one:{...entry,token:'omit'},two:null},defaultId:'one'}))
    .toEqual({entries:{one:entry,two:null},defaultId:'one'});
  for(const invalid of [null,[],{entries:null},{entries:[]},{entries:{},defaultId:[]},{entries:{'bad id':entry}},
    {entries:{one:{...entry,destinations:[...entry.destinations,{id:'__proto__',visible:true}]}}},
    {entries:{one:{...entry,destinations:'bad'}}},{entries:{one:{...entry,home:'unknown'}}},
    {entries:{one:{...entry,destinations:Array(129).fill(entry.destinations[0])}}},
    {entries:Object.fromEntries(Array.from({length:65},(_,i)=>[String(i),entry]))}])
    expect(parseViewProfilePreferences(invalid)).toBeUndefined();
  const full={entries:Object.fromEntries(Array.from({length:64},(_,i)=>[String(i),entry]))};
  expect(()=>mergeViewProfilePreferences(full,{entries:{another:entry}})).toThrow(/64/);
  expect(mergeViewProfilePreferences(full,{entries:{'0':null,another:entry}}).entries.another).toEqual(entry);
});

it('keeps the independent Basic home only when it is a visible Basic page', () => {
  const saved = {...entry, basicHome:'panel:renewals/main', destinations:[...entry.destinations,{id:'panel:renewals/main',visible:true,basic:true}]};
  expect(parseViewProfilePreferences({entries:{one:saved}})?.entries.one?.basicHome).toBe(saved.basicHome);
  expect(parseViewProfilePreferences({entries:{one:{...saved,basicHome:'unknown'}}})).toBeUndefined();
});

it('round-trips the Basic sidebar order and rejects malformed, duplicate or oversized lists', () => {
  const order = ['basic-section:conversations', 'today', 'basic-section:example/bots'];
  const parse = (basicSidebarOrder: unknown) => parseViewProfilePreferences({ entries: { one: { ...entry, basicSidebarOrder } } });
  expect(parse(order)?.entries.one?.basicSidebarOrder).toEqual(order);
  for (const invalid of [null, 'today', ['today', 'today'], ['bad id'], Array.from({ length: 257 }, (_, index) => String(index))]) {
    expect(parse(invalid)).toBeUndefined();
  }
});

it('merges switcher visibility per View and clears it when a personal View is deleted', () => {
  const hidden = mergeViewProfilePreferences(undefined, {
    entries: { 'local-copy': entry },
    hidden: { sales: true, 'local-copy': true, 'local-missing': true, 'local-plugin/view': true },
  });
  expect(hidden.hidden).toEqual({ sales: true, 'local-copy': true, 'local-plugin/view': true });
  expect(parseViewProfilePreferences(hidden)).toEqual(hidden);
  const updated = mergeViewProfilePreferences(hidden, { entries: {}, hidden: { engineering: true } });
  expect(updated.hidden).toEqual({ sales: true, engineering: true, 'local-copy': true, 'local-plugin/view': true });
  expect(mergeViewProfilePreferences(updated, {
    entries: { 'local-copy': null }, hidden: { sales: false, engineering: false, 'local-plugin/view': false },
  }).hidden).toBeUndefined();
});

it('rejects malformed, protected, and oversized switcher visibility', () => {
  for (const hidden of [null, [], { sales: 'yes' }, { default: true }, { 'bad id': true },
    Object.fromEntries(Array.from({ length: 257 }, (_, n) => [String(n), true]))]) {
    expect(parseViewProfilePreferences({ entries: {}, hidden })).toBeUndefined();
  }
  const hidden = Object.fromEntries(Array.from({ length: 256 }, (_, n) => [String(n), true]));
  expect(() => mergeViewProfilePreferences({ entries: {}, hidden }, { entries: {}, hidden: { extra: true } })).toThrow(/256/);
});
