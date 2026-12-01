import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PersonaEditor } from '../PersonaEditor.js';

// Squad seat hint for Cursor profiles (#804, R18): only the unrestricted profile can run unattended.
const edit = (baseProfile?: 'cursor' | 'cursor-resume' | 'cursor-yolo' | 'claude') =>
  renderToStaticMarkup(
    <PersonaEditor persona={{ id: 'p', name: 'P', source: 'user', ...(baseProfile ? { baseProfile } : {}) }} mode="edit" onClose={() => {}} />
  );

describe('PersonaEditor Cursor Squad seat hint', () => {
  it('warns for the profiles that prompt for every tool call', () => {
    for (const profile of ['cursor', 'cursor-resume'] as const) {
      const html = edit(profile);
      expect(html, profile).toContain('data-testid="persona-cursor-seat-hint"');
      expect(html, profile).toContain('Cannot run as a Squad seat');
      expect(html, profile).not.toMatch(/Workspace/);
    }
  });

  it('is absent for the unrestricted Cursor profile, other harnesses and neutral personas', () => {
    expect(edit('cursor-yolo')).not.toContain('persona-cursor-seat-hint');
    expect(edit('claude')).not.toContain('persona-cursor-seat-hint');
    expect(edit()).not.toContain('persona-cursor-seat-hint');
  });
});
