import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionEvidenceFixture } from '../execution-evidence.js';

const engineEvidence = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../evidence-registry.js', () => ({ engineExecutionEvidenceFor: () => engineEvidence.value }));

const { evaluateExecutionEvidence } = await import('../execution-evidence.js');

const evidence = (patch: Partial<ExecutionEvidenceFixture> = {}): ExecutionEvidenceFixture => ({
  id: 'cursor.execution.plan', version: 1, status: 'approved', cliVersion: '2026.01.23', scopes: ['local'],
  probe: 'p', environmentAssumptions: [],
  observed: { filesystem: 'f', commands: 'c', network: 'n', approvalPrompts: 'a', explicitDenialsRetained: true },
  reviewedAt: '2026-12-15', adapterOwnerApproval: 'x', ...patch
});
const target = { id: 'cursor.execution.plan', scopes: ['local'], evidenceStatus: 'approved', profilePostures: ['default'], evidence: { id: 'cursor.execution.plan', version: 1 } } as never;
const run = (cliVersion: string) =>
  evaluateExecutionEvidence(target, evidence(), { cliVersion, scope: 'local', profilePosture: 'default' });

afterEach(() => { engineEvidence.value = {}; });

describe('engine floors from engine evidence', () => {
  it('ignores engine evidence that is not approved, so the engine has no floor and is refused', () => {
    engineEvidence.value = { grok: evidence({ status: 'candidate' as never, cliVersion: '2.0.21' }) };
    expect(run('grok-engine:3.0.0')).toEqual({
      classification: 'unavailable', reason: 'no reviewed evidence for Grok Build (installed 3.0.0)'
    });
  });
  it('uses approved engine evidence as that engine floor', () => {
    engineEvidence.value = { grok: evidence({ cliVersion: '2.0.21' }) };
    expect(run('grok-engine:2.0.21')).toMatchObject({ classification: 'available' });
    expect(run('grok-engine:2.0.20')).toMatchObject({ classification: 'unavailable' });
  });
});
