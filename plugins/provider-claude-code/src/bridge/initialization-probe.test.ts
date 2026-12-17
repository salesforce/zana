import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ query: vi.fn(), resolve: vi.fn(), init: vi.fn(), close: vi.fn() }));
vi.mock('./claude-cli-query.js', async (original) => ({ ...(await original<typeof import('./claude-cli-query.js')>()), query: fixture.query }));
vi.mock('./session-options.js', () => ({ resolveClaudeCodeExecutable: fixture.resolve }));
import { annotateProbeError, probeEnvironment, withInitializedClaude } from './initialization-probe.js';
import { MissingClaudeCliError } from './missing-cli-error.js';
beforeEach(() => {
  vi.clearAllMocks();
  fixture.resolve.mockReturnValue('/custom/claude');
  fixture.init.mockResolvedValue({ account: { apiProvider: 'gateway' } });
  fixture.query.mockImplementation(() => ({ initializationResult: fixture.init, close: fixture.close }));
});
afterEach(() => vi.useRealTimers());
describe('Claude initialization-only probe', () => {
  it('preserves gateway env, custom config and executable, and all native settings sources without a model turn', async () => {
    const env = { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_AUTH_TOKEN: 'fixture-token', CLAUDE_CONFIG_DIR: '/custom/config', LLM_GATEWAY_EXPRESS_API_KEY: 'fixture-key' };
    const before = { ...env };
    const result = await withInitializedClaude(async (_session, init) => init.account, { env, cwd: '/fixture/project' });
    expect(result).toEqual({ apiProvider: 'gateway' });
    expect(env).toEqual(before);
    expect(fixture.resolve).toHaveBeenCalledWith({ env });
    const { prompt, options } = fixture.query.mock.calls[0][0];
    expect(options).toEqual({ env, cwd: '/fixture/project', persistSession: false, settingSources: ['user', 'project', 'local'], pathToClaudeCodeExecutable: '/custom/claude', initializeTimeoutMs: 7000 });
    expect(options.env).toBe(env);
    expect(typeof prompt).not.toBe('string');
    expect(await prompt.next()).toEqual({ done: true, value: undefined });
    expect(fixture.close).toHaveBeenCalledOnce();
  });
  it('waits without emitting prompt messages, then closes the generator on completion', async () => {
    let resolve!: (value: unknown) => void;
    fixture.init.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const probe = withInitializedClaude(async () => 'ok');
    const next = fixture.query.mock.calls[0][0].prompt.next();
    resolve({ account: {} });
    expect(await probe).toBe('ok');
    expect(await next).toEqual({ done: true, value: undefined });
  });
  it('closes the native session on read failures and deadlines', async () => {
    await expect(withInitializedClaude(async () => { throw new Error('read failed'); })).rejects.toThrow('read failed');
    vi.useFakeTimers();
    fixture.init.mockImplementation(() => new Promise(() => {}));
    const pending = expect(withInitializedClaude(async () => null, { timeoutMs: 50 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(50);
    await pending;
    expect(fixture.close).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('throws the missing-CLI error without spawning when no executable resolves', async () => {
    fixture.resolve.mockReturnValue(null);
    await expect(withInitializedClaude(async () => null)).rejects.toBeInstanceOf(MissingClaudeCliError);
    expect(fixture.query).not.toHaveBeenCalled();
  });
  it('propagates synchronous start failures', async () => {
    fixture.query.mockImplementation(() => { throw new Error('spawn failed'); });
    await expect(withInitializedClaude(async () => null)).rejects.toThrow('spawn failed');
  });
});

describe('probe environment filtering', () => {
  it('filters process.env by default so withheld secrets do not reach the probe child', async () => {
    const saved = process.env.GH_TOKEN;
    process.env.GH_TOKEN = 'ghp_PROBE_SECRET';
    try {
      await withInitializedClaude(async () => null);
      const { options } = fixture.query.mock.calls[0][0];
      expect(options.env.GH_TOKEN).toBeUndefined();
      expect(options.env.PATH).toBe(process.env.PATH);
    } finally {
      if (saved === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = saved;
    }
  });
  it('reports withheld names, not values, in a note, and annotates failures with it', () => {
    const { env, note } = probeEnvironment({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', NPM_TOKEN: 'npm_SECRETVALUE' });
    expect(env).toEqual({ PATH: '/bin', ANTHROPIC_API_KEY: 'k' });
    expect(note).toContain('NPM_TOKEN');
    expect(note).not.toContain('SECRETVALUE');
    expect((annotateProbeError(new Error('boom'), note) as Error).message).toBe(`boom${note}`);
    expect((annotateProbeError('plain', note) as Error).message).toBe(`plain${note}`);
  });
  it('leaves errors alone when nothing was withheld or the CLI is missing', () => {
    const error = new Error('boom');
    expect(annotateProbeError(error, '')).toBe(error);
    const missing = new MissingClaudeCliError(new Error('x'));
    expect(annotateProbeError(missing, ' note')).toBe(missing);
  });
});
