'use client';

import { useEffect, useState, type FormEvent } from 'react';

export type Role = 'owner' | 'admin' | 'operator' | 'viewer';
export type Organization = { id: string; name: string; role: Role };
export type Member = { id: string; name: string; role: Role };
export type Invitation = { id: string; organizationName: string; role: Role };
export type Project = {
  id: string;
  name: string;
  organizationId: string;
  visibility: 'organization' | 'private';
  canWrite: boolean;
  canManage: boolean;
  canManageSharing?: boolean;
  assetTeam?: { id: string; name: string };
};
export type Selection = {
  org?: string;
  project?: string;
  file?: string;
  version?: string;
  workspace?: string;
  path?: string;
  kind?: string;
  team?: string;
};
export type Navigate = (location: Selection) => void;
export type Act = (action: () => Promise<void>) => Promise<void>;

export const roles: Role[] = ['owner', 'admin', 'operator', 'viewer'];
export const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
export function locationFor(selection: Selection) {
  const query = new URLSearchParams();
  for (const key of ['org', 'project', 'file', 'version', 'workspace', 'path', 'kind', 'team'] as const) {
    if (selection[key]) query.set(key, selection[key]);
  }
  return '/projects/' + (query.size ? '?' + query : '');
}

export function endpoint(action: string, values: Record<string, string | number | undefined> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  return '/api/connect/collaboration/' + action + '/' + (query.size ? '?' + query : '');
}

export class CollaborationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    const descriptions: Record<number, string> = {
      401: 'Sign in to open shared Projects.',
      403: 'Your account does not have access to this action.',
      404: 'This item is unavailable or your access has changed.',
      409: 'The item changed or has reached a limit. Refresh and try again.',
      413: 'This file is too large.',
      429: 'Too many requests. Try again in a moment.',
      503: 'Connect is unavailable. Try again later.'
    };
    const specific: Record<string, string> = {
      asset_key_limit: 'This Project has 32 active agent keys. Revoke an unused key before creating another.',
      last_owner: 'Assign another owner before removing the last owner.',
      account_unavailable: 'Enter an existing Connect account ID.',
      workspace_busy: 'Other folder requests are in progress. Try again shortly.',
      workspace_check_pending: 'This folder is being checked. Refresh folders shortly.',
      already_a_member: 'This account already belongs to the organization.',
      invalid_team_name: 'Enter a team name of 80 characters or fewer.',
      team_name_conflict: 'A team with this name already exists.',
      team_limit: 'This organization has reached its team limit.',
      team_assets_unavailable: 'Team assets are available to current members of this team.',
      team_lead_requires_operator: 'A Viewer can join a team as a member. Assign an organization role that permits writes before making them a lead.',
      invitation_conflict: 'Cancel the pending invitation before inviting this account with another role.',
      project_successor_required:
        'Choose a successor for the private Projects this member manages, then repeat your change.',
      invalid_file_path: 'Enter a relative Project path with a file name.',
      invalid_preview_url: 'Enter a complete HTTPS preview URL without credentials.',
      project_storage_limit: 'The Project has reached its file storage limit.',
      upload_expired: 'This upload expired. Retry to start a new transfer.',
      upload_not_ready: 'File storage could not verify the complete file. Retry the upload.',
      upload_limit: 'This Project has too many pending uploads. Finish an upload and try again.',
      file_version_limit: 'This file has reached its version limit.',
      file_folder_conflict: 'A file or folder already uses this path.',
      file_version_conflict: 'A newer version was published. Refresh and review it before publishing again.'
    };
    super(specific[code] ?? descriptions[status] ?? 'Check the details and try again.');
  }
}

export async function requestJson<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('collaboration-sign-in'));
    throw new CollaborationError(response.status, result.error);
  }
  return result as T;
}
export const post = <T = unknown>(action: string, body: unknown) => requestJson<T>(endpoint(action), body);
export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : 'Connect could not complete the request.';

export function useResource<T>(url: string | null, refresh: number) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: Error } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    requestJson<T>(url, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ url, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ url, error });
      });
    return () => controller.abort();
  }, [url, refresh]);
  return result && result.url === url ? result : { data: undefined, error: undefined };
}

export function submit(event: FormEvent<HTMLFormElement>, act: Act, action: (data: FormData) => Promise<void>) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  void act(async () => {
    await action(data);
    form.reset();
  });
}
