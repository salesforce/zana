import { z } from 'zod';
const response = z.object({
  success: z.literal(true),
  contentItems: z.tuple([
    z.object({ type: z.literal('inputText'), text: z.string().max(1024) }),
    z.object({ type: z.literal('inputImage'), imageUrl: z.string().max(1400000) }),
  ]),
});
const metadata = z.object({
  path: z
    .string()
    .regex(
      /^\/api\/v1\/projects\/[\w.-]+\/attachments\/content\?path=view-[a-f0-9]{64}\.(?:png|jpeg|webp)$/,
    ),
  width: z.int().positive().max(2048),
  height: z.int().positive().max(2048),
  resized: z.boolean(),
});
export type Picture = { meta: z.infer<typeof metadata>; data: string; mimeType: string };
export function picture(raw: unknown): Picture | undefined {
  const parsed = response.safeParse(raw);
  if (!parsed.success) return;
  const [text, image] = parsed.data.contentItems;
  const meta = metadata.parse(JSON.parse(text.text));
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/]+=*)$/.exec(image.imageUrl);
  if (!match || Buffer.from(match[2]!, 'base64').length > 1048576) throw Error('Invalid image result');
  return { meta, data: match[2]!, mimeType: match[1]! };
}
export class ToolPictures {
  constructor(
    readonly value: unknown,
    readonly items: Picture[],
  ) {}
}
