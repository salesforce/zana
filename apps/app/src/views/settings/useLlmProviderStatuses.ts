import { useCallback, useEffect, useRef, useState } from 'react';
import type { LlmProviderStatus } from '@zana-ai/zcc-domain/product';
import { product } from '../../lib/product-client.js';

/**
 * Which providers can run background prompts now. `statuses` is null until the first answer and
 * empty when that first check fails. A refresh keeps the last list until, and unless, it succeeds.
 * Checks never overlap: a refresh during one runs once more after it, since a login may be newer.
 */
export function useLlmProviderStatuses(): {
  statuses: readonly LlmProviderStatus[] | null;
  refresh: () => void;
} {
  const [statuses, setStatuses] = useState<readonly LlmProviderStatus[] | null>(null);
  const mounted = useRef(false);
  const pending = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(() => {
    if (pending.current) {
      again.current = true;
      return;
    }
    pending.current = true;
    product.llmPrompts
      .providers()
      .then((next) => {
        if (!mounted.current) return;
        // Keep the same array when nothing changed, so an open menu keeps its highlighted row.
        setStatuses((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
      })
      .catch(() => {
        if (mounted.current) setStatuses((last) => last ?? []);
      })
      .finally(() => {
        pending.current = false;
        if (again.current && mounted.current) {
          again.current = false;
          refresh();
        }
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  return { statuses, refresh };
}
