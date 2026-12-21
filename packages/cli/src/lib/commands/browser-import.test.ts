import { expect, it, vi } from 'vitest';
import { runBrowserCommand } from './browser.js';

const args = ['--host', 'local', '--instance', 'desktop', '--generation', 'gen', '--from', 'chrome', '--profile', 'Default'];

it('rejects obsolete isolated imports before contacting the desktop', async () => {
  const fetchImpl = vi.fn();
  for (const flag of [['--into', 'automation:thread:abc'], ['--into=automation:abc'], ['--into']]) {
    const result = await runBrowserCommand('import-cookies', [...args, ...flag], true, { fetchImpl });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('shared desktop browser');
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('uses the shared desktop browser by default and for the previous personal flag', async () => {
  for (const flag of [[], ['--into', 'personal']]) {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: true, imported: 1, skipped: 0 }));
    const result = await runBrowserCommand('import-cookies', [...args, ...flag], true, { fetchImpl });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({
      profile: { kind: 'personal' }, sourceId: 'chrome', sourceProfileDirectory: 'Default',
    });
  }
});
