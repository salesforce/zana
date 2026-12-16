import { useEffect, useState } from 'react';
import type { HarnessAdapterDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import { product } from '../lib/product-client.js';

// Many rows mounting together share one request; nothing is kept once it settles.
let inflight: Promise<HarnessAdapterDescriptor[]> | undefined;
function loadDescriptors(): Promise<HarnessAdapterDescriptor[]> {
  if (!inflight) {
    const request = Promise.resolve(product.harness.descriptors());
    inflight = request;
    const clear = () => { if (inflight === request) inflight = undefined; };
    request.then(clear, clear);
  }
  return inflight;
}

/** Renderer-safe harness descriptors for the current host. Empty until loaded or when unavailable. */
export function useHarnessDescriptors(): HarnessAdapterDescriptor[] {
  const [descriptors, setDescriptors] = useState<HarnessAdapterDescriptor[]>([]);
  useEffect(() => {
    let cancelled = false;
    if (typeof product.harness?.descriptors !== 'function') return undefined;
    loadDescriptors()
      .then((value) => { if (!cancelled) setDescriptors(value); })
      .catch(() => { if (!cancelled) setDescriptors([]); });
    return () => { cancelled = true; };
  }, []);
  return descriptors;
}
