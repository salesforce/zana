import { describe, expect, it } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { bridgeEnvPassthroughDefaults } from './bridge-env-defaults.js';

const VAR = 'ZCC_CLAUDE_CODE_EXECUTABLE';
const config = (fields: Partial<AppConfig>): AppConfig =>
  ({ version: 1, theme: 'dark', shell: '/bin/zsh', fontSize: 13, lastProjectId: null, ...fields }) as AppConfig;

describe('bridgeEnvPassthroughDefaults', () => {
  it('maps the configured binary, preferring the canonical harness entry', () => {
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/legacy/claude' }), [VAR], {}))
      .toEqual({ [VAR]: '/legacy/claude' });
    expect(bridgeEnvPassthroughDefaults(
      config({ claudeBinary: '/legacy/claude', harnesses: { byId: { claude: { binary: ' /canonical/claude ' } } } } as Partial<AppConfig>),
      [VAR], {}
    )).toEqual({ [VAR]: '/canonical/claude' });
  });

  it('maps nothing the bridge did not declare, or for a bare or unsafe binary', () => {
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/legacy/claude' }), undefined, {})).toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/legacy/claude' }), ['OTHER_VAR'], {})).toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: 'claude' }), [VAR], {})).toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: './bin/claude' }), [VAR], {})).toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/a\nb' }), [VAR], {})).toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({}), [VAR], {})).toBeUndefined();
  });

  it('defers to a host variable the bridge reads ahead of the configured one', () => {
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/legacy/claude' }), [VAR], { BB_CLAUDE_CODE_EXECUTABLE: '/bb/claude' }))
      .toBeUndefined();
    expect(bridgeEnvPassthroughDefaults(config({ claudeBinary: '/legacy/claude' }), [VAR], { BB_CLAUDE_CODE_EXECUTABLE: '  ' }))
      .toEqual({ [VAR]: '/legacy/claude' });
  });
});
