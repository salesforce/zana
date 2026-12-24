// Keep the Electron account cookie in main. The local plugin receives calendar data only.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface CalendarAccount {
  googleCalendar(start?: number, end?: number): Promise<unknown>;
  authorizeCalendar(): Promise<void>;
  /** True when an account session exists, so authorization can open without browser sign-in first. */
  calendarSignedIn?(): Promise<boolean>;
  disconnectCalendar(): Promise<unknown>;
}

const CONNECT_WAIT_MS = 10_000;
/** After a sign-in flight fails, /connect is refused this long so a worker cannot loop sign-in windows. */
const CONNECT_COOLDOWN_MS = 10_000;
/** The same range is served from memory this long, so a looping worker cannot drain the Google quota. */
const EVENTS_CACHE_MS = 30_000;
const EVENTS_CACHE_MAX = 16;

const bearerMatches = (header: string | undefined, token: string) => {
  const given = Buffer.from(header ?? '');
  const want = Buffer.from('Bearer ' + token);
  return given.length === want.length && timingSafeEqual(given, want);
};

export async function registerGoogleCalendarBroker(lifecycle: { on(event: 'will-quit', stop: () => void): unknown }, dir: string, account: CalendarAccount) {
  try {
    const stop = await startGoogleCalendarBroker(dir, account);
    lifecycle.on('will-quit', stop);
  } catch { console.warn('Google Calendar desktop connection is unavailable'); }
}

export async function startGoogleCalendarBroker(dir: string, account: CalendarAccount, connectWaitMs = CONNECT_WAIT_MS, now: () => number = Date.now) {
  const token = randomBytes(32).toString('base64url');
  // One in-flight authorization (sign-in -> ticket -> browser). Concurrent /connect calls share it: one window.
  let flight: Promise<void> | null = null;
  let cooldownUntil = 0;
  const events = new Map<string, { at: number; value: string }>();
  // Bumped when the account changes (disconnect, connect settled) so a read begun earlier cannot repopulate the cache.
  let generation = 0;
  const invalidateEvents = () => { generation++; events.clear(); };
  const startFlight = () => {
    if (!flight) {
      const run: Promise<void> = account.authorizeCalendar().finally(() => { if (flight === run) flight = null; });
      flight = run;
      run.then(invalidateEvents, () => {});
      // Never logs the cause: errors may carry ticket URLs.
      run.catch(() => { cooldownUntil = now() + CONNECT_COOLDOWN_MS; console.warn('Google Calendar authorization failed'); });
    }
    return flight;
  };
  const settleWithin = (promise: Promise<void>, ms: number) => new Promise<'done' | 'pending'>((resolve, reject) => {
    const timer = setTimeout(() => resolve('pending'), ms);
    promise.then(() => { clearTimeout(timer); resolve('done'); }, error => { clearTimeout(timer); reject(error); });
  });
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST' || req.headers.origin || !bearerMatches(req.headers.authorization, token)) {
      res.writeHead(403).end('{}');
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/status') {
        res.end(JSON.stringify(flight ? { state: 'signing-in' } : await account.googleCalendar()));
        return;
      }
      if (url.pathname === '/disconnect') {
        invalidateEvents();
        try {
          res.end(JSON.stringify(await account.disconnectCalendar()));
        } finally { invalidateEvents(); }
        return;
      }
      if (url.pathname === '/connect') {
        if (flight) {
          res.end('{"state":"signing-in"}');
          return;
        }
        if (now() < cooldownUntil) {
          res.writeHead(503).end('{"state":"unavailable"}');
          return;
        }
        const ready = (await account.calendarSignedIn?.().catch(() => false)) ?? false;
        const running = startFlight();
        // Signed in: the ticket and browser open are quick, so report a real result. Otherwise sign-in is user-paced.
        const outcome = ready ? await settleWithin(running, connectWaitMs) : 'pending';
        res.end(JSON.stringify({ state: outcome === 'done' ? 'opened' : 'signing-in' }));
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
      const key = start + ':' + end;
      const hit = events.get(key);
      if (hit && now() - hit.at < EVENTS_CACHE_MS) {
        res.end(hit.value);
        return;
      }
      const readGeneration = generation;
      const value = JSON.stringify(await account.googleCalendar(start, end));
      // Only a connected answer is kept: a disconnected or failed read must be retried at once after the user connects.
      // A read that began before a disconnect or reconnect belongs to the old account and is not kept.
      if (readGeneration === generation && (JSON.parse(value) as { state?: string } | null)?.state === 'connected') {
        for (const [k, v] of events) if (now() - v.at >= EVENTS_CACHE_MS) events.delete(k);
        if (events.size >= EVENTS_CACHE_MAX) events.delete(events.keys().next().value as string);
        events.set(key, { at: now(), value });
      }
      res.end(value);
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
    // The plugin reads this through the host (`zcc.sandbox.hostFiles`), from a folder holding nothing else.
    const hostDir = join(dir, 'plugin-host-files');
    await mkdir(hostDir, { recursive: true, mode: 0o700 });
    // Older builds wrote the file beside auth.json and friends; drop that copy so a stale port is never read.
    await rm(join(dir, 'google-calendar-desktop.json'), { force: true });
    const path = join(hostDir, 'google-calendar-desktop.json');
    const temp = path + '.' + randomBytes(8).toString('hex');
    await writeFile(temp, JSON.stringify({ port: address.port, token }), { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
    server.unref();
    return () => {
      server.close();
      server.closeAllConnections();
      // A dead port and token must read as "disconnected", not "unavailable".
      void rm(path, { force: true }).catch(() => {});
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
