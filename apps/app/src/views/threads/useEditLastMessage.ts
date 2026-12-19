import { useEffect, useRef } from 'react';
import {
  clearMessageEditRequest,
  registerEditLastHandler,
  requestMessageEdit,
  resolveEditLastMessage
} from '../../lib/edit-last-message.js';
import { useUi } from '../../store.js';

type EditLastRows = Parameters<typeof resolveEditLastMessage>[0];

/** Handles Ctrl+Up for the last sent message: opens that row's editor, or says why it cannot. */
export function useEditLastMessage(threadId: string | undefined, rows: EditLastRows, threadIdle: boolean): void {
  const latest = useRef({ rows, threadIdle });
  latest.current = { rows, threadIdle };
  useEffect(() => {
    if (!threadId) return undefined;
    const unregister = registerEditLastHandler('message', threadId, () => {
      const target = resolveEditLastMessage(latest.current.rows, latest.current.threadIdle);
      if (!target.ok) {
        useUi.getState().pushToast(target.reason, 'info');
        return true;
      }
      requestMessageEdit(threadId, target.rowId);
      return true;
    });
    return () => {
      unregister();
      clearMessageEditRequest(threadId);
    };
  }, [threadId]);
}
