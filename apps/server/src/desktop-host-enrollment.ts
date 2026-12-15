import { DesktopHostEnrollmentSchema, type DesktopHostEnrollment } from '@zana-ai/zcc-contracts/runtime';
import type { ProductHttpContext } from './http/product-context.js';

/** Called only by the authenticated Electron parent channel, never by HTTP or a renderer. */
export function desktopHostEnrollment(
  ctx: Pick<ProductHttpContext, 'productInstanceId'>,
  serverUrl: string
): DesktopHostEnrollment {
  return DesktopHostEnrollmentSchema.parse({ serverInstanceId: ctx.productInstanceId, serverUrl });
}
