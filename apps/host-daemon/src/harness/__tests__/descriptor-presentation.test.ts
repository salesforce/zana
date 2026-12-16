import { describe, expect, it } from 'vitest';
import type { HarnessVerifyResult } from '@zana-ai/zcc-domain/product';
import { harnessAdapterDescriptorsFromVerify } from '../registry.js';

const row = (family: HarnessVerifyResult['family'], installed: boolean, engine?: 'grok'): HarnessVerifyResult => ({
  family, label: family, binary: family, enabled: true, alwaysEnabled: false, installed, installHint: '',
  ...(engine ? { engine } : {})
});
const pick = (rows: HarnessVerifyResult[], id: string) =>
  harnessAdapterDescriptorsFromVerify(rows).find((descriptor) => descriptor.id === id)!;

describe('descriptors carry the one-product presentation', () => {
  it('marks Cursor superseded by Grok Build when the grok binary is installed', () => {
    const rows = [row('cursor', true, 'grok'), row('grok', true)];
    expect(pick(rows, 'cursor')).toMatchObject({ supersededBy: 'grok', label: 'Cursor' });
    expect(pick(rows, 'grok')).toMatchObject({ label: 'Grok Build' });
    expect(pick(rows, 'grok').supersededBy).toBeUndefined();
  });

  it('relabels cursor-agent as Grok Build and hides the absent standalone when only cursor-agent is Grok', () => {
    const rows = [row('cursor', true, 'grok'), row('grok', false)];
    expect(pick(rows, 'cursor')).toMatchObject({ label: 'Grok Build' });
    expect(pick(rows, 'cursor').supersededBy).toBeUndefined();
    expect(pick(rows, 'grok')).toMatchObject({ supersededBy: 'cursor' });
  });

  it('leaves legacy Cursor alone', () => {
    const rows = [row('cursor', true), row('grok', false)];
    expect(pick(rows, 'cursor')).toMatchObject({ label: 'Cursor' });
    expect(pick(rows, 'cursor').supersededBy).toBeUndefined();
    expect(pick(rows, 'grok').supersededBy).toBeUndefined();
  });
});
