import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('ComposerPromptField', () => {
  it('owns the shared editor chrome without launch or thread create', () => {
    const ui = readFileSync(new URL('./ComposerPromptField.tsx', import.meta.url), 'utf8');
    const field = readFileSync(new URL('./use-composer-prompt-field.ts', import.meta.url), 'utf8');
    expect(ui).toContain('ComposerImageThumbs');
    expect(ui).toContain('onOpen');
    expect(ui).toContain('ThreadImageLightbox');
    expect(ui).toContain('mergeLightboxItems');
    expect(ui).toContain('ComposerTypeaheadMenu');
    expect(ui).toContain('Make prompt box larger');
    expect(ui).toContain('EditorContent');
    expect(ui).not.toContain('createTerminal');
    expect(ui).not.toContain('product.threads.create');
    expect(field).toContain('useComposerCatalog');
    const catalog = readFileSync(new URL('./use-composer-catalog.ts', import.meta.url), 'utf8');
    expect(catalog).toContain("kind === 'cli'");
    expect(catalog).toContain('filterCliComposerCommands');
    expect(catalog).toContain("kind === 'thread' && remote?.scope === scope");
    expect(catalog).toContain('product.threads.commands');
    expect(field).not.toContain('createTerminal');
    expect(field).not.toContain('product.threads.create');
    expect(field).not.toContain('ComposerModePicker');
    expect(field).toContain('Parameters<ComposerKeyInterceptor>[0]');
    expect(field).toContain('interceptKeyDownRef.current?.(event)');
  });
});
