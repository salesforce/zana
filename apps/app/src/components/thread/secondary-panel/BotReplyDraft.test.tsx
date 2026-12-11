// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BotReplyDraft } from './BotReplyDraft.js';

const composer = vi.hoisted(() => vi.fn((_props: unknown) => null));
vi.mock('../../ThreadCommandComposer.js', () => ({ ThreadCommandComposer: composer }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const props = {
  source: { sourceSeq: 31, text: 'The build passed.', question: 'Did CI pass?' },
  homeThreadId: 'home', prepare: vi.fn(async () => 'topic'), onCreated: vi.fn(), onSource: vi.fn()
};

it('uses the standard composer with a dedicated reply target prepared only on send', () => {
  render(<BotReplyDraft {...props} />);
  expect(composer.mock.lastCall?.[0]).toMatchObject({
    autoFocus: true,
    draftReply: { sourceThreadId: 'home', sourceSeq: 31, prepare: props.prepare },
    onCreated: props.onCreated
  });
  expect(props.prepare).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Thread draft' }));
  expect(screen.getByText('The build passed.')).toBeTruthy();
  expect(screen.queryByText(/Did CI pass/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Jump to source message' }));
  expect(props.onSource).toHaveBeenCalledOnce();
});

it('bounds a long multiline source and leaves its full text at the original message', () => {
  const text = 'The build passed.\n\n' + 'Details from the build. '.repeat(15) + '\nA final remark.';
  render(<BotReplyDraft {...props} source={{ ...props.source, text }} />);
  const shown = screen.getByText(/^The build passed\. Details/).textContent!;
  expect(shown.length).toBeLessThanOrEqual(160);
  expect(shown).toMatch(/…$/);
  expect(shown).not.toContain('\n');
  expect(screen.queryByText(/A final remark/)).toBeNull();
});
