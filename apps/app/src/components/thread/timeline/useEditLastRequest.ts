import { useEffect, useRef } from 'react';
import { consumeMessageEditRequest, useMessageEditRequested } from '../../../lib/edit-last-message.js';

/** Opens a message row's editor when Ctrl+Up asked for this row. The editor's textarea autofocuses, which scrolls it into view. */
export function useEditLastRequest(threadId: string | undefined, rowId: string, open: () => void): void {
  const requested = useMessageEditRequested(threadId, rowId);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (requested && threadId && consumeMessageEditRequest(threadId, rowId)) openRef.current();
  }, [requested, threadId, rowId]);
}
