import { randomBytes } from 'node:crypto';
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { PluginApprovalRequest } from '@zana-ai/zcc-server/http/plugin-approval-proof';
import type { EffectiveTheme } from './window-theme.js';

/**
 * The approval sheet main draws for a plugin's own button (Publish, Activate).
 * It is its own sandboxed window with no preload, and main writes every byte
 * of its markup, so no renderer or plugin code can click it or change what it
 * says. The page answers by setting its document title, which main reads from
 * `page-title-updated`. Chromium blocks a data: page from navigating its top
 * frame, even to its own hash, so a URL answer never arrives.
 */
export const APPROVAL_SHEET_TITLE = 'Zana approval';
const SHEET_WIDTH = 520;
const PANEL = { dark: '#242424', light: '#f0f3f6' };
/** The sheet closes itself after this, before the token window would matter. */
export const APPROVAL_SHEET_TIMEOUT_MS = 5 * 60_000;
/** Approve stays off this long after the sheet gains focus. */
export const ARM_DELAY_MS = 500;

/**
 * Exact text a plugin wants written into a CLI Agent's prompt (#861). Every field is
 * main's own: the text is the bytes main will write, the hash is main's own sha256, and
 * the agent/project labels come from main's session and project records. A plugin never
 * supplies the title, summary or labels of this sheet.
 */
export interface ApprovalSheetExactText {
  text: string;
  sha256: string;
  agentTitle: string;
  projectName: string;
}

export interface ApprovalSheetView {
  /** The requesting plugin's display name, from main's own plugin list. */
  pluginName: string;
  request: PluginApprovalRequest;
  /** When set, the sheet shows this text in full instead of the request's scope rows. */
  exactText?: ApprovalSheetExactText;
  theme?: EffectiveTheme;
  workArea?: { width: number; height: number };
}

export type ApprovalSheetOutcome = { kind: 'approved'; typed: string } | { kind: 'cancelled' };

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

const INVISIBLE = /^(?:\p{Cc}|\p{Cf}|\p{Co}|\p{Cs}|\p{Zl}|\p{Zp}|[\u{E0000}-\u{E007F}]|(?! )\p{Zs})$/u;

/**
 * HTML-escape `value` and show every control, format (bidi, zero-width), private-use,
 * surrogate, separator and tag code point as a visible `U+XXXX` marker, so what the
 * person reads is what will be written. Spaces stay spaces.
 */
export function visibleEscapes(value: string): string {
  let out = '';
  for (const char of value) {
    if (INVISIBLE.test(char)) {
      const hex = char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
      out += `<span class="esc">U+${hex}</span>`;
    } else {
      out += escapeHtml(char);
    }
  }
  return out;
}

function exactTextMain(exact: ApprovalSheetExactText, pluginName: string): string {
  const prefix = exact.sha256.slice(0, 12);
  return `<dl><dt>Plugin</dt><dd>${visibleEscapes(pluginName)}</dd>
<dt>Agent</dt><dd>${visibleEscapes(exact.agentTitle)}</dd>
<dt>Project</dt><dd>${visibleEscapes(exact.projectName)}</dd>
<dt>Length</dt><dd>${[...exact.text].length} characters</dd>
<dt>Hash</dt><dd><code title="${escapeHtml(exact.sha256)}">sha256 ${escapeHtml(prefix)}</code></dd></dl>
<p class="summary">This exact text will be typed into the agent's prompt and sent with Enter:</p>
<pre class="exact" tabindex="0" aria-label="Exact text to send">${visibleEscapes(exact.text)}</pre>`;
}

/** A long revision (a SHA) shows its first 12 characters; the full value is the tooltip. */
function revisionCell(revision: string): string {
  const short = revision.length > 12 ? `${revision.slice(0, 12)}…` : revision;
  return `<code title="${escapeHtml(revision)}">${escapeHtml(short)}</code>`;
}

export function approvalSheetHtml(view: ApprovalSheetView, nonce: string): string {
  const { request } = view;
  const { binding } = request;
  const danger = request.tone === 'danger';
  const theme = view.theme === 'light' ? 'light' : 'dark';
  const details = request.details?.length
    ? `<ul class="details">${request.details.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`
    : '';
  const typed = binding.confirmText
    ? `<label class="typed" for="typed">Type <code>${escapeHtml(binding.confirmText)}</code> to approve</label>
<input id="typed" autocomplete="off" spellcheck="false" autofocus>`
    : '';
  const expected = JSON.stringify(binding.confirmText ?? '').replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en" data-theme="${theme}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>${APPROVAL_SHEET_TITLE}</title>
<style nonce="${nonce}">
:root { color-scheme: dark; --bg-elevated: ${PANEL.dark}; --bg-panel: #1e1e1e; --bg-hover: #2a2a2a; --border: #3a3a3a; --text-primary: #e6edf3; --text-muted: #a1abb6; --accent-blue: #2f81f7; --danger: #cf222e; }
:root[data-theme="light"] { color-scheme: light; --bg-elevated: ${PANEL.light}; --bg-panel: #fff; --bg-hover: #e6ebf1; --border: #d8dee4; --text-primary: #1f2328; --text-muted: #57606a; --accent-blue: #0969da; }
* { box-sizing: border-box; }
body { margin: 0; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: var(--text-primary); background: var(--bg-elevated); overflow-wrap: anywhere; }
.modal { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
header, footer { display: flex; align-items: center; gap: 8px; flex: none; padding: 10px 14px; }
header { justify-content: space-between; border-bottom: 1px solid var(--border); max-height: 32vh; overflow: auto; }
footer { justify-content: flex-end; border-top: 1px solid var(--border); }
h1, p, dl, ul { margin: 0; }
h1 { font-size: 14px; font-weight: 600; }
.who, dt, summary { color: var(--text-muted); font-size: 12px; }
main { padding: 12px 14px; flex: 1; min-height: 0; overflow: auto; }
main > * + * { margin-top: 12px; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-panel); }
dd { margin: 0; }
pre.exact { margin: 0; padding: 10px 12px; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-panel); }
.esc { padding: 0 3px; margin: 0 1px; border-radius: 3px; font: 10px ui-monospace, monospace; color: var(--text-primary); background: var(--bg-hover); border: 1px solid var(--accent-blue); }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.details { padding-left: 18px; font-size: 12px; }
li + li { margin-top: 5px; }
li::marker { color: var(--text-muted); }
summary { cursor: pointer; width: fit-content; }
summary:hover { color: var(--text-primary); }
details dl { margin-top: 8px; }
.typed { display: block; }
input { display: block; width: 100%; margin-top: 6px; padding: 6px 8px; font: 13px ui-monospace, monospace; background: var(--bg-panel); }
button, input { color: inherit; border: 1px solid var(--border); border-radius: 6px; }
button { font: inherit; font-size: 12px; padding: 5px 12px; background: transparent; cursor: pointer; }
#close { display: grid; padding: 4px; border-color: transparent; color: var(--text-muted); }
#cancel, #close { flex: none; }
button:hover { background: var(--bg-hover); }
button.approve { background: #0969da; border-color: transparent; color: white; font-weight: 500; }
button.approve.danger { background: var(--danger); }
button.approve:enabled:hover { filter: brightness(.92); }
button:disabled { opacity: .5; cursor: default; }
:focus-visible { outline: 2px solid var(--accent-blue); outline-offset: 2px; }
main:focus-visible { outline-offset: -2px; }
</style></head>
<body>
<div class="modal" role="dialog" aria-modal="true" aria-labelledby="heading" aria-describedby="requester">
<header>
<div><p id="requester" class="who">${view.exactText ? visibleEscapes(view.pluginName) : escapeHtml(view.pluginName)} asks for approval</p>
<h1 id="heading">${escapeHtml(request.title)}</h1></div>
<button id="close" type="button" aria-label="Close" title="Cancel (Esc)"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
</header>
<main tabindex="0" aria-label="Approval scope">
${view.exactText ? exactTextMain(view.exactText, view.pluginName) : `${request.summary ? `<p class="summary">${escapeHtml(request.summary)}</p>` : ''}
<dl><dt>Target</dt><dd>${escapeHtml(binding.targetLabel)}</dd>
<dt>Applies to</dt><dd>${escapeHtml(binding.subject)}</dd></dl>
${details}
<details><summary>Technical details</summary>
<dl><dt>Action</dt><dd><code>${escapeHtml(binding.action)}</code></dd>
${binding.revision ? `<dt>Revision</dt><dd>${revisionCell(binding.revision)}</dd>` : ''}</dl>
</details>
${typed}`}
</main>
<footer>
<button id="cancel" type="button">Cancel</button>
<button id="approve" type="button" class="approve${danger ? ' danger' : ''}">${escapeHtml(request.confirmLabel ?? 'Approve')}</button>
</footer>
</div>
<script nonce="${nonce}">
(() => {
  const expected = ${expected};
  const typed = document.getElementById('typed');
  const approve = document.getElementById('approve');
  const answer = (value) => { document.title = value; };
  // Keys already on their way when the sheet takes focus must not approve it.
  let armed = false;
  let arming = 0;
  const ready = () => armed && (!expected || (typed && typed.value === expected));
  const sync = () => { approve.disabled = !ready(); };
  const arm = () => { armed = false; sync(); clearTimeout(arming); arming = setTimeout(() => { armed = true; sync(); }, ${ARM_DELAY_MS}); };
  window.addEventListener('focus', arm);
  if (typed) typed.addEventListener('input', sync);
  arm();
  approve.addEventListener('click', () => { if (ready()) answer('approve:' + encodeURIComponent(typed ? typed.value : '')); });
  document.getElementById('cancel').addEventListener('click', () => answer('cancel'));
  document.getElementById('close').addEventListener('click', () => answer('cancel'));
  const technical = document.querySelector('details');
  technical.addEventListener('toggle', () => {
    if (technical.open) technical.scrollIntoView({ block: 'nearest' });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') answer('cancel');
    // Enter approves from the typed field only; on a button it presses that button.
    if (event.key === 'Enter' && event.target === typed && ready()) answer('approve:' + encodeURIComponent(typed.value));
  });
  if (!typed) document.getElementById('cancel').focus();
})();
</script>
</body></html>`;
}

/** Reads the page's answer from its title; anything unexpected is no answer. */
export function sheetAnswer(title: string): ApprovalSheetOutcome | null {
  if (title === 'cancel') return { kind: 'cancelled' };
  if (!title.startsWith('approve:')) return null;
  try {
    return { kind: 'approved', typed: decodeURIComponent(title.slice('approve:'.length)) };
  } catch {
    return null;
  }
}

/** A tall enough sheet for its rows; it scrolls past the cap. */
export function sheetHeight(request: PluginApprovalRequest, exactText?: ApprovalSheetExactText): number {
  if (exactText) return 620;
  const summaryLines = request.summary ? Math.ceil(request.summary.length / 54) : 0;
  const detailLines = (request.details ?? []).reduce((sum, line) => sum + Math.ceil(line.length / 46), 0);
  const extraRows = [request.binding.targetLabel, request.binding.subject].reduce(
    (sum, value) => sum + Math.floor(value.length / 54), 0);
  const estimate = 248 + (extraRows + summaryLines + detailLines) * 19 + (request.binding.confirmText ? 72 : 0);
  return Math.max(240, Math.min(720, estimate));
}

export function approvalSheetWindowOptions(parent: BrowserWindow, request: PluginApprovalRequest,
  { theme = 'dark', workArea, exactText }: Pick<ApprovalSheetView, 'theme' | 'workArea' | 'exactText'> = {}): BrowserWindowConstructorOptions {
  return {
    parent,
    modal: true,
    show: false,
    width: workArea ? Math.min(SHEET_WIDTH, Math.floor(workArea.width * 0.9)) : SHEET_WIDTH,
    height: Math.min(sheetHeight(request, exactText), workArea ? Math.floor(workArea.height * 0.8) : 720),
    backgroundColor: PANEL[theme],
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: APPROVAL_SHEET_TITLE,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
      navigateOnDragDrop: false
    }
  };
}

type SheetWindow = Pick<BrowserWindow, 'once' | 'on' | 'destroy' | 'isDestroyed' | 'show' | 'loadURL'> & {
  webContents: Pick<BrowserWindow['webContents'], 'on' | 'setWindowOpenHandler'>;
};

/**
 * Open the sheet over `parent` and wait for the person. Closing the sheet, the
 * parent closing, a navigation away, or the timeout all count as cancel.
 */
export function showApprovalSheet(
  parent: BrowserWindow,
  view: ApprovalSheetView,
  createWindow: (options: BrowserWindowConstructorOptions) => SheetWindow,
  timeoutMs = APPROVAL_SHEET_TIMEOUT_MS
): Promise<ApprovalSheetOutcome> {
  const nonce = randomBytes(16).toString('base64');
  const sheet = createWindow(approvalSheetWindowOptions(parent, view.request, view));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ApprovalSheetOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parent.removeListener('closed', onParentClosed);
      // This disposable sandbox has no unload work. Native modal close can leave
      // the answered sheet alive while its title-update callback is running.
      if (!sheet.isDestroyed()) sheet.destroy();
      resolve(outcome);
    };
    const onParentClosed = () => finish({ kind: 'cancelled' });
    const timer = setTimeout(() => finish({ kind: 'cancelled' }), timeoutMs);
    parent.once('closed', onParentClosed);
    sheet.on('closed', () => finish({ kind: 'cancelled' }));
    sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    sheet.webContents.on('will-navigate', (event) => {
      event.preventDefault();
      finish({ kind: 'cancelled' });
    });
    // Read the page's answer directly. Native modal windows do not reliably
    // forward title updates on macOS. Keep the native window's title unchanged.
    sheet.webContents.on('page-title-updated', (event, title) => {
      event.preventDefault();
      const answer = sheetAnswer(title);
      if (answer) finish(answer);
    });
    sheet.once('ready-to-show', () => { if (!settled) sheet.show(); });
    const html = approvalSheetHtml(view, nonce);
    sheet.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}`).catch(() => finish({ kind: 'cancelled' }));
  });
}
