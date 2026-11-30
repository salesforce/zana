// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import MediaPressPage, { metadata } from './page';
import { PresentationPlayer } from './PresentationPlayer';
import sitemap from '../sitemap';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});
const publicDir = join(__dirname, '../../public');

describe('Media & Press', () => {
  it('shows the dark cover until requested, then loads and focuses the presentation', () => {
    render(createElement(PresentationPlayer));
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play the Zana presentation' }));
    const frame = screen.getByTitle('Zana — One workspace for every AI agent — presentation');
    expect(frame.getAttribute('src')).toBe('/media/presentations/zana.html#1');
    expect(frame.hasAttribute('allowfullscreen')).toBe(true);
    const focus = vi.spyOn(frame, 'focus');
    fireEvent.load(frame);
    expect(focus).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('plays the website edition and keeps the slide when the site changes theme', async () => {
    document.documentElement.dataset.theme = 'light';
    render(createElement(PresentationPlayer));
    fireEvent.click(screen.getByRole('button', { name: 'Play the Zana presentation' }));
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe('/media/presentations/zana-light.html#1');
    const focus = vi.spyOn(frame, 'focus');
    fireEvent.load(frame);
    frame.contentWindow!.location.hash = '#8';
    const launch = document.querySelector<HTMLAnchorElement>('a[href$="zana-light.html#1"]')!;
    launch.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(launch);
    expect(launch.hash).toBe('#8');

    document.documentElement.dataset.theme = 'dark';
    await waitFor(() => expect(frame.getAttribute('src')).toBe('/media/presentations/zana.html#8'));
    fireEvent.load(frame);
    expect(focus).toHaveBeenCalledOnce();

    document.documentElement.dataset.theme = 'light';
    await waitFor(() => expect(frame.getAttribute('src')).toBe('/media/presentations/zana-light.html#8'));
  });

  it('keeps the presentation, offline downloads, brand asset and product journeys available without JavaScript', () => {
    const markup = renderToStaticMarkup(createElement(MediaPressPage));
    const doc = new DOMParser().parseFromString(markup, 'text/html');
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    expect(doc.querySelector('h1')?.textContent).toBe('Media & Press');
    expect(doc.querySelector('article[aria-labelledby="presentation-heading"] h2')?.textContent).toBe('One workspace for every AI agent.');
    expect(doc.querySelector('article[aria-labelledby="presentation-heading"]')?.textContent).toContain('17 slides');
    const launch = doc.querySelector('a[href$="zana.html#1"]');
    expect(launch?.textContent).toContain('Open presentation');
    expect(launch?.getAttribute('rel')).toContain('noopener');
    expect(doc.querySelector('a[href$="zana-light.html#1"]')?.textContent).toContain('Open presentation');
    const downloads = [...doc.querySelectorAll('a[download]')];
    expect(downloads.map(link => link.getAttribute('href'))).toEqual([
      '/media/presentations/zana.pdf', '/media/presentations/zana-light.pdf',
      '/media/presentations/zana.html', '/media/presentations/zana-light.html', '/zana-mark.svg'
    ]);
    for (const link of downloads) expect(existsSync(join(publicDir, link.getAttribute('href')!))).toBe(true);
    expect(doc.querySelector('a[href="/docs/getting-started/"]')).toBeTruthy();
    expect(doc.querySelector('a[href="https://github.com/salesforce/zana"]')).toBeTruthy();
    expect(metadata.alternates?.canonical).toBe('/media-press/');
    expect(metadata.openGraph?.url).toBe('/media-press/');
    expect(sitemap().some(entry => entry.url.endsWith('/media-press/'))).toBe(true);
  });

  it('keeps the light edition in sync with every slide and interaction in the dark edition', () => {
    const deckDir = join(publicDir, 'media/presentations');
    const dark = readFileSync(join(deckDir, 'zana.html'), 'utf8');
    const theme = readFileSync(join(__dirname, '../../scripts/presentation/light.css'), 'utf8');
    const expected = dark.replace('</head>', () => '<style id="light-edition">\n' + theme + '</style>\n</head>');
    expect(readFileSync(join(deckDir, 'zana-light.html'), 'utf8') === expected).toBe(true);
    expect(readFileSync(join(deckDir, 'zana-light.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
    expect(readFileSync(join(deckDir, 'zana-light-cover.webp')).subarray(8, 12).toString()).toBe('WEBP');
  });

  it('ships 17 HTML slides and embedded imagery for offline use, plus a real PDF', () => {
    const html = readFileSync(join(publicDir, 'media/presentations/zana.html'), 'utf8');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const slides = [...doc.querySelectorAll('section.slide')];
    expect(slides).toHaveLength(17);
    expect(slides[2].querySelector('h2')?.textContent).toBe('From a brief to a Lisbon itinerary.');
    expect([...slides[2].querySelectorAll('figcaption')].map(el => el.textContent)).toEqual(['The first preview', 'After the follow-up']);
    expect(slides[16].querySelector('h2')?.textContent).toBe('Try Zana on a project you already have.');
    expect([...slides[16].querySelectorAll('nav a')].map(el => el.getAttribute('href'))).toEqual([
      'https://zana-ide.com/download/', 'https://zana-ide.com/docs/getting-started/'
    ]);
    expect(doc.querySelector('h1')?.textContent).toBe('Oneworkspacefor everyAI agent.');
    const comparison = slides[13].querySelector('table')!;
    expect([...comparison.querySelectorAll('thead th')].map(cell => cell.firstElementChild?.textContent?.trim() || cell.textContent?.trim())).toEqual([
      'Capability', 'AI Expert Suite', 'OpenAI Codex', 'Claude Code', 'Zana'
    ]);
    const capabilities = [...comparison.querySelectorAll('th[scope="row"]')].map(cell => cell.textContent);
    expect(capabilities).toHaveLength(7);
    expect(capabilities.slice(0, 2)).toEqual([
      'Run multiple agent harnesses', 'Add workspace panels and agent tools with plugins'
    ]);
    expect(capabilities).not.toContain('Run an open-source client');
    const selfBuild = comparison.querySelector('tbody[aria-labelledby="self-build-heading"]')!;
    expect(selfBuild.querySelector('#self-build-heading[scope="rowgroup"]')?.textContent).toBe('Customisable & Self-Build');
    expect(selfBuild.querySelector('th[scope="row"]')?.textContent).toBe('Build a panel in the app and edit it across harnesses');
    expect([...selfBuild.querySelectorAll('.rating')].map(cell => cell.textContent)).toEqual([
      '–Not supported', '–Not supported', '–Not supported', '✓Supported'
    ]);
    for (const header of comparison.querySelectorAll('th[scope="row"]')) {
      const row = header.closest('tr')!;
      expect(row.querySelectorAll('td')).toHaveLength(4);
      expect(row.querySelectorAll('.rating')).toHaveLength(4);
      expect(row.querySelectorAll('.reason')).toHaveLength(4);
    }
    for (const img of doc.querySelectorAll('img')) expect(img.getAttribute('src')).toMatch(/^data:image\//);
    expect(doc.querySelector('button[aria-label="Next slide"]')).toBeTruthy();
    expect(doc.querySelector('button[aria-label="Previous slide"]')).toBeTruthy();
    expect(html).toContain("['ArrowRight','PageDown',' ','Enter']");
    expect(readFileSync(join(publicDir, 'media/presentations/zana.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('supports the Squad demo and the Bots follow-up without advancing the offline deck', async () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    try {
      const deck = frame.contentDocument!;
      // JSDOM's about:blank iframe cannot replace its hash against the parent's base URL.
      const hash = vi.spyOn(frame.contentWindow!.history, 'replaceState').mockImplementation(() => {});
      frame.contentWindow!.matchMedia = vi.fn().mockReturnValue({
        matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn()
      });
      deck.open();
      deck.write(readFileSync(join(publicDir, 'media/presentations/zana.html'), 'utf8'));
      deck.close();
      const slide = deck.querySelector<HTMLElement>('#squad-slide')!;
      const next = () => fireEvent.keyDown(deck.body, { key: 'ArrowRight' });
      for (let i = 0; i < 6; i++) next();

      const demo = within(slide);
      const researcher = await demo.findByRole('button', { name: /Travel researcher/ });
      expect(demo.getByRole('button', { name: 'Play', exact: true })).toBeTruthy();
      expect(fireEvent.keyDown(researcher, { key: 'Enter' })).toBe(true);
      fireEvent.click(researcher);
      expect(await demo.findByText(/Curates a two-day Lisbon guide/)).toBeTruthy();
      expect(slide.classList.contains('on')).toBe(true);

      next();
      expect(deck.querySelector('#squad-demo')!.childElementCount).toBe(0);
      expect(hash).toHaveBeenLastCalledWith(null, '', '#8');
      const botSlide = deck.querySelector<HTMLElement>('section.slide.on')!;
      expect(within(botSlide).getByText('Release Scout', { selector: 'h3' })).toBeTruthy();
      const followup = botSlide.querySelector('details')!;
      const summary = followup.querySelector('summary')!;
      expect(followup.open).toBe(false);
      expect(fireEvent.keyDown(summary, { key: 'Enter' })).toBe(true);
      fireEvent.click(summary);
      expect(followup.open).toBe(true);
      expect(hash).toHaveBeenLastCalledWith(null, '', '#8');
      fireEvent.keyDown(deck.body, { key: 'ArrowLeft' });
      expect(await demo.findByRole('button', { name: /Orchestrator.*Planning/ })).toBeTruthy();
    } finally {
      frame.remove();
    }
  });
});
