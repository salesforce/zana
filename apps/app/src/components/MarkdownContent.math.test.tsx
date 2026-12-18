import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownContent } from './MarkdownContent.js';

describe('MarkdownContent math', () => {
  it.each([
    '$50/month for compute and $5/month for PostgreSQL, plus OpenAI usage.',
    'From $1,200.50 to $2,000, plus $10.',
    'Each call costs $.50 or $1.',
    'The range is $5–$10.'
  ])('keeps prices and spaces intact in %s', (text) => {
    const html = renderToStaticMarkup(<MarkdownContent text={text} />);
    expect(html).toContain(`<p>${text}</p>`);
  });

  it('leaves the opening dollar of a following equation available to the parser', () => {
    const html = renderToStaticMarkup(<MarkdownContent text={'Pay $5 for $x$ items.'} />);
    expect(html).toContain('Pay $5 for <span class="katex">');
    expect(html).toContain('</span> items.');
  });

  it('keeps prices in separate table cells and renders math in the next cell', () => {
    const table = '| Base | Extra | Formula |\n| --- | --- | --- |\n| $50 | $5 | $2x$ |';
    const html = renderToStaticMarkup(<MarkdownContent text={table} />);
    expect(html).toContain('<td>$50</td>');
    expect(html).toContain('<td>$5</td>');
    expect(html).toContain('<td><span class="katex">');
  });

  it('keeps Markdown between prices and parses a following numeric equation', () => {
    const html = renderToStaticMarkup(
      <MarkdownContent text={'$50 for **compute** and $5 for storage. Solve $2x + 1 = 5$.'} />
    );
    expect(html).toContain('$50 for <strong>compute</strong> and $5 for storage. Solve <span class="katex">');
    expect(html.match(/class="katex"/g)).toHaveLength(1);
  });

  it('preserves inline math, escaped prices and literal code', () => {
    const html = renderToStaticMarkup(<MarkdownContent text={'$x^2$ costs \\$5. Example: `$5 and $10`'} />);
    expect(html).toContain('class="katex"');
    expect(html).toContain(' costs $5. Example: <code>$5 and $10</code>');
  });

  it('renders KaTeX for display math', () => {
    const html = renderToStaticMarkup(<MarkdownContent text={'$$a^2 + b^2 = c^2$$'} />);
    expect(html).toContain('class="katex"');
  });

  it('renders GFM tables and math without React key warnings', () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    };
    try {
      renderToStaticMarkup(
        <MarkdownContent
          text={[
            '| a | b |',
            '| --- | --- |',
            '| 1 | 2 |',
            '',
            'Inline $x^2$ and',
            '',
            '$$a^2 + b^2 = c^2$$'
          ].join('\n')}
        />
      );
    } finally {
      console.error = original;
    }
    expect(errors.filter((line) => line.includes('unique') && line.includes('key'))).toEqual([]);
  });
});
