import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocContent, MarkdownContent } from './MarkdownContent.js';

describe('MarkdownContent thread extras', () => {
  it('turns single newlines into breaks for user messages only', () => {
    const withBreaks = renderToStaticMarkup(<MarkdownContent text={'hello\nworld'} breaks />);
    const withoutBreaks = renderToStaticMarkup(<MarkdownContent text={'hello\nworld'} />);
    expect(withBreaks).toContain('<br');
    expect(withoutBreaks).not.toContain('<br');
  });

  it('detects direction per thread block and preserves explicit table alignment', () => {
    const text = [
      '# כותרת', '', 'שלום, GitHub!', '', 'English paragraph.', '',
      '| כותרת | English |', '| - | :-: |', '| ערך | Value |'
    ].join('\n');
    const html = renderToStaticMarkup(<MarkdownContent text={text} threadId="t1" />);
    expect(html).toContain('<h1 dir="auto">כותרת</h1>');
    expect(html).toContain('<p dir="auto">שלום, GitHub!</p>');
    expect(html).toContain('<p dir="auto">English paragraph.</p>');
    expect(html).toContain('<th dir="auto">כותרת</th>');
    expect(html).toContain('<td dir="auto">ערך</td>');
    expect(html).toMatch(/<td(?=[^>]*dir="auto")(?=[^>]*style="text-align:center")[^>]*>Value<\/td>/);
    expect(renderToStaticMarkup(<DocContent path="guide.md" content={text} threadId="t1" />)).not.toContain('dir="auto"');
    expect(renderToStaticMarkup(<MarkdownContent text={text} />)).not.toContain('dir="auto"');
  });

  it('shares the first block direction with a quote or loose list item', () => {
    const text = [
      '> 3. סעיף ראשון', '>', '>    English continuation.', '>',
      '>    ```js', '>    // הערה', '>    ```', '>',
      '> 4. English item.'
    ].join('\n');
    const html = renderToStaticMarkup(<MarkdownContent text={text} threadId="t1" />);
    expect(html).toMatch(/<blockquote dir="auto">\s*<ol start="3">\s*<li data-task-start="[^"]+">\s*<p>סעיף ראשון<\/p>/);
    expect(html).toContain('<p dir="auto">English continuation.</p>');
    expect(html).toContain('<pre dir="ltr">');
    expect(html).toMatch(/<li dir="auto" data-task-start="[^"]+">\s*<p>English item\.<\/p>/);
  });

  it('uses the first prose block to set quote direction even if code comes first', () => {
    const text = '> ```js\n> const count = 1;\n> ```\n>\n> שלום!';
    const html = renderToStaticMarkup(<MarkdownContent text={text} threadId="t1" />);
    expect(html).toMatch(/<blockquote dir="auto">[\s\S]*<pre dir="ltr">[\s\S]*<p>שלום!<\/p>/);
  });

  it('renders assistant thread mentions as pills instead of external links', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text="Ping @thread:thr_child" threadMentions />
    );
    expect(html).toContain('thread-mention-pill');
    expect(html).toContain('@thread:thr_child');
    expect(html).not.toContain('target="_blank"');
  });

  it('renders markdown data-URL images instead of stripping them', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text={'![shot](data:image/png;base64,iVBORw0KGgo=)'} />
    );
    expect(html).toContain('inbox-md-img');
    expect(html).toContain('inbox-md-img-open');
    expect(html).toContain('aria-label="View shot"');
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(html).not.toContain('javascript:');
  });

  it('leaves images inert when exporting', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent exportable text={'![shot](https://example.com/a.png)'} />
    );
    expect(html).toContain('inbox-md-img');
    expect(html).not.toContain('inbox-md-img-open');
  });

  it('keeps local file markdown links in-app', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text="See [readme](file:///workspace/README.md)" threadId="t1" />
    );
    expect(html).toContain('file:///workspace/README.md');
    expect(html).not.toContain('target="_blank"');
    expect(html).not.toContain('node=');
  });

  it('turns Windows file URLs into in-app preview links', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text="[guide](file:///D:/Dev/code/zana/docs/guide.md)" threadId="t1" />
    );
    expect(html).toContain('inbox-md-file-link');
    expect(html).toContain('Preview guide.md');
    expect(html).not.toContain('target="_blank"');
  });

  it('does not spread Markdown syntax nodes onto DOM elements', () => {
    const html = renderToStaticMarkup(<MarkdownContent text={'[Link](https://example.com)\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```\ntext\n```'} />);
    expect(html).not.toContain('node=');
    expect(html).not.toContain('[object Object]');
  });

  it('renders mdx through the markdown pipeline', () => {
    const html = renderToStaticMarkup(
      <DocContent path="notes/intro.mdx" content="# Hello\n\n**there**" />
    );
    expect(html).toContain('inbox-md');
    expect(html).toContain('<h1');
    expect(html).toContain('<strong>');
    expect(html).not.toContain('**there**');
  });

  it('turns inline file chips into preview buttons when a thread is open', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent
        text="Wrote `student-to-software-engineer.md` with the 5 steps."
        threadId="t1"
        filePathHints={['docs/student-to-software-engineer.md']}
      />
    );
    expect(html).toContain('inbox-md-file-chip');
    expect(html).toContain('aria-label="Preview student-to-software-engineer.md"');
    expect(html).toContain('title="docs/student-to-software-engineer.md"');
    expect(html).toContain('student-to-software-engineer.md');
  });

  it('passes normalized inline code paths to the preview link', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text={'Preview ` **guide.md** `'} threadId="t1" />
    );
    expect(html).toContain('aria-label="Preview guide.md"');
    expect(html).toContain('>**guide.md**</button>');
  });

  it('leaves inline file chips inert without a thread, when exporting, or when not a path', () => {
    const inert = renderToStaticMarkup(
      <MarkdownContent text="Wrote `student-to-software-engineer.md` with the 5 steps." />
    );
    expect(inert).toContain('<code>');
    expect(inert).not.toContain('inbox-md-file-chip');

    const exported = renderToStaticMarkup(
      <MarkdownContent
        exportable
        text="Wrote `student-to-software-engineer.md` with the 5 steps."
        threadId="t1"
      />
    );
    expect(exported).not.toContain('inbox-md-file-chip');

    const notAFile = renderToStaticMarkup(
      <MarkdownContent text="Use `true` and `pnpm test`." threadId="t1" />
    );
    expect(notAFile).not.toContain('inbox-md-file-chip');
    expect(notAFile).toContain('<code>');
  });

  it('does not turn fenced code into file chips', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text={'```md\nstudent-to-software-engineer.md\n```'} threadId="t1" />
    );
    expect(html).not.toContain('inbox-md-file-chip');
  });

  it('highlights fenced code through the LRU highlight path', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text={'```ts\nconst x = 1;\n```'} />
    );
    expect(html).toContain('hljs');
    expect(html).toContain('language-ts');
    expect(html).toContain('hljs-');
  });

  it('styles clickable file chips like gold inline code', () => {
    const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    expect(css).toContain('.inbox-md .inbox-md-file-chip');
    expect(css).toContain('cursor: pointer');
  });

  it('passes Cmd/Ctrl-click on http(s) links through to handleHttpLinkClick', () => {
    const source = readFileSync(new URL('./MarkdownContent.tsx', import.meta.url), 'utf8');
    expect(source).toContain('handleHttpLinkClick(href, { event, ownerId: threadId })');
    expect(source).not.toContain('event.metaKey || event.ctrlKey || event.shiftKey || event.altKey');
  });
});
