// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectAgentKeys } from './ProjectAgentKeys';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const key = { id: 'key', name: 'Publisher', scope: 'write', expiresAt: Date.now() + 60_000, token: 'test-token' };

it('shows both permission scopes and removes the issued secret when its key is revoked', async () => {
  let writable = false;
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (url.includes('agent-key-create')) { writable = true; return Response.json(key); }
    if (url.includes('agent-key-revoke')) {
      if (JSON.parse(String(options.body)).keyId === key.id) writable = false;
      return Response.json({});
    }
    const reader = { id: 'reader', name: 'Reader', scope: 'read', expiresAt: key.expiresAt };
    return Response.json({ keys: writable ? [reader, key] : [reader] });
  });
  vi.stubGlobal('fetch', fetch);
  const act = async (run: () => Promise<void>) => { await run(); };
  render(<ProjectAgentKeys projectId="project" act={act} busy={false} />);
  await screen.findByText(/Reader · Read · Expires/);
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: key.name } });
  fireEvent.change(screen.getByLabelText('File permissions'), { target: { value: 'write' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create agent key' }));
  const issued = await screen.findByLabelText('Key for Publisher');
  expect((issued as HTMLInputElement).value).toBe('test-token');
  fireEvent.focus(issued);
  await screen.findByText(/Publisher · Read and publish · Expires/);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke key for Reader' }));
  expect(screen.getByLabelText('Key for Publisher')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke key for Publisher' }));
  await waitFor(() => expect(screen.queryByLabelText('Key for Publisher')).toBeNull());
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('agent-key-revoke'), expect.objectContaining({
    body: JSON.stringify({ projectId: 'project', keyId: key.id })
  }));
});

it('shows a read error without displaying stale keys', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'unavailable' }, { status: 403 })));
  render(<ProjectAgentKeys projectId="project" act={async run => { await run(); }} busy />);
  expect((await screen.findByRole('alert')).textContent).toContain('does not have access');
  expect(screen.queryByRole('button', { name: /Revoke key/ })).toBeNull();
});
