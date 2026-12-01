import { describe, expect, it } from 'vitest';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { pluginWorkModes, workModeAt } from '../work-mode.js';

const panel = (id: string): PluginNavPanelRegistration => ({
  id, title: id, pluginId: 'workspace-plugin', generation: 1, icon: 'BriefcaseBusiness',
  component: () => null, experimental_workMode: { sidebar: () => null },
});
const [mode] = pluginWorkModes([panel('records'), panel('queue')]) as [
  ReturnType<typeof pluginWorkModes>[number], ReturnType<typeof pluginWorkModes>[number],
];
describe('plugin work modes', () => {
  it('recognizes only registered modes on their own page and item routes', () => {
    const normal = { ...panel('normal'), experimental_workMode: undefined };
    expect(pluginWorkModes([normal, { ...panel('records'), path: 'workbench' }])).toMatchObject([
      { key: 'workspace-plugin/records', href: '/plugins/workspace-plugin/workbench' },
    ]);
    expect(workModeAt(mode.href, [mode])).toBe(mode);
    expect(workModeAt(mode.href + '/item', [mode])).toBe(mode);
    expect(workModeAt(mode.href + '-other', [mode])).toBeUndefined();
    expect(workModeAt('/agents', [mode])).toBeUndefined();
  });

});
