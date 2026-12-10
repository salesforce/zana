import { describe, expect, it } from 'vitest';
import {
  COMPOSER_NEW_PROJECT_LABEL,
  COMPOSER_NEW_PROJECT_VALUE,
  COMPOSER_NO_PROJECT_LABEL,
  COMPOSER_NO_PROJECT_VALUE,
  composerProjectPickerRows,
  composerProjectRemoteDescription,
  resolveComposerProjectPickerChange
} from './composer-project-picker.js';
import { DEFAULT_COMPOSER_WORKSPACE_LABEL, SCRATCH_WORKSPACE_NAME } from './composer-project-default.js';
import { picklistOptionVisible } from './ui/PopoverPicklist.js';

const alpha = { id: 'alpha', name: 'alpha-repo' };
const scratch = { id: 'scratch-1', name: SCRATCH_WORKSPACE_NAME, quickAgent: true };
const coreRepo = { id: 'core-repo', name: 'zana-command-center' };
const remoteBox = {
  id: 'pony',
  name: 'limited-pony',
  remote: { host: 'limited-pony', user: 'example-user' }
};

describe('composerProjectRemoteDescription', () => {
  it('labels SSH-backed projects with host, and skips local ones', () => {
    expect(composerProjectRemoteDescription(remoteBox)).toBe('Remote · example-user@limited-pony');
    expect(composerProjectRemoteDescription({ remote: { host: 'devbox' } })).toBe('Remote · devbox');
    expect(composerProjectRemoteDescription({ hostId: 'h-remote' })).toBe('Remote machine');
    expect(composerProjectRemoteDescription({ remote: undefined })).toBeUndefined();
    expect(composerProjectRemoteDescription(undefined)).toBeUndefined();
  });
});

describe('composerProjectPickerRows', () => {
  it('lists projects then New project and Do not work in a project', () => {
    expect(composerProjectPickerRows([alpha, scratch, coreRepo])).toEqual([
      { value: 'scratch-1', label: DEFAULT_COMPOSER_WORKSPACE_LABEL },
      { value: 'alpha', label: 'alpha-repo' },
      { value: 'core-repo', label: 'zana-command-center' },
      {
        value: COMPOSER_NEW_PROJECT_VALUE,
        label: COMPOSER_NEW_PROJECT_LABEL,
        sticky: true,
        action: 'new-project'
      },
      {
        value: COMPOSER_NO_PROJECT_VALUE,
        label: COMPOSER_NO_PROJECT_LABEL,
        sticky: true,
        action: 'no-project'
      }
    ]);
  });

  it('marks remote projects so the list and search can tell them apart', () => {
    const rows = composerProjectPickerRows([alpha, remoteBox]);
    expect(rows.find((row) => row.value === 'pony')).toEqual({
      value: 'pony',
      label: 'limited-pony',
      remote: true,
      description: 'Remote · example-user@limited-pony'
    });
    expect(rows.find((row) => row.value === 'alpha')?.remote).toBeUndefined();
    expect(composerProjectPickerRows([{ id: 'on-host', name: 'app', hostId: 'h-remote' }])[0]).toEqual({
      value: 'on-host',
      label: 'app',
      remote: true,
      description: 'Remote machine'
    });
    expect(picklistOptionVisible(
      { label: 'limited-pony', description: 'Remote · example-user@limited-pony' },
      'remote'
    )).toBe(true);
    expect(picklistOptionVisible({ label: 'alpha-repo' }, 'remote')).toBe(false);
  });
});

describe('resolveComposerProjectPickerChange', () => {
  it('opens the folder picker for New project', () => {
    expect(resolveComposerProjectPickerChange(COMPOSER_NEW_PROJECT_VALUE, [scratch, coreRepo])).toEqual({
      type: 'new-project'
    });
  });

  it('maps no-project to zcc-workspace', () => {
    expect(resolveComposerProjectPickerChange(COMPOSER_NO_PROJECT_VALUE, [coreRepo, scratch, alpha])).toEqual({
      type: 'project',
      projectId: 'scratch-1'
    });
  });

  it('falls through to an empty id when scratch is not registered yet', () => {
    expect(resolveComposerProjectPickerChange(COMPOSER_NO_PROJECT_VALUE, [coreRepo, alpha])).toEqual({
      type: 'project',
      projectId: ''
    });
  });

  it('keeps a concrete project selection', () => {
    expect(resolveComposerProjectPickerChange('core-repo', [scratch, coreRepo])).toEqual({
      type: 'project',
      projectId: 'core-repo'
    });
  });
});
