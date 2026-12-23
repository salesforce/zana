import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { registerGoogleCalendarBroker, startGoogleCalendarBroker } from './google-calendar-broker.js';
import register from '../../../../plugins/zana-google-connector/server.mjs';
import { createPluginHostServices } from '../../../server/src/plugins/plugin-host-services.js';
import connector from '../../../../plugins/zana-google-connector/package.json';

it('serves the same account agenda to the desktop and its registered agent tool', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-test-'));
  const event = { id: '1', title: 'Project review', when: '2026-12-07T12:00:00Z', allDay: false };
  const read = vi.fn().mockResolvedValue({ state: 'connected', items: [event], more: false });
  const connect = vi.fn().mockResolvedValue(undefined);
  const stop = await startGoogleCalendarBroker(dir, {googleCalendar:read, authorizeCalendar:connect, disconnectCalendar:async () => ({state:'disconnected'})});
  // The manifest entry the real plugin declares; the host reads it, the worker never opens the data directory.
  const { hostFiles, hostServices } = connector.zcc.sandbox as { hostFiles: never[]; hostServices: never[] };
  const hostService = createPluginHostServices({
    row: { id: 'zana-google-connector', sourceKind: 'builtin', source: 'builtin:zana-google-connector' }, dataDir: dir, hostFiles, services: hostServices
  });
  try {
    const method = vi.fn();
    const registerTool = vi.fn();
    register({ rpc: { method }, agents: { registerTool }, sandbox: { hostService } });
    const tool = registerTool.mock.calls[0][0];
    expect(tool).toMatchObject({ name: 'google_calendar_events', desktopOnly: true });
    const start = '2026-12-07T00:00:00Z';
    const end = '2026-12-08T00:00:00Z';
    const agenda = await tool.execute({ start, end }, {});
    expect(agenda.items).toEqual([event]);
    expect(read).toHaveBeenCalledWith(Date.parse(start), Date.parse(end));
    const methods = Object.fromEntries(method.mock.calls);
    expect(await methods['desktop.calendarAgenda']({ start: Date.parse(start), end: Date.parse(end) })).toEqual(agenda);
    await expect(tool.execute({ start: 'invalid', end }, {})).rejects.toThrow('time range');
    expect(connect).not.toHaveBeenCalled();
  } finally {
    stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it('handles owner actions, unavailable reads and cleanup with the Electron lifecycle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-owner-'));
  const on = vi.fn();
  const account = {
    googleCalendar:vi.fn().mockResolvedValue({state:'connected',account:'calendar@example.test'}),
    disconnectCalendar:vi.fn().mockResolvedValue({state:'disconnected'}),
    authorizeCalendar:vi.fn().mockResolvedValue(undefined),
    calendarSignedIn:async () => true
  };
  const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
  try {
    await registerGoogleCalendarBroker({on}, dir, account);
    expect(on).toHaveBeenCalledWith('will-quit',expect.any(Function));
    const {port,token} = JSON.parse(await readFile(join(dir,'plugin-host-files','google-calendar-desktop.json'),'utf8'));
    const post = (path:string) => fetch('http://127.0.0.1:' + port + path, {method:'POST',headers:{Authorization:'Bearer ' + token}});
    expect(await (await post('/status')).json()).toEqual({state:'connected',account:'calendar@example.test'});
    expect(await (await post('/connect')).json()).toEqual({state:'opened'});
    expect(await (await post('/disconnect')).json()).toEqual({state:'disconnected'});
    expect(account.authorizeCalendar).toHaveBeenCalledOnce();
    expect(account.disconnectCalendar).toHaveBeenCalledOnce();
    expect((await post('/events?start=1&end=0')).status).toBe(400);
    expect((await post('/events')).status).toBe(400);
    expect((await post('/other')).status).toBe(400);
    expect((await fetch('http://127.0.0.1:' + port + '/status')).status).toBe(403);
    account.googleCalendar.mockRejectedValueOnce(new Error('offline'));
    expect((await post('/events?start=0&end=100')).status).toBe(503);

    const file = join(dir,'file');
    await writeFile(file,'');
    await registerGoogleCalendarBroker({on}, file, account);
    expect(warn).toHaveBeenCalledWith('Google Calendar desktop connection is unavailable');
    expect(on).toHaveBeenCalledOnce();
    on.mock.calls[0]?.[1]();
    await vi.waitFor(async () => { await expect(readFile(join(dir,'plugin-host-files','google-calendar-desktop.json'),'utf8')).rejects.toThrow('ENOENT'); });
  } finally {
    on.mock.calls[0]?.[1]();
    warn.mockRestore();
    await rm(dir,{recursive:true,force:true});
  }
});

it('removes a legacy copy of the bridge file beside the protected data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-legacy-'));
  const legacy = join(dir, 'google-calendar-desktop.json');
  await writeFile(legacy, JSON.stringify({ port: 1, token: 'stale' }));
  const stop = await startGoogleCalendarBroker(dir, { googleCalendar: vi.fn(), authorizeCalendar: vi.fn(), disconnectCalendar: vi.fn() });
  try {
    await expect(readFile(legacy, 'utf8')).rejects.toThrow('ENOENT');
  } finally {
    stop();
    await rm(dir, { recursive: true, force: true });
  }
});

async function brokerFor(account: Record<string, unknown>, wait?: number, now?: () => number) {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-connect-'));
  const stop = await startGoogleCalendarBroker(dir, {
    googleCalendar: vi.fn().mockResolvedValue({ state: 'disconnected' }),
    disconnectCalendar: vi.fn(),
    authorizeCalendar: vi.fn().mockResolvedValue(undefined),
    ...account
  } as never, wait, now);
  const { port, token } = JSON.parse(await readFile(join(dir, 'plugin-host-files', 'google-calendar-desktop.json'), 'utf8'));
  const post = async (path: string) => {
    const response = await fetch('http://127.0.0.1:' + port + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
    return { status: response.status, body: await response.json() };
  };
  return { post, done: async () => { stop(); await rm(dir, { recursive: true, force: true }); } };
}

it('connect when signed in resolves opened after the consent flow starts', async () => {
  const authorizeCalendar = vi.fn().mockResolvedValue(undefined);
  const { post, done } = await brokerFor({ authorizeCalendar, calendarSignedIn: async () => true });
  try {
    expect((await post('/connect')).body).toEqual({ state: 'opened' });
    expect(authorizeCalendar).toHaveBeenCalledOnce();
  } finally { await done(); }
});

it('connect when sign-in is needed returns signing-in at once, single-flights, and /status reports it', async () => {
  let finish!: () => void;
  const authorizeCalendar = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const googleCalendar = vi.fn().mockResolvedValue({ state: 'connected', account: 'a@example.test' });
  const { post, done } = await brokerFor({ authorizeCalendar, googleCalendar, calendarSignedIn: async () => false });
  try {
    expect((await post('/connect')).body).toEqual({ state: 'signing-in' });
    expect((await post('/connect')).body).toEqual({ state: 'signing-in' });
    expect((await post('/status')).body).toEqual({ state: 'signing-in' });
    expect(authorizeCalendar).toHaveBeenCalledOnce();
    expect(googleCalendar).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(async () => { expect((await post('/status')).body).toEqual({ state: 'connected', account: 'a@example.test' }); });
    expect((await post('/connect')).body).toEqual({ state: 'signing-in' });
    expect(authorizeCalendar).toHaveBeenCalledTimes(2);
  } finally { await done(); }
});

it('a signIn or openExternal failure clears the guard and logs only a fixed string', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const authorizeCalendar = vi.fn().mockRejectedValue(new Error('https://x.test/?ticket=SECRET'));
  let clock = 1_000;
  const { post, done } = await brokerFor({ authorizeCalendar }, undefined, () => clock); // no calendarSignedIn: treated as signed out
  try {
    expect((await post('/connect')).body).toEqual({ state: 'signing-in' });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('Google Calendar authorization failed'));
    expect((await post('/status')).body).toEqual({ state: 'disconnected' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
    // Cooldown: a failed flight must not be retried at once.
    expect((await post('/connect')).status).toBe(503);
    expect(authorizeCalendar).toHaveBeenCalledOnce();
    clock += 10_001;
    await post('/connect');
    expect(authorizeCalendar).toHaveBeenCalledTimes(2);
  } finally { warn.mockRestore(); await done(); }
});

it('connect when signed in but authorization fails reports unavailable; a failed session check reads as signed out', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failing = await brokerFor({ authorizeCalendar: vi.fn().mockRejectedValue(new Error('x')), calendarSignedIn: async () => true });
  try { expect((await failing.post('/connect')).status).toBe(503); } finally { await failing.done(); }
  const check = await brokerFor({ calendarSignedIn: async () => { throw new Error('x'); } });
  try { expect((await check.post('/connect')).body).toEqual({ state: 'signing-in' }); } finally { warn.mockRestore(); await check.done(); }
});

it('signed-in connect that outlasts the wait degrades to signing-in', async () => {
  const { post, done } = await brokerFor({ authorizeCalendar: () => new Promise(() => {}), calendarSignedIn: async () => true }, 30);
  try { expect((await post('/connect')).body).toEqual({ state: 'signing-in' }); } finally { await done(); }
});

it('caches a connected agenda per range for 30 s, drops it on disconnect, and never caches a failed or disconnected read', async () => {
  let clock = 1_000;
  const googleCalendar = vi.fn()
    .mockResolvedValueOnce({ state: 'disconnected' })
    .mockResolvedValue({ state: 'connected', items: [] });
  const { post, done } = await brokerFor({ googleCalendar, disconnectCalendar: vi.fn().mockResolvedValue({ state: 'disconnected' }) }, undefined, () => clock);
  try {
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(1);
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(2);
    await post('/events?start=0&end=100');
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(2);
    await post('/events?start=0&end=200');
    expect(googleCalendar).toHaveBeenCalledTimes(3);
    clock += 30_001;
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(4);
    await post('/disconnect');
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(5);
    // Bounded: many distinct ranges never grow the cache past its cap, and expired entries are swept.
    for (let i = 1; i <= 20; i++) await post(`/events?start=0&end=${1000 + i}`);
    clock += 30_001;
    await post('/events?start=0&end=5000');
  } finally { await done(); }
});

it('rejects a bearer of the wrong length or value without throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-auth-'));
  const stop = await startGoogleCalendarBroker(dir, { googleCalendar: vi.fn(), authorizeCalendar: vi.fn(), disconnectCalendar: vi.fn() } as never);
  try {
    const { port, token } = JSON.parse(await readFile(join(dir, 'plugin-host-files', 'google-calendar-desktop.json'), 'utf8'));
    const status = async (authorization?: string) => (await fetch('http://127.0.0.1:' + port + '/status', { method: 'POST', headers: authorization ? { Authorization: authorization } : {} })).status;
    expect(await status()).toBe(403);
    expect(await status('Bearer short')).toBe(403);
    expect(await status('Bearer ' + token + 'x')).toBe(403);
    expect(await status('Bearer ' + token.replace(/.$/, c => (c === 'a' ? 'b' : 'a')))).toBe(403);
  } finally { stop(); await rm(dir, { recursive: true, force: true }); }
});

it('does not cache a read that began before /disconnect completed', async () => {
  let release!: (value: unknown) => void;
  const googleCalendar = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValue({ state: 'connected', items: [] });
  const { post, done } = await brokerFor({ googleCalendar, disconnectCalendar: vi.fn().mockResolvedValue({ state: 'disconnected' }) });
  try {
    const pending = post('/events?start=0&end=100');
    await vi.waitFor(() => expect(googleCalendar).toHaveBeenCalledTimes(1));
    await post('/disconnect');
    release({ state: 'connected', items: [{ id: 'old' }] });
    await pending;
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(2);
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(2);
  } finally { await done(); }
});

it('drops cached events when a connect flight succeeds so a new account never sees the old agenda', async () => {
  const googleCalendar = vi.fn().mockResolvedValue({ state: 'connected', items: [] });
  const { post, done } = await brokerFor({ googleCalendar, calendarSignedIn: async () => true });
  try {
    await post('/events?start=0&end=100');
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(1);
    expect((await post('/connect')).body).toEqual({ state: 'opened' });
    await post('/events?start=0&end=100');
    expect(googleCalendar).toHaveBeenCalledTimes(2);
  } finally { await done(); }
});
