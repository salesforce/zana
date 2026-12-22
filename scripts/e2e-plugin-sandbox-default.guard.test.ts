import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1214 PR 8: user builds enforce the plugin sandbox by default. The e2e config fixture must pin it off so ~500 specs
// do not inherit host-specific sandbox flake; sandbox specs opt in through `initialConfig`.
describe('e2e plugin sandbox default', () => {
  const source = readFileSync(join(__dirname, '..', 'e2e', 'fixtures', 'app-config.ts'), 'utf8');
  it("defaults pluginSandbox to 'off' before initialConfig is spread", () => {
    const off = source.indexOf("pluginSandbox: 'off'");
    const spread = source.indexOf('...initialConfig };');
    expect(off).toBeGreaterThan(-1);
    expect(spread).toBeGreaterThan(off);
  });
});
