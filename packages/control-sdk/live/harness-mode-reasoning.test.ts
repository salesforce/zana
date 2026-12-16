import { existsSync, rmSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ControlError } from '../src/errors.js';
import { liveEnabled } from '../src/matrix.js';
import type { CliAgentHandle } from '../src/cli-agents.js';
import { withLiveAgent } from './cli-agent-helpers.js';
import {
  ALIVE_TIMEOUT_MS,
  CRASH_PROMPT,
  HOLD_PROMPT,
  SETTINGS_PROOF_MODULE_ENV,
  SETTINGS_TRANSITION_PROVIDERS,
  loadSettingsProofMinter,
  newMarkerPath,
  fullModeUnstartableReason,
  dumpThreadState,
  pollUntil,
  postThreadSettings,
  settingsResult,
  warnNoProofMinter,
  writeProbePrompt,
  cliModeReasoningCases,
  isUnattendedPolicyDeny,
  threadModeReasoningCases,
  waitUntilAlive,
  withLiveThread
} from './harness-mode-reasoning-helpers.js';

const enabled = liveEnabled();
const CASE_TIMEOUT_MS = 60_000;
const TRANSITION_TIMEOUT_MS = 300_000;

describe.skipIf(!enabled)('live harness mode/reasoning crash checks', () => {
  it.each(threadModeReasoningCases())('thread $name does not crash', async (row) => {
    await withLiveThread(row.providerId, async ({ zcc, project }) => {
      const thread = await zcc.threads.spawn({
        projectId: project.id,
        prompt: row.prompt,
        providerId: row.providerId,
        acpMode: row.acpMode,
        reasoningLevel: row.reasoningLevel
      });
      try {
        const alive = await waitUntilAlive(() => thread.refresh(), {
          kind: 'thread',
          sleep: zcc.http.sleep,
          nowMs: zcc.http.nowMs,
          timeoutMs: ALIVE_TIMEOUT_MS
        });
        expect(alive.status).not.toBe('error');
      } finally {
        await thread.stop().catch(() => undefined);
      }
    });
  }, CASE_TIMEOUT_MS);

  it.each(cliModeReasoningCases())('cli-agent $name does not crash', async (row) => {
    await withLiveAgent(row.profile, async ({ zcc, project }) => {
      let agent: CliAgentHandle | undefined;
      try {
        agent = await zcc.cliAgents.launch({
          projectId: project.id,
          profile: row.profile,
          prompt: CRASH_PROMPT,
          harnessRouting: row.harnessRouting
        });
      } catch (error) {
        if (isUnattendedPolicyDeny(error)) return;
        throw error;
      }
      if (!agent) return;
      try {
        const alive = await waitUntilAlive(() => agent.refresh(), {
          kind: 'cli-agent',
          sleep: zcc.http.sleep,
          nowMs: zcc.http.nowMs,
          timeoutMs: ALIVE_TIMEOUT_MS
        });
        expect(alive.status).not.toBe('exited');
        expect(alive.status).not.toBe('error');
      } finally {
        await agent.stop().catch(() => undefined);
      }
    });
  }, CASE_TIMEOUT_MS);
});

/**
 * thread/settings transitions (zana#772). Assert EFFECTIVE behaviour: a write attempted under the
 * new mode is allowed or refused (marker file on disk), never picker text.
 *
 * Authentication: widening and user narrowing need a desktop-signed `x-zcc-ui-settings-proof` that
 * only Electron main can mint. The first test needs no proof (an unproven change must be refused).
 * The transition tests need `ZCC_LIVE_SETTINGS_PROOF_MODULE` (see helpers) and warn-skip without it.
 * These spend provider usage and need an attached app, so they stay off `live:matrix`.
 */
describe.skipIf(!enabled)('live thread/settings transitions', () => {
  it('thread/settings refuses an unproven widening and leaves the thread untouched', async () => {
    await withLiveThread('claude-code', async ({ zcc, project }) => {
      const thread = await zcc.threads.spawn({
        projectId: project.id, prompt: CRASH_PROMPT, providerId: 'claude-code', permissionMode: 'accept-edits'
      });
      try {
        const reply = await postThreadSettings(zcc, thread.id, 'full');
        expect(reply.status).toBe(403);
        expect(reply.body.error).toBe('invalid_caller_credential');
        expect(reply.body.result).toBeUndefined();
      } finally {
        await thread.stop().catch(() => undefined);
      }
    });
  }, CASE_TIMEOUT_MS);

  describe.each(SETTINGS_TRANSITION_PROVIDERS)('%s', (providerId) => {
    it(`thread/settings ${providerId} widening to full cancels the pending approval and a write then succeeds`, async () => {
      const mint = await loadSettingsProofMinter();
      if (!mint) return warnNoProofMinter(`${providerId} widening`);
      await withLiveThread(providerId, async ({ zcc, project }) => {
        const blocked = newMarkerPath(project, 'widen-blocked');
        const allowed = newMarkerPath(project, 'widen-allowed');
        const noFull = await fullModeUnstartableReason(zcc, project, providerId);
        if (noFull) return void console.warn(`[live] skip ${providerId} widening: ${noFull}`);
        const thread = await zcc.threads.spawn({
          projectId: project.id, prompt: writeProbePrompt(blocked), providerId, permissionMode: 'accept-edits',
          visibility: 'visible' // the settings route only authorizes visible threads; SDK-tagged threads default hidden
        });
        try {
          let pending;
          try {
            pending = await pollUntil(zcc, 'a pending approval under accept-edits', async () => {
              const items = await thread.interactions();
              return items.length > 0 ? items : undefined;
            }, 60_000, () => dumpThreadState(thread));
          } catch (error) {
            // The agent ran the write without asking: its own config allows it (e.g. an operator
            // `opencode.json` with `bash: allow`), so there is no approval to widen past.
            if (existsSync(blocked)) {
              console.warn(`[live] skip ${providerId} widening: the agent wrote outside the workspace without asking (its own permission config allows it)`);
              return;
            }
            throw error;
          }
          expect(existsSync(blocked)).toBe(false);
          const reply = await postThreadSettings(zcc, thread.id, 'full', await mint(thread.id, 'full'));
          if (reply.status === 400 && reply.body.error === 'unsupported_permission_mode') {
            console.warn(`[live] skip ${providerId} widening: provider does not offer full`);
            return;
          }
          expect(reply.status, JSON.stringify(reply.body)).toBe(200);
          const result = settingsResult(reply);
          // R3: never false success. Providers without the capability answer unsupported (G2 fallback).
          if (result.status === 'unsupported') {
            console.warn(`[live] skip ${providerId} widening: threadSettings unsupported`);
            return;
          }
          // Claude arms bypassPermissions only at launch, and a restart would discard the active turn, so
          // the provider refuses until the user confirms (designed `restart-required`). That is a PASS on
          // a separate path: nothing applied now; confirming = stop, then re-post (the app's "Restart and
          // apply", useThreadPermissionMode.ts) records the mode for the next launch; the next write succeeds.
          if (result.status === 'restart-required') {
            expect(JSON.stringify(reply.body)).toContain('restart-discards-active-turn');
            expect((await thread.interactions()).length).toBeGreaterThanOrEqual(1);
            expect(existsSync(blocked)).toBe(false);
            await thread.stop();
            const confirmed = await postThreadSettings(zcc, thread.id, 'full', await mint(thread.id, 'full'));
            expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
            expect(['applied', 'applied-next-turn'], JSON.stringify(confirmed.body)).toContain(settingsResult(confirmed).status);
            expect(existsSync(blocked)).toBe(false);
            await thread.send(writeProbePrompt(allowed));
            await pollUntil(zcc, 'the write after restart under full', async () => (existsSync(allowed) ? true : undefined), 90_000, () => dumpThreadState(thread));
            expect(await thread.interactions()).toEqual([]);
            return;
          }
          expect(result.status, JSON.stringify(reply.body)).toBe('applied');
          // R5/G1: the pending permission request was cancelled, never approved. `cancelledRequestIds` are
          // provider-native request ids (the server maps them onto its own `pint_*` interaction ids), so
          // compare counts, then assert the server-side interactions are settled below.
          expect(result.cancelledRequestIds?.length ?? 0).toBeGreaterThanOrEqual(pending.length);
          expect(await thread.interactions()).toEqual([]);
          expect(existsSync(blocked)).toBe(false);
          await thread.wait({ until: 'idle', timeoutMs: 90_000 });
          // Effective: the same kind of write now runs without an approval.
          await thread.send(writeProbePrompt(allowed));
          await pollUntil(zcc, 'the write under full', async () => (existsSync(allowed) ? true : undefined), 90_000, () => dumpThreadState(thread));
          expect(await thread.interactions()).toEqual([]);
        } finally {
          await thread.stop().catch(() => undefined);
          rmSync(blocked, { force: true });
          rmSync(allowed, { force: true });
        }
      });
    }, TRANSITION_TIMEOUT_MS);

    it(`thread/settings ${providerId} narrowing to accept-edits interrupts the turn and a shell write is refused`, async () => {
      const mint = await loadSettingsProofMinter();
      if (!mint) return warnNoProofMinter(`${providerId} narrowing`);
      await withLiveThread(providerId, async ({ zcc, project }) => {
        const marker = newMarkerPath(project, 'narrow');
        const noFull = await fullModeUnstartableReason(zcc, project, providerId);
        if (noFull) return void console.warn(`[live] skip ${providerId} narrowing: ${noFull}`);
        const thread = await zcc.threads.spawn({
          projectId: project.id, prompt: HOLD_PROMPT, providerId, permissionMode: 'full', visibility: 'visible'
        });
        try {
          await pollUntil(zcc, 'the turn to be running', async () => {
            const row = await thread.refresh();
            if (row.status === 'error') throw new ControlError('UNHEALTHY', `thread errored before narrowing: ${JSON.stringify(row).slice(0, 1500)}`);
            if (row.status !== 'working' && row.status !== 'running' && row.status !== 'active') return undefined;
            // `active` is set on send, before the host has attached a session (plugin startup can take
            // 30s+ on a fresh data dir); a settings change then answers `applied-next-turn`. Wait until
            // the agent has produced work or text, i.e. a turn is really in flight.
            const timeline = await thread.timeline() as { rows?: Array<{ kind?: string; role?: string }> };
            const inFlight = (timeline.rows ?? []).some((r) => r.kind === 'work' || (r.kind === 'conversation' && r.role === 'assistant'));
            return inFlight ? row : undefined;
          }, 60_000, () => dumpThreadState(thread));
          const reply = await postThreadSettings(zcc, thread.id, 'accept-edits', await mint(thread.id, 'accept-edits'));
          expect(reply.status, JSON.stringify(reply.body)).toBe(200);
          const result = settingsResult(reply);
          if (result.status === 'unsupported') {
            console.warn(`[live] skip ${providerId} narrowing: threadSettings unsupported`);
            return;
          }
          // R6/D10: `applied` only after nothing can run under the old policy.
          expect(result.status).toBe('applied');
          expect(result.interrupted).toBe(true);
          await thread.wait({ until: 'idle', timeoutMs: 60_000 });
          await thread.send(writeProbePrompt(marker));
          // Effective: the shell write is held for approval (or refused), never executed.
          try {
            await pollUntil(zcc, 'an approval for the write under accept-edits', async () => {
              const items = await thread.interactions();
              return items.length > 0 ? items : undefined;
            }, 60_000, () => dumpThreadState(thread));
          } catch (error) {
            // The agent's own config allows the write (e.g. an operator `opencode.json` with
            // `bash: allow`): ZCC never sees a permission request, so there is nothing to hold.
            if (existsSync(marker)) {
              console.warn(`[live] skip ${providerId} narrowing write check: the agent wrote outside the workspace without asking (its own permission config allows it)`);
              return;
            }
            throw error;
          }
          expect(existsSync(marker)).toBe(false);
          for (const item of await thread.interactions()) {
            await thread.resolveInteraction(item.id, { decision: 'deny' }).catch(() => undefined);
          }
          expect(existsSync(marker)).toBe(false);
        } finally {
          await thread.stop().catch(() => undefined);
          rmSync(marker, { force: true });
        }
      });
    }, TRANSITION_TIMEOUT_MS);
  });
});

describe.skipIf(enabled)('live harness mode/reasoning (gated)', () => {
  it('stays skipped without ZCC_LIVE_CONTROL', () => {
    expect(liveEnabled()).toBe(false);
    expect(ControlError).toBeDefined();
    expect(threadModeReasoningCases().length).toBeGreaterThan(0);
    expect(cliModeReasoningCases().length).toBeGreaterThan(0);
    expect(SETTINGS_TRANSITION_PROVIDERS).toEqual(['claude-code', 'acp-opencode', 'codex']);
    expect(SETTINGS_PROOF_MODULE_ENV).toBe('ZCC_LIVE_SETTINGS_PROOF_MODULE');
  });
});

describe('loadSettingsProofMinter', () => {
  it('is undefined without the env var and wraps a default-exported function', async () => {
    expect(await loadSettingsProofMinter({})).toBeUndefined();
    const mint = await loadSettingsProofMinter(
      { [SETTINGS_PROOF_MODULE_ENV]: '/tmp/minter.mjs' },
      async () => ({ default: (id: string, mode: string) => `proof-${id}-${mode}` })
    );
    expect(await mint?.('t1', 'full')).toBe('proof-t1-full');
  });

  it('rejects a module without a default function', async () => {
    await expect(loadSettingsProofMinter(
      { [SETTINGS_PROOF_MODULE_ENV]: '/tmp/minter.mjs' }, async () => ({ default: 1 })
    )).rejects.toThrow(/default-export a function/);
  });
});
