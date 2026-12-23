// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThreadDetail } from './DeferredThreadDetail.js';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('./ThreadDetailView.js', () => {
  loaded();
  return { ThreadDetail: ({ threadId, timelineEnabled }: { threadId: string; timelineEnabled?: boolean }) =>
    <p>{threadId} {timelineEnabled === false ? 'hidden' : 'visible'}</p> };
});
afterEach(cleanup);

it('loads on demand, keeps the shell mounted and forwards visibility across panes', async () => {
  expect(loaded).not.toHaveBeenCalled();
  const view = render(<><header>Shell</header><ThreadDetail threadId="one" timelineEnabled={false} /></>);
  const shell = screen.getByRole('banner');
  expect(await screen.findByText('one hidden')).toBeTruthy();
  view.rerender(<><header>Shell</header><ThreadDetail threadId="two" modal /></>);
  expect(screen.getByRole('banner')).toBe(shell);
  expect(screen.getByText('two visible')).toBeTruthy();
  expect(loaded).toHaveBeenCalledTimes(1);
});
