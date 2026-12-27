import { describe, expect, it } from 'vitest';
import { approvalSheetHtml, approvalSheetWindowOptions, sheetHeight, visibleEscapes, type ApprovalSheetView } from './approval-sheet.js';

const request = { title: 'Send this text to your agent?', binding: { action: 'cli-agent.submit', target: 'cli-agent', targetLabel: 'CLI Agent prompt', subject: 'sha256:abc' } };
const sha = 'ab'.repeat(32);
const view = (text: string, extra: Partial<ApprovalSheetView['exactText'] & object> = {}): ApprovalSheetView => ({
  pluginName: 'Dictation', request, exactText: { text, sha256: sha, agentTitle: 'Claude', projectName: 'Zana', ...extra }
});

describe('visibleEscapes', () => {
  it('shows controls, bidi, zero-width, tags, separators and lone surrogates as U+ markers', () => {
    const out = visibleEscapes('a\u202Eb\u200Bc\u0000d\te\u2028f\u{E0041}g\uD800h\u00A0i j');
    for (const hex of ['202E', '200B', '0000', '0009', '2028', 'E0041', 'D800', '00A0']) expect(out).toContain(`<span class="esc">U+${hex}</span>`);
    expect(out).not.toMatch(/[\u202E\u200B\u0000\t\u2028\u{E0041}\u00A0]/u);
    expect(out).toContain('i j');
  });
  it('escapes markup and leaves plain unicode alone', () => {
    expect(visibleEscapes(`<b>"x"&'y' é😀`)).toBe('&lt;b&gt;&quot;x&quot;&amp;&#39;y&#39; é😀');
  });
});

describe('exact text sheet', () => {
  it('renders the full text, labels, Project wording, hash prefix and CSP', () => {
    const text = 'x'.repeat(2000);
    const html = approvalSheetHtml(view(text), 'N');
    expect(html).toContain(`<pre class="exact" tabindex="0" aria-label="Exact text to send">${text}</pre>`);
    expect(html).toContain('<dt>Project</dt><dd>Zana</dd>');
    expect(html).toContain('<dt>Agent</dt><dd>Claude</dd>');
    expect(html).toContain('<dt>Plugin</dt><dd>Dictation</dd>');
    expect(html).toContain('<dt>Length</dt><dd>2000 characters</dd>');
    expect(html).toContain(`sha256 ${sha.slice(0, 12)}`);
    expect(html).toContain(`title="${sha}"`);
    expect(html).not.toContain('Workspace');
    expect(html).toContain("default-src 'none'; style-src 'nonce-N'; script-src 'nonce-N'");
    expect(html.match(/<script/g)).toHaveLength(1);
  });
  it('escapes control and bidi characters and markup in text, labels and plugin name', () => {
    const html = approvalSheetHtml({ ...view('rm \u202E<script>alert(1)</script>\u0000', { agentTitle: '<i>\u202E', projectName: '\u200B"p"' }), pluginName: '\u202Eevil<b>' }, 'N');
    expect(html).not.toMatch(/[\u202E\u200B\u0000]/);
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('U+202E');
    expect(html).toContain('U+0000');
    expect(html).toContain('U+200B');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('evil&lt;b&gt;');
    expect(html.match(/<script/g)).toHaveLength(1);
  });
  it('omits the generic scope rows and uses a tall sheet that scrolls', () => {
    const html = approvalSheetHtml(view('hi'), 'N');
    expect(html).not.toContain('Technical details');
    expect(html).not.toContain('Applies to');
    expect(sheetHeight(request, view('hi').exactText)).toBe(620);
    expect(approvalSheetWindowOptions({} as never, request, view('hi')).height).toBe(620);
    expect(approvalSheetWindowOptions({} as never, request, { ...view('hi'), workArea: { width: 1000, height: 500 } }).height).toBe(400);
  });
});
