import { describe, expect, it } from 'vitest';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import type { Project } from '@zana-ai/zcc-domain/product';
import {
  bootstrapOutcome,
  composerBootstrapErrorMessage,
  composerHostActionChipLabel,
  composerHostsForProject,
  composerRemoteHostBadge,
  hostPickerDescription,
  hostPickerLabel,
  isForeignExecutionHost,
  PAIRING_DOOR_ERROR,
  DAEMON_UNRESPONSIVE_ERROR,
  resolveComposerHostAction,
  shortHostName,
  shouldBlockComposerSend,
  shouldShowHostPicker
} from './composer-host-status.js';

function host(patch: Partial<Host> & Pick<Host, 'id' | 'name'>): Host {
  return {
    type: 'persistent',
    status: 'connected',
    maxPermissionMode: 'full',
    lastSeenAt: 1,
    lastRejectedProtocolVersion: null,
    isPrimary: false,
    canRepairViaSsh: false,
    createdAt: 1,
    updatedAt: 1,
    ...patch
  };
}

const primary = host({ id: 'h-primary', name: 'Laptop', isPrimary: true });
const remoteHost = host({
  id: 'h-remote',
  name: 'Devbox',
  status: 'disconnected',
  canRepairViaSsh: true
});

const sshProject: Project = {
  id: 'p-ssh',
  name: 'Remote app',
  path: '/tmp/placeholder',
  createdAt: 1,
  lastActiveAt: 1,
  remote: { host: 'devbox', user: 'me' }
};

describe('composer host status', () => {
  it('offers Install on an unbound SSH project and blocks send', () => {
    const action = resolveComposerHostAction({
      hosts: [primary],
      project: sshProject,
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toMatchObject({ kind: 'install', label: 'Install' });
    expect(shouldBlockComposerSend(action, sshProject)).toBe(true);
    expect(shouldShowHostPicker([primary], sshProject)).toBe(false);
    expect(shouldShowHostPicker([primary, remoteHost], sshProject)).toBe(false);
    expect(composerRemoteHostBadge({ project: sshProject, host: primary })).toBeNull();
    expect(composerHostActionChipLabel(action)).toBe('Install host daemon');
  });

  it('offers install for an SSH remote with a loopback or absent public URL', () => {
    for (const publicAppUrl of ['http://127.0.0.1:8780', null, undefined]) {
      const action = resolveComposerHostAction({ hosts: [primary], project: sshProject, publicAppUrl });
      expect(action).toMatchObject({ kind: 'install', label: 'Install' });
      expect(shouldBlockComposerSend(action, sshProject)).toBe(true);
      expect(composerHostActionChipLabel(action)).toBe('Install host daemon');
    }
  });

  it('offers install when the bound remote host row is gone', () => {
    const project = { ...sshProject, hostId: 'h-missing' };
    const action = resolveComposerHostAction({
      hosts: [primary],
      project,
      selectedHostId: 'h-primary',
      publicAppUrl: 'http://127.0.0.1:8780'
    });
    expect(action).toMatchObject({ kind: 'install' });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
    expect(composerHostActionChipLabel(action)).toBe('Install host daemon');
    expect(composerRemoteHostBadge({ project, host: primary })).toBeNull();
    expect(composerRemoteHostBadge({ project })).toBeNull();
  });

  it('does not offer this machine for a bound SSH project', () => {
    const project = {
      ...sshProject,
      hostId: 'h-remote',
      remote: { host: 'devbox', user: 'me', remotePath: '/src' }
    };
    const action = resolveComposerHostAction({
      hosts: [primary, remoteHost],
      project,
      selectedHostId: 'h-primary',
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toMatchObject({ kind: 'fix', hostId: 'h-remote', label: 'Fix' });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
    expect(shouldShowHostPicker([primary, remoteHost], project)).toBe(false);
    expect(composerHostsForProject([primary, remoteHost, host({ id: 'h-other', name: 'Other' })], project))
      .toEqual([remoteHost]);
    expect(composerRemoteHostBadge({ project, host: remoteHost })).toEqual({
      status: 'offline'
    });
    expect(hostPickerLabel(remoteHost, project)).toBe('Remote machine');
    expect(hostPickerDescription(remoteHost, project)).toBe('Devbox · Offline');
  });

  it('shows an online badge when the bound daemon is connected', () => {
    const online = host({ id: 'h-remote', name: 'Devbox', status: 'connected' });
    const project = {
      ...sshProject,
      hostId: 'h-remote',
      remote: { host: 'devbox', user: 'me', remotePath: '/src' }
    };
    const action = resolveComposerHostAction({
      hosts: [primary, online],
      project,
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toEqual({ kind: 'ready' });
    expect(shouldBlockComposerSend(action, project)).toBe(false);
    expect(composerRemoteHostBadge({ project, host: online })).toEqual({
      status: 'online'
    });
  });

  it('blocks send when the remote machine is selected and offline', () => {
    const project = { ...sshProject, hostId: 'h-remote' };
    const action = resolveComposerHostAction({
      hosts: [primary, remoteHost],
      project,
      selectedHostId: 'h-remote',
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toMatchObject({ kind: 'fix', hostId: 'h-remote', label: 'Fix' });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
  });

  it('asks to pick SSH when an enrolled host cannot be repaired yet', () => {
    const offline = host({ id: 'h-remote', name: 'Devbox', status: 'disconnected' });
    const project: Project = {
      id: 'p-enrolled',
      name: 'On box',
      path: '/home/me/app',
      createdAt: 1,
      lastActiveAt: 1,
      hostId: 'h-remote'
    };
    const action = resolveComposerHostAction({
      hosts: [primary, offline],
      project,
      selectedHostId: 'h-remote',
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toMatchObject({ kind: 'fix', needsSshPick: true });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
  });

  it('offers Fix on an enrolled offline host even without a public app URL', () => {
    const project: Project = {
      id: 'p-enrolled',
      name: 'On box',
      path: '/home/me/app',
      createdAt: 1,
      lastActiveAt: 1,
      hostId: 'h-remote'
    };
    const action = resolveComposerHostAction({
      hosts: [primary, remoteHost],
      project,
      selectedHostId: 'h-remote',
      publicAppUrl: 'http://127.0.0.1:8780'
    });
    expect(action).toMatchObject({ kind: 'fix', hostId: 'h-remote', label: 'Fix' });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
    expect(composerHostActionChipLabel(action)).toBe('Fix connection');
  });

  it('offers Fix and blocks send when an enrolled host is offline', () => {
    const project: Project = {
      id: 'p-enrolled',
      name: 'On box',
      path: '/home/me/app',
      createdAt: 1,
      lastActiveAt: 1,
      hostId: 'h-remote'
    };
    const action = resolveComposerHostAction({
      hosts: [primary, remoteHost],
      project,
      selectedHostId: 'h-remote',
      publicAppUrl: 'https://machine.example.com'
    });
    expect(action).toMatchObject({ kind: 'fix', hostId: 'h-remote', label: 'Fix' });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
    expect(shouldShowHostPicker([primary, remoteHost], project)).toBe(true);
  });

  it('hides the picker for a single connected primary on a local project', () => {
    expect(shouldShowHostPicker([primary])).toBe(false);
    expect(resolveComposerHostAction({ hosts: [primary] }).kind).toBe('ready');
  });

  it('blocks when this machine’s daemon is offline', () => {
    const action = resolveComposerHostAction({
      hosts: [{ ...primary, status: 'disconnected' }]
    });
    expect(action.kind).toBe('restart');
    expect(composerHostActionChipLabel(action)).toBe('Restart host daemon');
    expect(shouldBlockComposerSend(action)).toBe(true);
  });

  it('offers local recovery even when another machine is connected', () => {
    expect(resolveComposerHostAction({ hosts: [{ ...primary, status: 'disconnected' }, { ...remoteHost, status: 'connected' }] }))
      .toMatchObject({ kind: 'restart' });
  });

  it('does not require the primary daemon to repair or use a remote machine', () => {
    const offlinePrimary = { ...primary, status: 'disconnected' as const };
    const project = { ...sshProject, hostId: remoteHost.id };
    expect(resolveComposerHostAction({ hosts: [offlinePrimary, remoteHost], project })).toMatchObject({ kind: 'fix', hostId: remoteHost.id });
    expect(resolveComposerHostAction({ hosts: [offlinePrimary, { ...remoteHost, status: 'connected' }], project })).toEqual({ kind: 'ready' });
    expect(resolveComposerHostAction({ hosts: [offlinePrimary], project: sshProject })).toMatchObject({ kind: 'install' });
  });

  it('blocks a selected secondary checkout after disconnection or removal', () => {
    const online = { ...remoteHost, status: 'connected' as const };
    const project = { ...sshProject, remote: undefined, sources: [{ id: 'extra', hostId: online.id, path: '/build', createdAt: 1 }] };
    const input = { project, hosts: [primary, online], selectedHostId: online.id };
    expect(resolveComposerHostAction(input).kind).toBe('ready');
    expect(resolveComposerHostAction({ ...input, hosts: [primary, remoteHost] }).kind).toBe('fix');
    expect(resolveComposerHostAction({ ...input, project: { ...project, sources: [] } }).kind).toBe('blocked');
    expect(resolveComposerHostAction({ ...input, hosts: [primary] }).kind).toBe('blocked');
  });

  it('never turns missing registration or a foreign checkout into local recovery', () => {
    expect(resolveComposerHostAction({ hosts: [] })).toMatchObject({ kind: 'blocked' });
    expect(resolveComposerHostAction({ hosts: [primary], selectedHostId: 'missing' })).toMatchObject({ kind: 'blocked' });
    expect(resolveComposerHostAction({ hosts: [{ ...primary, status: 'disconnected' }, remoteHost],
      project: { ...sshProject, remote: undefined, hostId: remoteHost.id }, selectedHostId: primary.id })).toMatchObject({ kind: 'blocked' });
    expect(resolveComposerHostAction({ hosts: [remoteHost] })).toMatchObject({ kind: 'fix', hostId: remoteHost.id });
  });

  it('labels this machine and online/offline status', () => {
    expect(shortHostName('dev-host.example.test')).toBe('dev-host');
    expect(shortHostName('MacBook-Pro.local')).toBe('MacBook-Pro');
    expect(shortHostName('10.0.0.5')).toBe('10.0.0.5');
    expect(shortHostName('fe80::1')).toBe('fe80::1');
    expect(shortHostName('Laptop')).toBe('Laptop');
    expect(shortHostName('')).toBe('');
    expect(hostPickerLabel(primary)).toBe('Primary machine');
    expect(hostPickerDescription(primary)).toBe('Laptop · Online');
    expect(hostPickerLabel(host({
      id: 'h-fqdn',
      name: 'dev-host.example.test',
      isPrimary: true
    }))).toBe('Primary machine');
    expect(hostPickerDescription(host({
      id: 'h-fqdn',
      name: 'dev-host.example.test',
      isPrimary: true
    }))).toBe('dev-host · Online');
    expect(hostPickerLabel(remoteHost)).toBe('Devbox');
    expect(hostPickerDescription(remoteHost)).toBe('Offline');
    expect(composerHostActionChipLabel({ kind: 'ready' })).toBeNull();
    expect(composerHostActionChipLabel({ kind: 'blocked', reason: 'down' })).toBe('Unavailable');
    expect(composerHostActionChipLabel({
      kind: 'blocked',
      needsPublicUrl: true,
      hostId: 'h-remote',
      reason: 'Set a public app URL'
    })).toBe('Set URL');
  });

  it('lets Default Project run on another connected machine', () => {
    const scratch: Project = {
      id: 'p-scratch',
      name: 'Default Project',
      path: '/Users/me/zcc-workspace',
      createdAt: 1,
      lastActiveAt: 1,
      quickAgent: true
    };
    const online = host({ id: 'h-remote', name: 'limited-pony', status: 'connected' });
    const action = resolveComposerHostAction({
      hosts: [primary, online],
      project: scratch,
      selectedHostId: 'h-remote'
    });
    expect(action).toEqual({ kind: 'ready' });
    expect(shouldBlockComposerSend(action, scratch)).toBe(false);
    expect(isForeignExecutionHost(scratch, [primary, online], 'h-remote')).toBe(true);
    expect(isForeignExecutionHost(scratch, [primary, online], 'h-primary')).toBe(false);
  });

  it('blocks a local project aimed at another machine', () => {
    const project: Project = {
      id: 'p-local',
      name: 'App',
      path: '/Users/me/app',
      createdAt: 1,
      lastActiveAt: 1
    };
    const online = host({ id: 'h-remote', name: 'limited-pony', status: 'connected' });
    const action = resolveComposerHostAction({
      hosts: [primary, online],
      project,
      selectedHostId: 'h-remote'
    });
    expect(action).toMatchObject({
      kind: 'blocked',
      reason: 'This project lives on Laptop. Add a folder on limited-pony first.'
    });
    expect(shouldBlockComposerSend(action, project)).toBe(true);
    expect(isForeignExecutionHost(project, [primary, online], 'h-remote')).toBe(true);
  });

  it('maps pairing-door failures to retry-in-place copy', () => {
    expect(composerBootstrapErrorMessage({
      code: 'join_expired',
      message: 'The pairing join window has closed. Reopen Add a machine so this laptop can renew the window, then try again.'
    })).toBe(PAIRING_DOOR_ERROR);
    expect(composerBootstrapErrorMessage({
      code: 'daemon_unresponsive',
      message: 'host abc did not connect'
    })).toBe(DAEMON_UNRESPONSIVE_ERROR);
    expect(composerBootstrapErrorMessage({
      code: 'ssh_identity_required',
      message: 'Pick SSH'
    })).toBe('Pick SSH');
    expect(PAIRING_DOOR_ERROR).toContain('Retry,');
    expect(PAIRING_DOOR_ERROR).not.toContain('Retry Install');
    expect(PAIRING_DOOR_ERROR).not.toContain('Add a machine');
  });

  it('reads done and error events from bootstrap NDJSON', () => {
    expect(bootstrapOutcome([
      { type: 'log', message: 'Installing…' },
      { type: 'done', hostId: 'h-1' }
    ])).toEqual({ ok: true, hostId: 'h-1' });
    expect(bootstrapOutcome([
      { type: 'error', code: 'ssh_identity_required', message: 'Pick SSH', pairingCommand: 'curl …' }
    ])).toEqual({
      ok: false,
      code: 'ssh_identity_required',
      message: 'Pick SSH',
      pairingCommand: 'curl …'
    });
  });
});

it('carries the blocking attempt through a failed bootstrap outcome', () => {
  const error = { type: 'error', code: 'connection_preparation_failed', message: 'Already preparing', retryPreparationId: 'attempt-id' };
  expect(bootstrapOutcome([error])).toEqual({ ok: false, code: error.code, message: error.message, retryPreparationId: error.retryPreparationId });
  expect(bootstrapOutcome([error, { type: 'done', hostId: 'box' }])).toEqual({ ok: true, hostId: 'box' });
});
