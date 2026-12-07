import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { startGoogleCalendarBroker } from './google-calendar-broker.js';
import register from '../../../../plugins/zana-google-connector/server.mjs';

it('serves the same account agenda to the desktop and its registered agent tool', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-calendar-test-'));
  const event = { id: '1', title: 'Project review', when: '2026-12-07T12:00:00Z', allDay: false };
  const read = vi.fn().mockResolvedValue({ state: 'connected', items: [event], more: false });
  const connect = vi.fn().mockResolvedValue(undefined);
  const stop = await startGoogleCalendarBroker(dir, read, connect, async () => ({state:"disconnected"}));
  vi.stubEnv('ZCC_DATA_DIR', dir);
  try {
    const method = vi.fn();
    const registerTool = vi.fn();
    register({ rpc: { method }, agents: { registerTool } });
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
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
