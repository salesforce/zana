import { useCallback, useEffect, useRef, useState } from 'react';
import { permissionModeSchema, supportedThreadPermissionDefault, type PermissionMode } from '@zana-ai/zcc-domain/thread-runtime';
import { useData } from '../../../store.js';
import { useThreads } from '../../../thread-store.js';
import { product } from '../../../lib/product-client.js';
import {
  describePermissionPolicy,
  interpretSettingsResult,
  permissionLabel,
  type PolicyActionId,
  type PolicyDescription,
  type PolicyNotice
} from '../../../lib/thread-permission-policy.js';
import { permissionModeOptionsFor } from './permission-mode-options.js';
import { useBooleanPreference } from '../../../lib/use-boolean-preference.js';
import { FULL_ACCESS_BY_DEFAULT, FULL_ACCESS_BY_DEFAULT_KEY } from '../../../lib/composer-permission-preference.js';
import { useComposerSession, useComposerSetting } from '../../composer/ComposerDraft.js';
import type { ComposerSession } from '../../composer/composer-session.js';

export interface PermissionConfirm {
  kind: 'restart';
  mode: PermissionMode;
  title: string;
  okLabel: string;
  cancelLabel: string;
}

/** Server-backed permission state of an existing thread (zana#772). */
export interface ThreadPermissionPolicyState {
  description: PolicyDescription;
  confirm: PermissionConfirm | null;
  runAction(id: PolicyActionId): void;
  confirmOk(): void;
  confirmCancel(): void;
}

interface LocalState {
  threadId: string | undefined;
  pending: PermissionMode | null;
  notice: PolicyNotice | null;
  confirm: { kind: 'restart'; mode: PermissionMode } | null;
  /** Revision of a stored outcome the person dismissed. */
  dismissed: number | null;
}
const EMPTY: LocalState = { threadId: undefined, pending: null, notice: null, confirm: null, dismissed: null };

export function useThreadPermissionMode({
  threadId,
  initialPermissionMode,
  supportedModes,
  session: suppliedSession,
  settingKey = 'permissionMode',
  hasPendingApproval = false
}: {
  threadId?: string;
  initialPermissionMode?: string | null;
  supportedModes?: readonly string[];
  session?: ComposerSession;
  settingKey?: string;
  /** An approval is waiting; widening to Full Access will cancel it. */
  hasPendingApproval?: boolean;
}) {
  const fallbackSession = useComposerSession(threadId ? JSON.stringify(['thread', threadId]) : undefined);
  const [saved, save, hasSaved] = useComposerSetting<PermissionMode | undefined>(suppliedSession ?? fallbackSession, settingKey, undefined);
  const [fullAccessByDefault] = useBooleanPreference(FULL_ACCESS_BY_DEFAULT_KEY, FULL_ACCESS_BY_DEFAULT);
  const sharedDefault = useData((state) => state.defaultThreadPermissionMode);
  const parsed = permissionModeSchema.safeParse(initialPermissionMode);
  // New agents prefer automatic review; saved threads keep their original policy.
  // Keep this preference while the catalog loads, then project onto offered modes below.
  const usesSharedDefault = !parsed.success && !threadId && !hasSaved && sharedDefault != null;
  const persisted = parsed.success ? parsed.data : threadId ? 'accept-edits' : sharedDefault ?? (fullAccessByDefault ? 'full' : 'auto');
  const [selected, setSelected] = useState<PermissionMode>(saved ?? persisted);

  // Detail arrives asynchronously after creation/navigation. Repeated polls of
  // the same saved value must not overwrite a choice the user is still making.
  useEffect(() => {
    setSelected(hasSaved && saved ? saved : persisted);
  }, [threadId, persisted, hasSaved, saved]);

  const offered = permissionModeOptionsFor(supportedModes ?? []);
  const unavailable = offered.length > 0 && !offered.some((row) => row.value === selected);
  // A saved pick that is no longer offered stays selected (the picker shows its
  // placeholder) so the error and the picker agree; defaults snap silently.
  const supportedDefault = usesSharedDefault ? supportedThreadPermissionDefault(selected, supportedModes ?? []) : undefined;
  const permissionMode = unavailable && !hasSaved ? (usesSharedDefault ? supportedDefault ?? selected : offered[0]!.value) : selected;
  const selectionError = unavailable && hasSaved
    ? 'The saved permission policy is unavailable. Choose an available policy before sending.'
    : unavailable && usesSharedDefault && !supportedDefault
      ? 'The default permission policy is unavailable. Choose an available policy before sending or change Default permissions in Settings → Composer.'
      : null;
  const view = useThreads((state) => (threadId ? state.threads.find((row) => row.id === threadId)?.permissionPolicy ?? null : null));
  const viewRef = useRef(view);
  viewRef.current = view;
  const [stored, setLocal] = useState<LocalState>(EMPTY);
  const local = stored.threadId === threadId ? stored : { ...EMPTY, threadId };
  const localRef = useRef(local);
  localRef.current = local;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const patch = useCallback((change: Partial<LocalState>) => {
    // A request that settles after the view moved to another thread must not overwrite that thread's state.
    if (threadIdRef.current !== threadId) return;
    setLocal((previous) => ({ ...(previous.threadId === threadId ? previous : EMPTY), threadId, ...change }));
  }, [threadId]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  /** A person's pick that only applies on the next message becomes the launch value for it. */
  const rememberDraft = useCallback((mode: PermissionMode) => { setSelected(mode); save(mode); }, [save]);

  const dispatch = useCallback(async (mode: PermissionMode, restart: boolean) => {
    if (!threadId) return;
    patch({ pending: mode, notice: null, confirm: null, dismissed: null });
    const revision = viewRef.current?.revision;
    let notice: PolicyNotice | null = null;
    try {
      if (restart) {
        // Ask about Full Access before stopping, so declining leaves the thread running. Main keeps the
        // confirmation for the follow-up call below, so the person sees one prompt.
        if (mode === 'full') {
          const confirm = await product.threads.updateSettings(threadId, { permissionMode: mode, confirmOnly: true });
          if (confirm.cancelled === true) {
            if (mounted.current) patch({ pending: null, notice: null });
            return;
          }
          // Only a confirmed grant lets the restart proceed; an error response leaves the thread running.
          if (confirm.confirmed !== true) {
            if (mounted.current) patch({ pending: null, notice: { mode, revision: revision ?? 0, error: 'Full Access could not be confirmed. Try again.' } });
            return;
          }
        }
        await product.threads.stop(threadId);
      }
      // Full Access is confirmed on a native dialog in Electron main (D7); the flag only tunes its copy.
      const raw = await product.threads.updateSettings(threadId, {
        permissionMode: mode,
        ...(revision !== undefined ? { expectedRevision: revision } : {}),
        ...(mode === 'full' && hasPendingApproval ? { hasPendingApproval: true } : {})
      });
      // Declined on the native prompt: nothing was sent, so no notice and no state change.
      if (raw.cancelled === true) {
        if (mounted.current) patch({ pending: null, notice: null });
        return;
      }
      const outcome = interpretSettingsResult(raw);
      if (outcome.kind === 'response') {
        useThreads.getState().applyPermissionPolicy(threadId, outcome.response.permissionPolicy);
        notice = { mode, revision: outcome.response.permissionPolicy?.revision ?? revision ?? 0, response: outcome.response };
        if (outcome.response.result.status === 'unsupported') rememberDraft(mode);
      } else if (outcome.kind === 'conflict') {
        useThreads.getState().applyPermissionPolicy(threadId, outcome.view);
        notice = {
          mode, revision: outcome.view?.revision ?? revision ?? 0,
          error: outcome.code === 'settings_applying'
            ? 'Another permission change is still applying. Try again in a moment.'
            : 'Permissions changed somewhere else. Choose again to continue.'
        };
      } else {
        notice = { mode, revision: revision ?? 0, error: outcome.message };
      }
    } catch (error) {
      notice = { mode, revision: revision ?? 0, error: error instanceof Error && error.message ? error.message : 'The permission change could not be sent.' };
    }
    if (mounted.current) patch({ pending: null, notice });
  }, [threadId, patch, rememberDraft, hasPendingApproval]);

  const setPermissionMode = useCallback((value: string) => {
    const next = permissionModeSchema.safeParse(value);
    if (!next.success) return;
    if (!threadId) { setSelected(next.data); save(next.data); return; }
    const current = viewRef.current;
    if (localRef.current.pending || current?.status === 'applying') return;
    if (current && !current.unconfirmed && current.status === 'applied' && current.applied === next.data) return;
    // D7: a switch to Full Access is confirmed on a native dialog in main, so there is no second prompt here.
    void dispatch(next.data, false);
  }, [threadId, save, patch, dispatch]);

  const fallbackMode: PermissionMode | null = hasSaved && saved ? saved : parsed.success ? parsed.data : null;
  const shownView = view && local.dismissed === view.revision && view.status !== 'applying' ? { ...view, status: 'applied' as const } : view;
  const description = describePermissionPolicy({ view: shownView, pending: local.pending, notice: local.notice, fallbackMode });
  const retryMode = local.notice?.mode ?? view?.requested ?? null;

  const policy: ThreadPermissionPolicyState | null = threadId ? {
    description,
    confirm: local.confirm ? confirmCopy(local.confirm) : null,
    runAction(id) {
      if (id === 'dismiss') { patch({ notice: null, dismissed: view?.revision ?? null }); return; }
      if (!retryMode) return;
      if (id === 'restart') { patch({ confirm: { kind: 'restart', mode: retryMode } }); return; }
      patch({ notice: null, dismissed: null });
      setPermissionMode(retryMode);
    },
    confirmOk() {
      const pending = local.confirm;
      if (pending) void dispatch(pending.mode, pending.kind === 'restart');
    },
    confirmCancel() { patch({ confirm: null }); }
  } : null;

  const serverManaged = Boolean(threadId && view);
  return {
    // With an acknowledged policy row, sends inherit it (R8); an explicit mode would be a D8 mismatch.
    permissionMode,
    sendPermissionMode: serverManaged ? undefined : permissionMode,
    setPermissionMode,
    selectionError: serverManaged ? null : selectionError,
    policy
  };
}

function confirmCopy(pending: { kind: 'restart'; mode: PermissionMode }): PermissionConfirm {
  const label = permissionLabel(pending.mode);
  return {
    ...pending,
    title: `This stops the current step and discards its unfinished output, then continues with ${label}. Your messages and files stay.`,
    okLabel: 'Restart and apply',
    cancelLabel: 'Cancel'
  };
}
