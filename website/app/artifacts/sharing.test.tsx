// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Publisher } from './publisher';
import { Viewer } from './share/[id]/viewer';

const base = '/api/connect/artifacts/';
const org = { id: 'studio', name: 'Studio', role: 'admin' };
const account = { accountId: 'owner', organizations: [org, { id: 'other', name: 'Other', role: 'member' }] };
const active = { id: 'doc', title: 'Release', activated_at: 1 };
const unfinished = { id: 'pending', title: 'Pending' };
const archived = { id: 'old', title: 'Old snapshot', revoked_at: 2 };
const owner = { id: 'owner', name: 'Owner', role: 'admin' };
const editor = { id: 'editor', name: 'Editor', role: 'admin', guestEnabled: true };
const viewer = { id: 'reader', role: 'member', mailbox: 'reader@example.test' };
const json = (value: unknown, status = 200) => Response.json(value, { status });

type Exchange = (path: string, body?: Record<string, unknown>) => Response | Promise<Response>;
function api(exchange: Exchange) {
  const request = vi.fn(async (url: string, options: RequestInit) => {
    expect(options.cache).toBe('no-store');
    const path = url.slice(base.length).replace(/\/(\?|$)/, '$1');
    if (options.body === undefined) return exchange(path);
    expect(options.method).toBe('POST');
    expect(options.headers).toEqual({ 'content-type': 'application/json' });
    return exchange(path, JSON.parse(String(options.body)));
  });
  vi.stubGlobal('fetch', request);
  return request;
}

function button(name: string) { return screen.getByRole('button', { name, exact: true }); }
function change(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }
function submit(name: string) { fireEvent.submit(button(name).closest('form')!); }

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  [503, undefined, 'Hosted artifact sharing is unavailable'],
  [422, 'invalid_recipient', 'Enter valid email addresses'],
  [409, 'conflict', 'This change conflicts'],
  [500, 'unexpected', 'Could not complete the request']
])('shows actionable errors from the sharing API (%s)', async (status, code, message) => {
  api(() => json(code ? { error: code } : {}, status));
  render(<Publisher googleEnabled={false} />);
  expect((await screen.findByRole('alert')).textContent).toContain(message);
});

it.each([true, false])('offers only configured identity providers when signed out (Google %s)', async googleEnabled => {
  api(() => json({ error: 'unauthorized' }, 401));
  render(<Publisher googleEnabled={googleEnabled} />);
  expect((await screen.findByRole('link', { name: 'Continue with GitHub' })).getAttribute('href')).toContain('%2Fartifacts%2F');
  expect(Boolean(screen.queryByRole('link', { name: 'Continue with Google' }))).toBe(googleEnabled);
  expect(screen.queryByRole('button', { name: 'Publish link' })).toBeNull();
});

it('publishes personal and organization snapshots, manages grants and preserves request identity on retry', async () => {
  let organizations = account.organizations;
  let publications = [active, unfinished, archived];
  let members = [owner, editor, viewer];
  let grants: Array<{ id: string; mailbox?: string; member_id?: string; revoked_at?: number }> = [
    { id: 'grant', mailbox: 'recipient@example.test' }, { id: 'former', member_id: 'former-user', revoked_at: 1 }
  ];
  const published: Record<string, unknown>[] = [];
  const writes: Array<[string, Record<string, unknown>]> = [];
  api((path, body) => {
    if (body) writes.push([path, body]);
    if (path === 'organizations') {
      if (body) organizations = [...organizations, { id: 'new', name: String(body.name), role: 'admin' }];
      return json({ ...account, organizations });
    }
    if (path === 'publications') return json({ publications });
    if (path === 'members?id=studio') return json({ members });
    if (path === 'members/revoke?id=studio') {
      members = members.filter(member => member.id !== body?.userId);
      return json({});
    }
    if (path === 'members?id=other') return json({ members: [] });
    if (path === 'publish' && body) {
      published.push(body);
      if (published.length === 1) return json({}, 503);
      return json({ id: 'new-share' });
    }
    if (path === 'grants?id=doc') return json({ grants });
    if (path === 'revoke?id=doc') {
      if (body?.grantId) grants = grants.map(grant => grant.id === body.grantId ? { ...grant, revoked_at: 5 } : grant);
      else publications = publications.map(pub => pub.id === 'doc' ? { ...pub, revoked_at: 5 } : pub);
      return json({});
    }
    throw new Error(`Unexpected sharing operation ${path}`);
  });
  const read = FormData.prototype.get;
  const file = vi.spyOn(FormData.prototype, 'get');
  let chosen = new File([], 'empty.md');
  file.mockImplementation(function (this: FormData, key: string) {
    return key === 'snapshot' ? chosen : read.call(this, key);
  });

  render(<Publisher googleEnabled />);
  await screen.findByRole('link', { name: 'Release' });
  expect(screen.getByText(/Pending.*Upload incomplete/)).toBeTruthy();
  expect(screen.getByText(/Old snapshot.*Revoked/)).toBeTruthy();
  submit('Publish link');
  expect((await screen.findByRole('alert')).textContent).toContain('up to 1 MiB');
  chosen = new File(['binary'], 'report.exe');
  submit('Publish link');
  expect((await screen.findByRole('alert')).textContent).toContain('Choose an HTML or Markdown file.');
  chosen = new File(['# Release notes'], 'release.md');
  submit('Publish link');
  expect((await screen.findByRole('alert')).textContent).toContain('Choose at least one recipient');
  change('Invited email addresses', 'first@example.test, second@example.test');
  submit('Publish link');
  await screen.findByText(/unavailable/);
  submit('Publish link');
  expect((await screen.findByRole('link', { name: 'Open shared snapshot' })).getAttribute('href')).toBe('/artifacts/share/new-share/');
  expect(published).toHaveLength(2);
  expect(published[0]).toEqual(published[1]);
  expect(published[0]).toMatchObject({ format: 'md', recipients: ['first@example.test', 'second@example.test'] });

  fireEvent.click(screen.getByRole('radio', { name: 'Studio' }));
  const invitees = await screen.findByRole('group', { name: 'Invited members' });
  fireEvent.click(await within(invitees).findByRole('checkbox', { name: /Editor/ }));
  expect(within(invitees).getByRole('checkbox', { name: /reader.*email verification/i })).toBeTruthy();
  chosen = new File(['<p>Release</p>'], 'release.html');
  submit('Publish link');
  await waitFor(() => expect(published).toHaveLength(3));
  expect(published[2]).toMatchObject({ format: 'html', organizationId: 'studio', recipients: ['editor'] });

  change('Member account ID', 'new-member');
  change('Approved guest email', 'member@example.test');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Grant admin access' }));
  submit('Save member');
  await waitFor(() => expect(writes).toContainEqual(['members?id=studio', { userId: 'new-member', email: 'member@example.test', role: 'admin' }]));
  submit('Save member');
  await waitFor(() => expect(writes).toContainEqual(['members?id=studio', { userId: '', email: '', role: 'member' }]));

  const release = screen.getByRole('link', { name: 'Release' }).closest('div')!;
  fireEvent.click(within(release).getByRole('button', { name: 'Manage access' }));
  expect(await within(release).findByText(/former-user.*Revoked/)).toBeTruthy();
  fireEvent.click(within(release).getByRole('button', { name: 'Revoke recipient' }));
  expect(await within(release).findByText(/recipient@example.test.*Revoked/)).toBeTruthy();
  fireEvent.click(within(release).getByRole('button', { name: 'Revoke link' }));
  expect(await screen.findByText(/Release.*Revoked/)).toBeTruthy();

  const list = screen.getByRole('heading', { name: 'Studio', exact: true }).parentElement!;
  const memberRow = (text: RegExp) => within(list).getAllByRole('listitem').find(row => text.test(row.textContent ?? ''))!;
  fireEvent.click(within(memberRow(/reader/)).getByRole('button', { name: 'Remove member' }));
  await waitFor(() => expect(memberRow(/reader/)).toBeUndefined());
  fireEvent.click(within(memberRow(/Owner/)).getByRole('button', { name: 'Remove member' }));
  await screen.findByLabelText('Invited email addresses');
  change('Organization name', 'New org');
  submit('Create organization');
  await screen.findByRole('radio', { name: 'New org' });
  fireEvent.click(screen.getByRole('radio', { name: 'Other' }));
  expect(screen.queryByRole('button', { name: 'Save member' })).toBeNull();
});

it('handles an empty list and a failed or cancelled membership refresh', async () => {
  let resolveMembers!: (value: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveMembers = resolve; });
  api((path) => {
    if (path === 'organizations') return json(account);
    if (path === 'publications') return json({ publications: [] });
    if (path === 'members?id=studio') return delayed;
    return json({}, 503);
  });
  render(<Publisher googleEnabled={false} />);
  await screen.findByText('No published links.');
  fireEvent.click(screen.getByRole('radio', { name: 'Studio' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Other' }));
  await screen.findByRole('alert');
  await act(async () => { resolveMembers(json({ members: [editor] })); });
  expect(screen.queryByRole('checkbox', { name: /Editor/ })).toBeNull();
});

it('requires email verification, validates access again on download, and renders a sandboxed snapshot', async () => {
  let verified = false;
  let expired = false;
  let format: 'html' | 'md' = 'md';
  api((path, body) => {
    if (path === 'share/doc/code') return body?.email ? json({ attempt: 'attempt-id' }) : json({}, 422);
    if (path === 'share/doc/verify') {
      if (body?.attempt !== 'attempt-id' || body?.code !== '12345678') return json({}, 403);
      verified = true;
      return json({});
    }
    if (path === 'share/doc' && verified && !expired) return json({ title: 'Release: notes', format, content: format === 'md' ? '**Private**' : '<p>Private</p>' });
    return json({}, 404);
  });
  render(<Viewer id="doc" googleEnabled />);
  expect(screen.getByRole('status').textContent).toContain('Checking access');
  expect((await screen.findByRole('link', { name: 'Sign in with Google' })).getAttribute('href')).toContain('%2Fartifacts%2Fshare%2Fdoc%2F');
  submit('Email me a code');
  await screen.findByText(/Could not request a code/);
  change('Email address', 'guest@example.test');
  submit('Email me a code');
  await screen.findByLabelText('Verification code');
  fireEvent.click(button('Use a different email'));
  change('Email address', 'guest@example.test');
  submit('Email me a code');
  await screen.findByLabelText('Verification code');
  change('Verification code', '00000000');
  submit('Open artifact');
  await screen.findByText(/That code could not open the artifact/);
  change('Verification code', '12345678');
  submit('Open artifact');
  const iframe = await screen.findByTitle('Release: notes');
  expect(iframe.getAttribute('sandbox')).toBe('');
  expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(iframe.getAttribute('srcdoc')).toContain('<strong>Private</strong>');

  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('Release_ notes.md');
  });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(button('Download snapshot')); });
  expect(create).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:fixture');
  vi.useRealTimers();
  expired = true;
  fireEvent.click(button('Download snapshot'));
  await screen.findByText(/no longer have access/);
  expect(download).toHaveBeenCalledOnce();
  cleanup();

  expired = false;
  format = 'html';
  render(<Viewer id="doc" googleEnabled={false} />);
  const html = await screen.findByTitle('Release: notes');
  expect(html.getAttribute('sandbox')).toBe('allow-scripts');
  expect(html.getAttribute('srcdoc')).toContain("default-src 'none'");
  expect(html.getAttribute('srcdoc')).toContain('<p>Private</p>');
});

it('does not request verification when the artifact service is unavailable', async () => {
  api(() => json({}, 503));
  render(<Viewer id="doc" googleEnabled={false} />);
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Email me a code' })).toBeNull();
});
