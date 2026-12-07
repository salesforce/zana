// Keep the Electron account cookie in main. The local plugin receives calendar data only.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface CalendarAccount {
  googleCalendar(start?: number, end?: number): Promise<unknown>;
  authorizeCalendar(): Promise<void>;
  disconnectCalendar(): Promise<unknown>;
}

export async function registerGoogleCalendarBroker(lifecycle: { on(event: 'will-quit', stop: () => void): unknown }, dir: string, account: CalendarAccount) {
  try {
    const stop = await startGoogleCalendarBroker(dir, account);
    lifecycle.on('will-quit', stop);
  } catch { console.warn('Google Calendar desktop connection is unavailable'); }
}

export async function startGoogleCalendarBroker(dir: string, account: CalendarAccount) {
  const token = randomBytes(32).toString('base64url');
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST' || req.headers.origin || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end('{}');
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/status') {
        res.end(JSON.stringify(await account.googleCalendar()));
        return;
      }
      if (url.pathname === '/disconnect') {
        res.end(JSON.stringify(await account.disconnectCalendar()));
        return;
      }
      if (url.pathname === '/connect') {
        await account.authorizeCalendar();
        res.end(JSON.stringify({ state: 'opened' }));
        return;
      }
      const start = Number(url.searchParams.get('start') ?? NaN),
        end = Number(url.searchParams.get('end') ?? NaN);
      if (
        url.pathname !== '/events' ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start >= end ||
        end - start > 8 * 86400_000
      ) {
        res.writeHead(400).end('{}');
        return;
      }
      res.end(JSON.stringify(await account.googleCalendar(start, end)));
    } catch {
      res.writeHead(503).end('{"state":"unavailable"}');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Calendar bridge unavailable');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, 'google-calendar-desktop.json');
    const temp = path + '.' + randomBytes(8).toString('hex');
    await writeFile(temp, JSON.stringify({ port: address.port, token }), { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
    server.unref();
    return () => {
      server.close();
      server.closeAllConnections();
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
