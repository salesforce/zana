import { describe, expect, it } from 'vitest';
import { normalizeStarterRegistration, normalizeStarterSignal } from './starter-contract.js';

describe('normalizeStarterRegistration', () => {
  it('returns a bounded copy with defaults', () => {
    const available = () => true;
    const starter = normalizeStarterRegistration({
      id: 'reviews',
      title: `  ${'T'.repeat(100)} `,
      prompt: ' Do it ',
      description: '  ',
      icon: 'GitPullRequest',
      sources: ['GitHub', '', 'Gmail', 'a', 'b', 'c'],
      available
    });
    expect(starter.title).toHaveLength(80);
    expect(starter).toMatchObject({ id: 'reviews', prompt: 'Do it', order: 100, icon: 'GitPullRequest', sources: ['GitHub', 'Gmail', 'a', 'b'] });
    expect(starter).not.toHaveProperty('description');
    expect(starter).not.toHaveProperty('signal');
    expect(starter.available?.({ projectId: null, signal: new AbortController().signal })).toBe(true);
  });

  it('keeps only small inline image logos', () => {
    const base = { id: 'a', title: 't', prompt: 'p' };
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
    expect(normalizeStarterRegistration({ ...base, logo: svg }).logo).toBe(svg);
    expect(normalizeStarterRegistration({ ...base, logo: 'data:image/png;base64,iVBO' }).logo).toBe('data:image/png;base64,iVBO');
    for (const logo of ['https://example.com/a.svg', 'data:text/html,<b>', `data:image/png;base64,${'A'.repeat(8_200)}`, 42 as unknown as string]) {
      expect(normalizeStarterRegistration({ ...base, logo })).not.toHaveProperty('logo');
    }
  });

  it('keeps a finite order and binds callbacks to the registration', () => {
    const registration = {
      id: 'a', title: 't', prompt: 'p', order: 5, count: 3,
      signal(this: { count: number }) { return { value: String(this.count), label: 'items' }; }
    };
    const starter = normalizeStarterRegistration(registration);
    expect(starter.order).toBe(5);
    expect(starter.signal?.({ projectId: null, signal: new AbortController().signal })).toEqual({ value: '3', label: 'items' });
    expect(normalizeStarterRegistration({ id: 'b', title: 't', prompt: 'p', order: Number.NaN }).order).toBe(100);
  });

  it.each([
    [{ id: 'bad id', title: 't', prompt: 'p' }, /invalid starter id/],
    [{ id: 'a:b', title: 't', prompt: 'p' }, /invalid starter id/],
    [{ id: 'a', title: ' ', prompt: 'p' }, /needs a title and a prompt/],
    [{ id: 'a', title: 't', prompt: '' }, /needs a title and a prompt/],
    [{ id: 'a', title: 't', prompt: 'p', signal: 'nope' }, /signal must be a function/],
    [{ id: 'a', title: 't', prompt: 'p', available: 1 }, /available must be a function/]
  ])('rejects %j', (registration, message) => {
    expect(() => normalizeStarterRegistration(registration as never)).toThrow(message);
  });
});

describe('normalizeStarterSignal', () => {
  it('bounds a usable signal and keeps attention only when true', () => {
    expect(normalizeStarterSignal({ value: ' 5 ', label: ' waiting ', attention: true })).toEqual({ value: '5', label: 'waiting', attention: true });
    expect(normalizeStarterSignal({ value: '5', label: 'waiting', attention: 'yes' })).toEqual({ value: '5', label: 'waiting' });
  });

  it.each([null, undefined, 'x', [], {}, { value: '5' }, { value: 5, label: 'x' }, { value: '5', label: '  ' }])(
    'returns null for %j', value => {
      expect(normalizeStarterSignal(value)).toBeNull();
    }
  );
});
