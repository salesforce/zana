import { z } from 'zod';
import type { RemoteSandboxBackend } from '../../../packages/plugin-sdk/src/remote-compute.js';
import { digest, name } from '../contracts.js';
import { modalTransport, validId, validImage } from './modal-transport.js';

const sizes = {
  micro: { cpu: 0.5, memoryMiB: 1024 }, small: { cpu: 1, memoryMiB: 2048 }, medium: { cpu: 2, memoryMiB: 4096 },
  large: { cpu: 4, memoryMiB: 8192 }, xl: { cpu: 8, memoryMiB: 16384 }
};
const credentials = z.strictObject({ tokenId: z.string().min(1).max(512), tokenSecret: z.string().min(1).max(512) });
const settings = z.strictObject({
  appName: name,
  size: z.enum(['micro', 'small', 'medium', 'large', 'xl']).default('small'),
  modelSecret: name
});

export const modalBackend: RemoteSandboxBackend = {
  version: 1, id: 'modal',
  configure(input) {
    const { appName, modelSecret, size } = settings.parse(input.settings);
    const agent = z.enum(['claude-code', 'codex']).parse(input.agent);
    const image = z.string().regex(validImage).parse(input.image);
    const relayHost = input.relayHost;
    const account = credentials.parse(JSON.parse(input.credential()));
    const transport = modalTransport({ ...account, appName, image, relayHost, model: { agent, secret: modelSecret } });
    return {
      transport, accountIdentity: digest([account.tokenId, appName]), capacity: sizes[size], credentialParts: Object.values(account),
      accepts: (kind, reference) => (kind === 'machine' ? validId : validImage).test(reference)
    };
  }
};
