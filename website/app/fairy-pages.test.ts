// @vitest-environment happy-dom
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('next/link', () => ({
  default: ({ children, ...props }: ComponentProps<'a'>) =>
    createElement('a', props, children)
}));
const route = vi.hoisted(() => ({ path: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.path }));
import Home from './page';
import WhyZana, { metadata as whyMetadata } from './why-zana/page';
import sitemap from './sitemap';
import Features from './features/page';
import Plugins from './extensions/page';
import Architecture from './docs/architecture/page';
import { Nav, Footer } from './components/Nav';

beforeEach(() => {
  route.path = '/';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: null }) }));
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value)
  });
  document.documentElement.setAttribute('data-theme', 'dark');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Fairy page journeys', () => {
  it('keeps architecture detail in documentation with the full diagram and source', () => {
    const markup = renderToStaticMarkup(createElement(Architecture));
    expect(markup).toContain('Threads use signed host commands. CLI Agents retain the desktop launch');
    expect(markup).toContain('/artwork/zana-architecture.svg');
    expect(markup).toContain('https://github.com/salesforce/zana');
    expect(markup).toContain('Back to documentation');
  });
  it('provides a complete product story and working destinations without JavaScript', () => {
    const markup = renderToStaticMarkup(createElement(Home));
    const dom = new DOMParser().parseFromString(markup, 'text/html');
    expect(dom.querySelectorAll('h1')).toHaveLength(1);
    expect(dom.querySelector('h1')?.textContent).toContain('All together.');
    for (const id of [
      'hero-heading',
      'demo',
      'plugins-heading',
      'final-cta-heading'
    ])
      expect(dom.getElementById(id)).not.toBeNull();
    for (const href of [
      '/download/',
      '/why-zana/',
      '#demo',
      '/features/',
      '/walkthrough/',
      '/marketplace/',
      '/extensions/getting-started/',
      '/docs/getting-started/'
    ])
      expect(dom.querySelector(`a[href="${href}"]`)).not.toBeNull();
    for (const id of ['inbox-heading', 'library-heading', 'architecture-heading', 'workflow-heading'])
      expect(dom.getElementById(id)).toBeNull();
    expect(dom.querySelectorAll('a[href="#demo"]')).toHaveLength(1);
    expect(dom.querySelector('video[aria-label="A 90-second tour of Zana"]')?.getAttribute('poster'))
      .toBe('/media/zana-tour-poster.jpg');
    const animation = dom.querySelector('[aria-label="Example project workflow"]');
    expect(animation?.querySelector('img[aria-hidden="false"]')?.getAttribute('src'))
      .toContain('workflow-atlas-ask.webp');
    expect(Array.from(animation?.querySelectorAll('button') ?? [], button => button.textContent)).toEqual(['Pause']);
    const squad = dom.querySelector('#squad-flow');
    expect(animation?.nextElementSibling).toBe(squad);
    expect(squad?.textContent).toContain('See a Squad at work.');
    expect(squad?.nextElementSibling?.textContent).toBe('Watch the full tour');
    expect(markup).toContain('San Francisco');
    expect(markup).toContain('Sample data');
    expect(markup).not.toContain('ZccPluginApi');
    expect(markup).not.toContain('definePluginApp');
    const metadata = JSON.parse(
      dom.querySelector('script[type="application/ld+json"]')!.textContent!
    );
    expect(metadata.operatingSystem).toBe('macOS, Windows');
    expect(metadata.offers.price).toBe('0');
  });
  it('shows how the three agents, plugins and shared files fit together without client scripts', () => {
    const markup = renderToStaticMarkup(createElement(WhyZana));
    const dom = new DOMParser().parseFromString(markup, 'text/html');
    expect(dom.querySelectorAll('h1')).toHaveLength(1);
    expect(Array.from(dom.querySelectorAll('figure li strong'), el => el.textContent))
      .toEqual(['Codex', 'Claude Code', 'Cursor']);
    expect(dom.querySelector('figcaption')?.textContent).toContain('Example');
    expect(dom.querySelector('h1')?.textContent).toContain('Choose your agent.');
    const hero = dom.querySelector('header')?.textContent;
    expect(hero).toContain('agentic platform anyone can build on');
    expect(hero).toContain('without rebuilding the integrations');
    expect(hero).toContain('Claude Code, Codex, and Cursor in parallel');
    expect(hero).toContain('supported harnesses and models');
    expect(whyMetadata.description).toContain('Reuse existing integrations');
    expect(dom.querySelector('figure')?.textContent).toContain('Your bot flags a customer email');
    expect(dom.querySelector('figure summary')?.textContent).toContain('dark-mode.png');
    expect(dom.body.textContent).toContain('Gmail, Slack, or your calendar');
    expect(dom.querySelector('section details p')?.textContent).toContain('first customer call');
    expect(dom.querySelector('details p')?.textContent).toContain('Maya');
    expect(dom.getElementById('plugins-heading')?.textContent).toContain('Share it with your team');
    expect(dom.querySelector('section')?.id).toBe('plugins');
    const plugins = dom.getElementById('plugins')?.textContent;
    expect(plugins).toContain('Reuse those connections in Zana');
    expect(plugins).toContain('ask Codex');
    expect(plugins).toContain('ask Claude Code');
    expect(dom.querySelector('a[href="https://claude.com/changelog/claude-code-mods"]')?.textContent)
      .toBe('Claude Code mods');
    expect(dom.body.textContent).toContain('keep separate permissions');
    const roadmap = dom.querySelector('aside[aria-labelledby="roadmap-label"]');
    expect(roadmap?.querySelector('#roadmap-label')?.textContent).toBe('On the roadmap');
    expect(roadmap?.querySelector('h2')?.textContent).toBe('AI becomes a team sport.');
    const cards = Array.from(roadmap!.querySelectorAll('article'));
    expect(cards.map(card => card.querySelector('h3')?.textContent)).toEqual([
      'Shareable Views', 'Shared Remote Workers', 'Team Bots', 'Multiplayer Threads', 'Shared Memory'
    ]);
    for (const card of cards) {
      expect(card.querySelector('figure')?.getAttribute('aria-label')).toBeTruthy();
      expect(card.querySelector('button, script')).toBeNull();
    }
    expect(roadmap?.textContent).toContain('same sidebar layout, panels, and plugins');
    const sharedView = roadmap?.querySelector('figure');
    expect(sharedView?.querySelector('figcaption')?.textContent).toBe('Engineering View');
    expect(Array.from(sharedView!.querySelectorAll('div'), el => el.textContent))
      .toEqual(['Maya', 'You', 'Sam']);
    expect(sharedView?.querySelectorAll('svg')).toHaveLength(3);
    expect(cards[1].textContent).toContain('Share a remote worker');
    expect(cards[1].querySelector('figure')?.textContent).toContain('Maya · Test contrast');
    expect(cards[2].querySelector('figure')?.textContent).toContain('Maya reviews');
    expect(Array.from(cards[3].querySelectorAll('figure b'), el => el.textContent))
      .toEqual(['You', 'Maya', 'Sam']);
    expect(cards[4].querySelector('figcaption')?.textContent).toContain('brighter links');
    expect(Array.from(cards[4].querySelectorAll('span'), el => el.textContent))
      .toEqual(['Codex', 'Claude Code', 'Cursor']);
    for (const href of ['/download/', '/walkthrough/', '/extensions/getting-started/',
      '/docs/shared-projects/', '/docs/getting-started/']) {
      expect(dom.querySelector(`a[href="${href}"]`)).not.toBeNull();
    }
    expect(whyMetadata.alternates?.canonical).toBe('/why-zana/');
    expect(sitemap().some(entry => entry.url.endsWith('/why-zana/'))).toBe(true);
  });
  it('offers separate paths to find and build plugins with an explicit trust explanation', () => {
    const markup = renderToStaticMarkup(createElement(Plugins));
    const dom = new DOMParser().parseFromString(markup, 'text/html');
    expect(dom.querySelector('a[href="/marketplace/"]')?.textContent).toContain(
      'Find a plugin'
    );
    expect(
      dom.querySelector('a[href="/extensions/getting-started/"]')?.textContent
    ).toContain('Build a plugin');
    expect(markup).toContain('Server code runs with full trust.');
    expect(
      dom.querySelector('a[href="/artwork/zana-plugins.svg"]')
    ).not.toBeNull();
    expect(dom.querySelector('#plugin-guide')).not.toBeNull();
  });
  it('preserves deep links to every product feature with audience-facing copy', () => {
    const markup = renderToStaticMarkup(createElement(Features));
    const dom = new DOMParser().parseFromString(markup, 'text/html');
    for (const id of [
      'tour-features',
      'kanban',
      'thread',
      'cli',
      'inbox',
      'plugins',
      'library',
      'remote'
    ])
      expect(dom.getElementById(id)).not.toBeNull();
    expect(markup).not.toContain('fake UI');
    expect(markup).toContain('A clear view of the work.');
  });
});

describe('shared navigation', () => {
  it.each(['/connect', '/connect/'])('gives %s the shared site header without the marketing footer', async (path) => {
    route.path = path;
    render(createElement(Nav));
    render(createElement(Footer));
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zana home' }).getAttribute('href')).toBe('/');
    expect((await screen.findByRole('link', { name: 'Log in' })).getAttribute('href')).toContain('/api/auth/github/login/');
    for (const name of ['Product', 'Plugins', 'Docs', 'Download']) expect(screen.getByRole('link', { name })).toBeTruthy();
    expect(document.querySelector('.brand-descriptor')?.textContent).toBe('Command Center');
    expect(document.querySelector('.nav-connect')).toBeNull();
    expect(screen.queryByRole('contentinfo')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Switch to light theme' })[0]);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
  it.each([
    ['/', 'Product'],
    ['/features/', 'Product'],
    ['/why-zana/', 'Why'],
    ['/walkthrough/', 'Walkthrough'],
    ['/media-press/', 'Media & Press'],
    ['/extensions/', 'Plugins'],
    ['/marketplace/', 'Plugins'],
    ['/dashboard/', 'Plugins'],
    ['/docs/using-zana/', 'Docs']
  ])('marks the parent destination for %s', async (path, label) => {
    route.path = path;
    render(createElement(Nav, { starCount: 1250 }));
    const current = document.querySelectorAll('a[aria-current="page"]');
    expect(Array.from(current, link => link.textContent)).toEqual([label]);
    expect(screen.getByRole('link', { name: 'Why' }).getAttribute('href')).toBe('/why-zana/');
    expect(screen.getByLabelText(/Star on GitHub/)).toBeTruthy();
    const login = await screen.findByRole('link', { name: 'Log in' });
    expect(login.getAttribute('href')).toBe('/connect/');
    expect(login.previousElementSibling?.textContent).toBe('Download');
  });
  it('opens the mobile links, closes on navigation, and persists theme changes', async () => {
    const { rerender } = render(createElement(Nav));
    await screen.findByRole('link', { name: 'Log in' });
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(document.getElementById('mobile-menu')).not.toBeNull();
    const mobileLogin = document.querySelector('#mobile-menu a[href="/connect/"]');
    expect(document.querySelector('#mobile-menu a[href="/walkthrough/"]')?.textContent).toBe('Walkthrough');
    expect(document.querySelector('#mobile-menu a[href="/media-press/"]')?.textContent).toBe('Media & Press');
    expect(mobileLogin?.textContent).toBe('Log in');
    expect(mobileLogin?.previousElementSibling?.textContent).toBe('Download');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Switch to light theme' })[0]
    );
    expect(localStorage.getItem('zcc-theme')).toBe('light');
    expect(
      screen.getAllByRole('button', { name: 'Switch to dark theme' })
    ).toHaveLength(2);
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Switch to dark theme' })[1]
    );
    expect(localStorage.getItem('zcc-theme')).toBe('dark');
    route.path = '/why-zana/';
    rerender(createElement(Nav));
    expect(document.getElementById('mobile-menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const why = document.querySelector('#mobile-menu a[aria-current="page"]')!;
    expect(why.textContent).toBe('Why');
    expect(why.getAttribute('href')).toBe('/why-zana/');
    fireEvent.click(why);
    expect(document.getElementById('mobile-menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(document.getElementById('mobile-menu')).toBeNull();
  });
  it('can switch theme when browser storage is unavailable', () => {
    document.documentElement.removeAttribute('data-theme');
    render(createElement(Nav));
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Switch to light theme' })[0]
    );
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
  it('keeps publishing, marketplace and source links discoverable in the footer', () => {
    render(createElement(Footer));
    expect(screen.getByRole('link', { name: 'Why Zana?' }).getAttribute('href')).toBe('/why-zana/');
    expect(screen.getByRole('link', { name: 'Walkthrough' }).getAttribute('href')).toBe('/walkthrough/');
    expect(screen.getByRole('link', { name: 'Media & Press' }).getAttribute('href')).toBe('/media-press/');
    expect(
      screen.getByRole('link', { name: 'Publish' }).getAttribute('href')
    ).toBe('/dashboard/');
    expect(
      screen.getByRole('link', { name: 'Marketplace' }).getAttribute('href')
    ).toBe('/marketplace/');
    expect(
      screen.getByRole('link', { name: 'Source' }).getAttribute('href')
    ).toBe('https://github.com/salesforce/zana');
  });
});
