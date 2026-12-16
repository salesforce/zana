import type {
  HarnessExecutionTarget,
  HarnessProfilePosture,
  HarnessScope
} from '@zana-ai/zcc-domain/harness-adapter';
import { createHash } from 'node:crypto';
import { versionFloorDecision, type EngineFloors, type HarnessEngine } from './version-floor.js';
import { engineExecutionEvidenceFor } from './evidence-registry.js';

export interface ExecutionEvidenceFixture {
  id: string;
  version: number;
  status: 'candidate' | 'approved' | 'revoked';
  cliVersion: string;
  scopes: readonly HarnessScope[];
  probe: string;
  environmentAssumptions: readonly string[];
  observed: {
    filesystem: string;
    commands: string;
    network: string;
    approvalPrompts: string;
    explicitDenialsRetained: boolean;
  };
  reviewedAt: string;
  adapterOwnerApproval: string;
}

export function executionEvidenceDigest(
  target: HarnessExecutionTarget,
  evidence: ExecutionEvidenceFixture
): string {
  const payload = {
    target: {
      id: target.id,
      state: target.state,
      equivalence: target.equivalence,
      effect: target.effect,
      materialDifference: target.materialDifference,
      risk: target.risk,
      evidence: target.evidence,
      scopes: [...target.scopes].sort(),
      profilePostures: [...target.profilePostures].sort(),
      unattendedAllowed: target.unattendedAllowed,
      consent: target.consent
    },
    evidence: {
      id: evidence.id,
      version: evidence.version,
      status: evidence.status,
      cliVersion: evidence.cliVersion,
      scopes: [...evidence.scopes].sort(),
      probe: evidence.probe,
      environmentAssumptions: [...evidence.environmentAssumptions].sort(),
      observed: evidence.observed,
      reviewedAt: evidence.reviewedAt,
      adapterOwnerApproval: evidence.adapterOwnerApproval
    }
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function evaluateExecutionEvidence(
  target: HarnessExecutionTarget,
  evidence: ExecutionEvidenceFixture | undefined,
  input: { cliVersion?: string; scope: HarnessScope; profilePosture: HarnessProfilePosture }
): { classification: 'available'; evidenceDigest: string } | { classification: 'unavailable'; reason: string } {
  if (target.evidenceStatus !== 'approved') {
    return { classification: 'unavailable', reason: `${target.evidenceStatus} target evidence` };
  }
  if (!evidence) return { classification: 'unavailable', reason: 'missing evidence' };
  if (evidence.id !== target.evidence.id || evidence.version !== target.evidence.version) {
    return { classification: 'unavailable', reason: 'evidence mismatch' };
  }
  if (evidence.status !== 'approved') {
    return { classification: 'unavailable', reason: `${evidence.status} evidence` };
  }
  // An engine behind this family's binary (Grok Build behind cursor-agent) is held to that engine's own reviewed
  // evidence for the same target; a target with none has no floor and is refused.
  const engineFloors: EngineFloors = {};
  for (const [engine, fixture] of Object.entries(engineExecutionEvidenceFor(target.id)) as [HarnessEngine, ExecutionEvidenceFixture][]) {
    if (fixture.status === 'approved') engineFloors[engine] = fixture.cliVersion;
  }
  const floor = versionFloorDecision(input.cliVersion, evidence.cliVersion, engineFloors);
  if (!floor.ok) return { classification: 'unavailable', reason: floor.reason };
  if (!target.scopes.includes(input.scope) || !evidence.scopes.includes(input.scope)) {
    return { classification: 'unavailable', reason: 'scope mismatch' };
  }
  if (!target.profilePostures.includes(input.profilePosture)) {
    return { classification: 'unavailable', reason: 'profile posture mismatch' };
  }
  return { classification: 'available', evidenceDigest: executionEvidenceDigest(target, evidence) };
}
