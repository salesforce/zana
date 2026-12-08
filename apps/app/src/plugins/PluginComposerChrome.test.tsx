import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PluginComposerChrome } from './PluginComposerChrome.js';
import { getActiveComposerApi } from './plugin-composer-api.js';

function render(scope: Parameters<typeof PluginComposerChrome>[0]['scope'], allowCreatePlugin?: boolean) {
  return renderToStaticMarkup(
    <PluginComposerChrome
      scope={scope}
      text=""
      setText={() => undefined}
      focus={() => undefined}
      allowCreatePlugin={allowCreatePlugin}
    >
      <span>composer</span>
    </PluginComposerChrome>
  );
}

describe('PluginComposerChrome create-plugin action', () => {
  it('exposes structured prompt replacement only when the host composer supports it', () => {
    const replacePrompt = vi.fn();
    renderToStaticMarkup(<PluginComposerChrome
      scope={{ kind: 'thread', threadId: 't1' }} text="" setText={() => undefined}
      focus={() => undefined} replacePrompt={replacePrompt}
    ><span>composer</span></PluginComposerChrome>);
    const input = [{ type: 'localImage' as const, path: '/tmp/restored.png' }];
    getActiveComposerApi()!.experimental_replacePrompt!(input);
    expect(replacePrompt).toHaveBeenCalledWith(input);
    render({ kind: 'thread', threadId: 't1' });
    expect(getActiveComposerApi()!.experimental_replacePrompt).toBeUndefined();
  });

  it('labels the new-thread action Create plugin', () => {
    const html = render({ kind: 'new-thread', projectId: null }, true);
    expect(html).toContain('data-testid="composer-create-plugin"');
    expect(html).toContain('Create plugin');
    expect(html).not.toMatch(/>Plugin</);
  });

  it('keeps Create plugin on the new-thread CLI composer as well as Modern', () => {
    const html = render({ kind: 'new-thread', projectId: 'proj-1' }, true);
    expect(html).toContain('data-testid="composer-create-plugin"');
    expect(html).toContain('Create plugin');
  });

  it('keeps Create plugin on the CLI Agent composer scope', () => {
    const html = render({ kind: 'cli-agent', projectId: 'proj-1' }, true);
    expect(html).toContain('data-testid="composer-create-plugin"');
    expect(html).toContain('Create plugin');
  });

  it('hides Create plugin by default while installs are restricted (issue #1053)', () => {
    for (const scope of [{ kind: 'new-thread', projectId: 'p' }, { kind: 'cli-agent', projectId: 'p' }] as const) {
      expect(render(scope)).not.toContain('composer-create-plugin');
    }
  });

  it('drops the action when the host composer turns it off', () => {
    const html = renderToStaticMarkup(
      <PluginComposerChrome scope={{ kind: 'new-thread', projectId: 'proj-1' }} text="" setText={() => undefined}
        focus={() => undefined} allowCreatePlugin={false}
      ><span>composer</span></PluginComposerChrome>
    );
    expect(html).not.toContain('composer-create-plugin');
  });

  it('hides the action on an existing thread', () => {
    const html = render({ kind: 'thread', threadId: 't1' });
    expect(html).not.toContain('composer-create-plugin');
    expect(html).not.toContain('Create plugin');
    expect(html).not.toContain('plugin-composer-actions');
  });
});

describe('plugin composer banners', () => {
  it('stamps the thread id onto the host banner wrapper', () => {
    const source = readFileSync(new URL('./PluginComposerChrome.tsx', import.meta.url), 'utf8');
    expect(source).toContain('data-composer-thread');
    expect(source).toContain('data-composer-scope');
  });
  it('collapses empty host chrome so a null plugin banner is not a blank card', () => {
    const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.plugin-composer-banner:empty\s*\{[^}]*display:\s*none/);
  });
});
