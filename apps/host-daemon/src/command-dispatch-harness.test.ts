import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCommandRuntime, dispatchHostCommand } from './command-dispatch.js';
import type { HostRpcCommand } from '@zana-ai/zcc-contracts/host-rpc';
import { executeReviewedCommand } from './reviewed-command.js';
import { applyReviewedEdit } from './reviewed-edit.js';
import { transferAttachment } from './harness-transfer.js';
import { readProjectText } from './read-project-text.js';
import { readInjectedSkillPolicy } from './injected-skill-roots.js';
import { skillPage } from '@zana-ai/zcc-host-workspace';

vi.mock('./reviewed-command.js', () => ({ executeReviewedCommand: vi.fn() }));
vi.mock('./reviewed-edit.js', () => ({ applyReviewedEdit: vi.fn() }));
vi.mock('./harness-transfer.js', () => ({ transferAttachment: vi.fn() }));
vi.mock('./read-project-text.js', () => ({ readProjectText: vi.fn() }));
vi.mock('./injected-skill-roots.js', async original => ({
  ...await original<object>(),
  readInjectedSkillPolicy: vi.fn(() => new Map([['private', 'off'], ['explicit', 'manual']]))
}));
vi.mock('@zana-ai/zcc-host-workspace', async original => ({
  ...await original<object>(), skillPage: vi.fn()
}));

const root = '/fixture/checkout';
const dataDir = '/fixture/data';
it.each([
  ['host.harness_command', executeReviewedCommand],
  ['host.harness_edit', applyReviewedEdit],
  ['host.harness_transfer', transferAttachment],
  ['host.read_project_text', readProjectText]
] as const)('routes %s unchanged to its host handler and propagates failure', async (type, handler) => {
  const command = { type, root } as HostRpcCommand;
  vi.mocked(handler).mockRejectedValueOnce(new Error('outside project'));
  await expect(dispatchHostCommand(createCommandRuntime({ dataDir }), command)).rejects.toThrow('outside project');
  expect(handler).toHaveBeenCalledExactlyOnceWith(...(type === 'host.harness_command' ? [dataDir, command] : [command]));
});

it('applies host policy to native project and user roots before skill paging', async () => {
  const query = { query: 'manual' };
  await dispatchHostCommand(createCommandRuntime({ dataDir }), { type: 'host.harness_skills', root, query });
  expect(readInjectedSkillPolicy).toHaveBeenCalledWith(dataDir);
  const [roots, search] = vi.mocked(skillPage).mock.calls[0]!;
  expect(search).toEqual(query);
  expect(roots.map(r => r.root)).toEqual([
    join(root, '.pi/skills'), join(root, '.agents/skills'),
    join(homedir(), '.pi/agent/skills'), join(homedir(), '.agents/skills')
  ]);
  for (const entry of roots) {
    expect(entry.allow?.('private')).toBe(false);
    expect(entry.allow?.('explicit')).toBe(false);
    expect(entry.allow?.('normal')).toBe(true);
  }
});
