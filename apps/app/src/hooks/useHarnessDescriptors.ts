import { useEffect, useState } from 'react';
import type { HarnessAdapterDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import { product } from '../lib/product-client.js';

/**
 * Descriptor availability comes from probing each CLI on the host, so many rows mounting (and remounting on scroll or
 * filter) share one request and reuse its result for a short time. A failed load is never kept.
 */
export const HARNESS_DESCRIPTORS_TTL_MS = 30_000;
let inflight: Promise<HarnessAdapterDescriptor[]> | undefined;
let settled: { value: HarnessAdapterDescriptor[]; at: number } | undefined;

/** Drop the kept descriptors so the next read probes the host again (a harness was installed, enabled or disabled). */
export function invalidateHarnessDescriptors(): void {
  settled = undefined;
  inflight = undefined;
}

function freshDescriptors(): HarnessAdapterDescriptor[] | undefined {
  return settled && Date.now() - settled.at < HARNESS_DESCRIPTORS_TTL_MS ? settled.value : undefined;
}

function loadDescriptors(): Promise<HarnessAdapterDescriptor[]> {
  const fresh = freshDescriptors();
  if (fresh) return Promise.resolve(fresh);
  if (!inflight) {
    const request = Promise.resolve(product.harness.descriptors());
    inflight = request;
    request.then(
      (value) => { if (inflight === request) { settled = { value, at: Date.now() }; inflight = undefined; } },
      () => { if (inflight === request) inflight = undefined; }
    );
  }
  return inflight;
}

/** Renderer-safe harness descriptors for the current host. Empty until loaded or when unavailable. */
export function useHarnessDescriptors(): HarnessAdapterDescriptor[] {
  const [descriptors, setDescriptors] = useState<HarnessAdapterDescriptor[]>(() => freshDescriptors() ?? []);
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
