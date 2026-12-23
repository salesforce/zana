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
    authorizeCalendar:vi.fn().mockResolvedValue(undefined)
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
