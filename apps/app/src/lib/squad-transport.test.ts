import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MODERN_SQUAD_THREAD_ORIGIN,
  agentSessionTransport,
  MODERN_SQUAD_MEMBER_LABEL,
  isModernSquadThread,
  modernSquadDescription,
  squadTransport,
  squadTransportClass,
  squadTransportKind,
  withModernSquadLabel
} from './squad-transport.js';

describe('squad transport helpers', () => {
  it('defaults absent or unknown transports to CLI', () => {
    expect(squadTransport(undefined)).toBe('CLI');
    expect(squadTransport(null)).toBe('CLI');
    expect(squadTransport({})).toBe('CLI');
    expect(squadTransport({ transport: 'CLI' })).toBe('CLI');
    expect(squadTransport({ transport: 'MODERN' })).toBe('MODERN');
  });

  it('maps transport to the fleet kind pill and dotted modifier', () => {
    expect(squadTransportKind('CLI')).toBe('agent');
    expect(squadTransportKind('MODERN')).toBe('thread');
    expect(squadTransportClass('CLI')).toBe('');
    expect(squadTransportClass('MODERN')).toBe('is-modern');
  });

  it('recognizes Modern squad member threads only by the host-reserved origin', () => {
    expect(isModernSquadThread({ originPluginId: MODERN_SQUAD_THREAD_ORIGIN })).toBe(true);
    expect(isModernSquadThread({ originPluginId: 'side-chat' })).toBe(false);
    expect(isModernSquadThread({ originPluginId: null })).toBe(false);
    expect(isModernSquadThread({})).toBe(false);
  });

  it('shares one origin constant with the server instead of mirrored literals', () => {
    expect(MODERN_SQUAD_THREAD_ORIGIN).toBe('host-modern-squad');
    for (const path of [
      '../../../server/src/services/threads/squad-member-runtime.ts',
      '../../../server/src/services/threads/conversation-create.ts',
      '../../../server/src/plugins/plugin-api.ts',
      './squad-transport.ts'
    ]) {
      const source = readFileSync(new URL(path, import.meta.url), 'utf8');
      expect(source, path).toContain("from '@zana-ai/zcc-domain/squad-origin'");
      expect(source, path).not.toContain(`'${MODERN_SQUAD_THREAD_ORIGIN}'`);
      expect(source, path).not.toContain(`'.${MODERN_SQUAD_THREAD_ORIGIN}'`);
    }
  });

  it('keeps every live session CLI and lets only a synthetic Job host borrow its squad transport', () => {
    const teams = [
      { id: 'modern', transport: 'MODERN' as const },
      { id: 'cli', transport: 'CLI' as const },
      { id: 'legacy' }
    ];
    const cohort = (teamId: string) => ({ cohortId: 'c', teamId, teamName: 'S', role: 'orchestrator' as const });
    expect(agentSessionTransport({ id: 'pty-1', cohort: cohort('modern') }, teams)).toBe('CLI');
    expect(agentSessionTransport({ id: 'execution:e1', cohort: cohort('modern') }, teams)).toBe('MODERN');
    expect(agentSessionTransport({ id: 'execution:e1', cohort: cohort('cli') }, teams)).toBe('CLI');
    expect(agentSessionTransport({ id: 'execution:e1', cohort: cohort('legacy') }, teams)).toBe('CLI');
    expect(agentSessionTransport({ id: 'execution:e1', cohort: cohort('missing') }, teams)).toBe('CLI');
    expect(agentSessionTransport({ id: 'execution:e1' }, teams)).toBe('CLI');
    expect(agentSessionTransport({ id: 'pty-2', cohort: cohort('modern') }, teams, true)).toBe('MODERN');
    expect(agentSessionTransport({ id: 'thread-1', cohort: cohort('cli') }, teams, false, true)).toBe('MODERN');
    expect(agentSessionTransport({ id: 'thread-1' }, teams, undefined, true)).toBe('MODERN');
    // The run's pinned transport wins over the Squad's current setting, but never over a live PTY.
    expect(agentSessionTransport({ id: 'execution:e1', cohort: cohort('cli') }, teams, true, false, 'MODERN')).toBe('MODERN');
    expect(agentSessionTransport({ id: 'pty-1', cohort: cohort('cli') }, teams, false, false, 'MODERN')).toBe('CLI');
  });
});

describe('withModernSquadLabel', () => {
  it('appends the Modern label only for Modern squad members', () => {
    expect(withModernSquadLabel('Row', true)).toBe(`Row · ${MODERN_SQUAD_MEMBER_LABEL}`);
    expect(modernSquadDescription(true)).toBe(MODERN_SQUAD_MEMBER_LABEL);
    expect(modernSquadDescription(false)).toBeUndefined();
    expect(withModernSquadLabel('Row', false)).toBe('Row');
  });
});
