import { app, BrowserWindow, Menu, session, shell, type WebContents } from 'electron';
import { join } from 'node:path';
import { electronZccDataDir } from '@zana-ai/zcc-server/electron-data-dir';
import { accountInstances, readSharedTarget, writeSharedTarget, type SharedInstance, type SharedTarget } from './shared-target.js';
import { SHARED_ACCOUNT as ACCOUNT, signInWithBrowser } from './shared-sign-in.js';
import { SharedInstanceChrome } from './shared-instance-chrome.js';
import { sharedBrowserOpen } from './shared-browser-open.js';
import type { CcApi } from '@zana-ai/zcc-desktop-contract';

type AccountProfile = Awaited<ReturnType<CcApi['sharedClient']['account']>>;

async function readAccountJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty account response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Account response too large');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function accountProfile(value: unknown): AccountProfile {
  if (!value || typeof value !== 'object' || !('user' in value)) throw new Error('Invalid account response');
  const user = value.user;
  if (user === null) return null;
  if (!user || typeof user !== 'object' || !('username' in user) ||
    (user.username !== null && (typeof user.username !== 'string' || user.username.length > 128))) {
    throw new Error('Invalid account response');
  }
  const linked = 'providers' in user && Array.isArray(user.providers) ? user.providers : user.username ? ['github'] : [];
  const providers = (['google', 'github'] as const).filter(provider => linked.includes(provider));
  return { name: user.username?.trim() || 'Zana account', providers };
}

const ownedContents = new Map<number, Set<string>>();
/** Exemption is scoped to isolated, preload-free web clients created by main. */
export function allowsSharedNavigation(contents: WebContents, value: string): boolean {
  try { return ownedContents.get(contents.id)?.has(new URL(value).origin) === true; } catch { return false; }
}
function register(win: BrowserWindow, origins: string[]) {
  ownedContents.set(win.webContents.id, new Set(origins));
  const id = win.webContents.id;
  win.once('closed', () => ownedContents.delete(id));
  win.webContents.on('will-attach-webview', event => event.preventDefault());
}

export class SharedClient {
  private window: BrowserWindow | null = null;
  private login: { controller: AbortController; promise: Promise<void> } | null = null;
  private generation = 0;
  private accountGeneration = 0;
  private assetsSession = new AbortController();
  private assetsWindow: BrowserWindow | null = null;
  private signingOut: Promise<void> | null = null;
  private navigation: Promise<unknown> = Promise.resolve();
  private readonly file = join(electronZccDataDir(), 'shared-target.json');
  private readonly partition = 'persist:zcc-shared-account';
  constructor(private readonly showLocal: () => void, private readonly hideLocal: () => void) {}
  private clientSession() {
    const value = session.fromPartition(this.partition);
    value.setPermissionCheckHandler(() => false);
    value.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return value;
  }
  target(): SharedTarget { return readSharedTarget(this.file); }
  /** Dock/menu activation keeps the chosen authority, including offline states. */
  showSelected(): boolean {
    try { if (this.target().kind === 'local') return false; }
    catch { this.notice('The saved instance selection is damaged. Choose Return to this computer to reset it.'); return true; }
    if (this.window && !this.window.isDestroyed()) { this.window.show(); this.window.focus(); }
    else void this.restore();
    return true;
  }
  async instances(): Promise<SharedInstance[]> {
    if (this.signingOut) throw new Error('Sign-out is in progress');
    const response = await this.clientSession().fetch(`${ACCOUNT}/api/connect/account`, { redirect: 'error', credentials: 'include', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(response.status === 401 ? 'Sign in to your Zana account, then refresh the instances.' : 'Connect is unavailable. Try again.'); }
    return accountInstances(await readAccountJson(response, 128 * 1024));
  }
  async account(): Promise<AccountProfile> {
    const generation = this.accountGeneration;
    if (this.signingOut) return null;
    const client = this.clientSession();
    if (!(await client.cookies.get({ url: ACCOUNT, name: 'zcc_session' })).length) return null;
    const response = await client.fetch(`${ACCOUNT}/api/auth/session/?details=1`, {
      redirect: 'error', credentials: 'include', signal: AbortSignal.timeout(12_000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) return null;
      throw new Error('Could not check your Zana account. Try again.');
    }
    const profile = accountProfile(await readAccountJson(response, 4096));
    return generation === this.accountGeneration ? profile : null;
  }
  /** A multi-request transfer stays bound to the account that started it. */
  async assetAccount() {
    if (this.signingOut) return null;
    const signal = this.assetsSession.signal;
    const [cookie] = await this.clientSession().cookies.get({ url: ACCOUNT, name: 'zcc_session' });
    signal.throwIfAborted();
    if (!cookie) return null;
    return {
      signal,
      request: async <T>(action: string, params: Record<string, string> = {}, body?: unknown): Promise<T> => {
        const url = new URL('/api/connect/collaboration/' + action + '/', ACCOUNT);
        url.search = new URLSearchParams(params).toString();
        const response = await fetch(url, {
          method: body === undefined ? 'GET' : 'POST', redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          headers: { Cookie: 'zcc_session=' + cookie.value, Origin: ACCOUNT, 'Content-Type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 401) throw new Error('Sign in to your Zana account.');
          if ([403, 404].includes(response.status)) throw new Error('This project or action is unavailable for your account.');
          if (response.status === 409) throw new Error('A project or file changed, or reached its limit. Refresh and try again.');
          throw new Error('Connect could not complete this request (' + response.status + ').');
        }
        const value = await readAccountJson(response, action === 'desktop-projects' ? 6 * 1024 * 1024 : 512 * 1024);
        signal.throwIfAborted();
        return value as T;
      }
    };
  }
  async openAssets(params: URLSearchParams) {
    const url = new URL('/projects/', ACCOUNT);
    url.search = params.toString();
    if (this.signingOut) throw new Error('Sign-out is in progress');
    let win = this.assetsWindow;
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({ width: 1050, height: 780, title: 'Project assets · Zana',
        webPreferences: { session: this.clientSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
      this.assetsWindow = win;
      register(win, [ACCOUNT]);
      win.once('closed', () => { if (this.assetsWindow === win) this.assetsWindow = null; });
    }
    await win.loadURL(url.href);
    win.show();
    win.focus();
  }
  private resetAssets() {
    this.assetsSession.abort();
    this.assetsSession = new AbortController();
    this.assetsWindow?.destroy();
    this.assetsWindow = null;
  }
  private async calendarRequest(query: URLSearchParams, method: 'GET' | 'POST' = 'GET'): Promise<unknown> {
    if (this.signingOut) return {state:'disconnected'};
    const signal = this.assetsSession.signal;
    const [cookie] = await this.clientSession().cookies.get({url:ACCOUNT, name:'zcc_session'});
    signal.throwIfAborted();
    if (!cookie) return {state:'disconnected'};
    const url = new URL('/api/connectors/google/calendar/', ACCOUNT);
    url.search = query.toString();
    const response = await fetch(url, {method, headers:{Cookie:'zcc_session=' + cookie.value, Origin:ACCOUNT},
      redirect:'error', signal:AbortSignal.any([signal, AbortSignal.timeout(25_000)])});
    if (!response.ok) {
      await response.body?.cancel();
      return {state:response.status === 401 ? 'disconnected' : 'unavailable'};
    }
    const result = await readAccountJson(response, 256 * 1024);
    signal.throwIfAborted();
    return result;
  }

  googleCalendar(start?: number, end?: number) {
    return this.calendarRequest(new URLSearchParams(start === undefined
      ? {status:'1'} : {start:String(start), end:String(end)}));
  }

  disconnectCalendar() {
    return this.calendarRequest(new URLSearchParams({action:'disconnect'}), 'POST');
  }

  async calendarSignedIn(): Promise<boolean> {
    if (this.signingOut) return false;
    const [cookie] = await this.clientSession().cookies.get({url:ACCOUNT, name:'zcc_session'});
    return Boolean(cookie);
  }

  async authorizeCalendar() {
    const prepare = () => this.calendarRequest(new URLSearchParams({action:'authorize'}), 'POST');
    let result = await prepare();
    if (result && typeof result === 'object' && 'state' in result && result.state === 'disconnected') {
      await this.signIn();
      result = await prepare();
    }
    if (!result || typeof result !== 'object' || !('ticket' in result) ||
      typeof result.ticket !== 'string' || !/^\d{13}\.[\w-]{43}$/.test(result.ticket)) {
      throw new Error('Could not start Google Calendar authorization.');
    }
    const url = new URL('/connect/google-calendar/', ACCOUNT);
    url.searchParams.set('ticket', result.ticket);
    await shell.openExternal(url.href);
  }

  signIn(): Promise<void> {
    if (this.signingOut) return Promise.reject(new Error('Sign-out is in progress'));
    if (this.login) return this.login.promise;
    const controller = new AbortController();
    const promise = (async () => {
      try {
        const result = await signInWithBrowser({ fetch: (url, init) => this.clientSession().fetch(url, init), openExternal: url => shell.openExternal(url) }, controller.signal);
        controller.signal.throwIfAborted();
        await this.clientSession().cookies.set({ url: ACCOUNT, name: 'zcc_session', value: result.cookieValue,
          path: '/', secure: true, httpOnly: true, sameSite: 'lax', expirationDate: result.expiresAt / 1000 });
        this.resetAssets();
        ++this.accountGeneration;
      } finally { this.login = null; }
    })();
    this.login = { controller, promise };
    return promise;
  }
  async cancelSignIn(): Promise<void> {
    const login = this.login;
    login?.controller.abort();
    await login?.promise.catch(() => {});
  }
  async openAccount(): Promise<void> {
    await shell.openExternal(`${ACCOUNT}/connect/`);
  }
  private browserNavigation(selected: SharedInstance, generation: number): Promise<string> {
    // The account's one-use intent cookie belongs to this session. Serialize
    // handoffs so a superseded response cannot overwrite the next one's cookie.
    const navigation = this.navigation.catch(() => {}).then(() => {
      if (generation !== this.generation) throw new Error('Instance selection changed');
      return sharedBrowserOpen((url, init) => this.clientSession().fetch(url, init), selected);
    });
    this.navigation = navigation;
    return navigation;
  }
  async select(serverId: unknown): Promise<void> {
    if (typeof serverId !== 'string' || serverId.length > 64) throw new Error('Choose an account-owned instance');
    const generation = ++this.generation;
    const instances = await this.instances();
    if (generation !== this.generation) throw new Error('Instance selection changed');
    const selected = instances.find(row => row.id === serverId);
    if (!selected) throw new Error('This instance is unavailable or no longer belongs to your account');
    if (!selected.online) throw new Error('This computer is offline. Keep it awake and Zana running, then try again.');
    const navigation = await this.browserNavigation(selected, generation);
    if (generation !== this.generation) throw new Error('Instance selection changed');
    writeSharedTarget(this.file, { kind: 'connect', serverId: selected.id, instanceId: selected.instanceId });
    this.open(selected, navigation);
  }
  private open(selected: SharedInstance, navigation: string): void {
    // Destroying the old document cancels its subscriptions, requests and in-memory caches.
    // Each HTTPS origin retains its own unsent drafts in its normal browser storage.
    this.window?.destroy();
    const win = new BrowserWindow({ width: 1360, height: 900, title: `${selected.name} · Shared Zana`, webPreferences: { session: this.clientSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
    this.window = win; register(win, [selected.url, ACCOUNT, 'https://github.com']);
    const menu = Menu.buildFromTemplate([{ label: 'Zana instance', submenu: [
      { label: selected.name, enabled: false },
      { label: 'Reload shared instance', click: () => { void this.restore(); } },
      { label: 'Return to this computer', click: () => this.local() },
      { label: 'Quit Zana', click: () => app.quit() },
      { label: 'Sign out of shared access', click: () => { void this.signOut().catch(() => this.notice('Sign-out could not clear the saved account session. Close Zana and try signing out again.')); } }
    ] }]);
    win.setMenu(menu);
    win.webContents.on('context-menu', () => menu.popup({ window: win }));
    win.once('closed', () => { if (this.window === win) this.window = null; });
    const chrome = this.chrome(win, selected, false);
    this.hideLocal();
    void win.loadURL(navigation).catch(() => {
      if (win.isDestroyed()) return;
      chrome.unavailable();
      // Keep a shared-only error document. Never substitute local product data.
      void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><title>Shared Zana unavailable</title><body style="font:16px system-ui;padding:64px 40px"><h1>Shared Zana is unavailable</h1><p>Keep the primary computer running and check your connection. Use the switcher above to retry or return to this computer.</p></body>'));
    });
  }
  private chrome(win: BrowserWindow, selected: SharedInstance | undefined, unavailable: boolean): SharedInstanceChrome {
    if (process.platform === 'darwin') app.dock?.setMenu(Menu.buildFromTemplate([
      { label: selected?.name ?? 'Another Zana', enabled: false },
      { label: 'Return to this computer', click: () => this.local() },
      { type: 'separator' },
      { label: 'Quit Zana', click: () => app.quit() }
    ]));
    return new SharedInstanceChrome(win, selected, unavailable, {
      list: () => this.instances(), signIn: () => this.signIn(), select: id => this.select(id),
      local: () => this.local(), retry: () => this.restore(), quit: () => app.quit()
    });
  }
  local(): void { ++this.generation; writeSharedTarget(this.file, { kind: 'local' }); this.window?.destroy(); this.window = null; if (process.platform === 'darwin') app.dock?.setMenu(Menu.buildFromTemplate([])); this.showLocal(); }
  async signOut(): Promise<void> {
    if (this.signingOut) return this.signingOut;
    ++this.accountGeneration;
    this.resetAssets();
    this.local(); this.login?.controller.abort();
    const login = this.login?.promise;
    this.signingOut = (async () => {
      // Drain an in-flight cookie write before clearing the account partition.
      await login?.catch(() => {});
      await this.navigation.catch(() => {});
      try { await this.clientSession().clearStorageData(); }
      finally { await this.clientSession().closeAllConnections(); }
    })();
    try { await this.signingOut; }
    finally { ++this.generation; this.signingOut = null; }
  }
  async restore(): Promise<void> {
    let target: SharedTarget;
    try { target = this.target(); }
    catch { this.notice('The saved instance selection is damaged. Choose Return to this computer to reset it.'); return; }
    if (target.kind !== 'connect') return;
    const generation = ++this.generation;
    this.notice('Connecting to your saved Zana instance…');
    try {
      const instances = await this.instances();
      if (generation !== this.generation) return;
      const selected = instances.find(row => row.id === target.serverId && row.instanceId === target.instanceId);
      if (!selected) throw new Error('The saved instance is unavailable or requires an update.');
      if (!selected.online) throw new Error('The saved computer is offline.');
      const navigation = await this.browserNavigation(selected, generation);
      if (generation !== this.generation) return;
      this.open(selected, navigation);
    } catch {
      if (generation === this.generation) this.notice('Your shared instance is unavailable. Use the switcher above to sign in or retry.');
    }
  }
  private notice(message: string): void {
    this.window?.destroy();
    const win = new BrowserWindow({ width: 800, height: 480, title: 'Shared Zana', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.window = win; this.hideLocal();
    const menu = Menu.buildFromTemplate([
      { label: 'Sign in', click: () => { void this.signIn().then(() => this.restore()).catch(() => {}); } },
      { label: 'Retry shared instance', click: () => { void this.restore(); } },
      { label: 'Return to this computer', click: () => this.local() },
      { label: 'Quit Zana', click: () => app.quit() }
    ]);
    win.webContents.on('context-menu', () => menu.popup({ window: win }));
    win.once('closed', () => { if (this.window === win) this.window = null; });
    this.chrome(win, undefined, true);
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>Shared Zana</title><body style="font:18px system-ui;padding:64px 48px"><h1>Shared Zana</h1><p>${message}</p><p>Use the switcher above to sign in, retry, or return to this computer.</p></body>`));
  }
  close(): void { ++this.generation; this.resetAssets(); this.window?.destroy(); this.login?.controller.abort(); }
}
