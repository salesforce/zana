import { z } from "zod";

export const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
export const descriptor = z.object({
  id,
  name: z.string().trim().min(1).max(80),
  version: z.string().min(1).max(120),
  github: z.enum(["none", "host", "worker"]),
  enabled: z.boolean(),
  paths: z.array(z.string().max(256)).max(100),
  // Present only for workers that persist the whole job before acknowledging.
  background: z.object({ destination: z.string().trim().min(1).max(160) }).optional(),
  scope: z.string().max(300),
});
export const executorSchema = descriptor.extend({ executor: z.string().min(1).max(161) });
