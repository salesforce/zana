import { describe, expect, it } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { GrokProvider } from '../provider.js';

const config = { version: 1, theme: 'dark' } as AppConfig;
const provider = new GrokProvider();

describe('GrokProvider', () => {
  it('launches the TUI, continues, and auto-approves on the matching profiles', () => {
    expect(provider.resolveLaunch('grok', config, false)).toEqual({ command: 'grok', args: [] });
    expect(provider.resolveLaunch('grok-resume', config, false)).toEqual({
      command: 'grok',
      args: ['--continue']
    });
    expect(provider.resolveLaunch('grok-yolo', config, false)).toEqual({
      command: 'grok',
      args: ['--always-approve']
    });
    expect(provider.baseArgsPinSession('grok-resume')).toBe(true);
    expect(provider.baseArgsPinSession('grok')).toBe(false);
  });

  it('resolveLaunch: resumeSessionId uses --resume and does not re-pass --session-id', () => {
    expect(provider.resolveLaunch('grok', config, false, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toEqual({
      command: 'grok',
      args: ['--resume', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee']
    });
    expect(provider.resolveLaunch('grok-yolo', config, false, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toEqual({
      command: 'grok',
      args: ['--resume', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', '--always-approve']
    });
  });

  it('honors a configured grokBinary and injects --model', () => {
    expect(provider.resolveLaunch('grok', { ...config, grokBinary: '/opt/grok' }, false).command)
      .toBe('/opt/grok');
    expect(provider.modelContribution('grok-4.5')).toEqual({ args: ['--model', 'grok-4.5'] });
  });

  it('accepts catalog model ids that are not in the empty adapter snapshot', () => {
    expect(provider.acceptsUnlistedModelTargets).toBe(true);
  });

  it('maps portable Edits onto the native TUI with no extra flags', () => {
    expect(provider.adapter.descriptor.targets?.executionStateMapping).toEqual({
      interactive: 'default',
      'accept-edits': 'default'
    });
    expect(provider.executionContribution('grok.execution.interactive')).toEqual({});
    expect(provider.executionContribution('grok.execution.accept-edits')).toEqual({});
  });

  it('reads Grok tool calls and builds the seat plugin through the provider seam', () => {
    expect(provider.canonicalToolName('run_terminal_command', { command: 'git push' })).toEqual({ kind: 'shell', command: 'git push' });
    expect(provider.canonicalToolName('run_terminal_command', {})).toBeUndefined();
    expect(provider.seatPlugin({ nativeToolUrl: 'http://127.0.0.1:1/hook/nativetool/p/s' } as never)?.dirName).toBeTruthy();
    expect(provider.seatPlugin({} as never)).toBeNull();
  });
});
