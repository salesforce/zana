import { it, expect } from 'vitest';
import { orderBasicSidebarItems } from './basic-sidebar-layout.js';

it('keeps actions in front of legacy orders and accepts interleaved action and section ids', () => {
  const ids = ['basic-action:new-chat','basic-action:files','panel:home','basic-section:conversations'];
  const order = (value: string[]) => orderBasicSidebarItems(ids.map(id => ({id})),value).map(row => row.id);
  expect(order([ids[3],ids[2]])).toEqual([ids[0],ids[1],ids[3],ids[2]]);
  expect(order([ids[3],ids[0],ids[2],ids[1]])).toEqual([ids[3],ids[0],ids[2],ids[1]]);
});
