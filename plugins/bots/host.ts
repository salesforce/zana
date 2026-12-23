import type { ExperimentalHostRpcContext } from '@zana-ai/zcc-plugin-sdk/host';
import { callContinuityDevice, validateDeviceInput } from './src/continuity-device.js';
import { callOwner, validateOwnerRequest } from './src/owner-transport.js';

// Standard Schema, kept dependency-free for the portable daemon bundle.
const input = {
  '~standard': {
    version: 1,
    vendor: 'bots',
    validate(value: unknown) {
      try {
        return { value: validateOwnerRequest(value) };
      } catch {
        return { issues: [{ message: 'Invalid bot service request.' }] };
      }
    }
  }
} as const;
const continuityInput = {
  '~standard': {
    version: 1,
    vendor: 'bots',
    validate(value: unknown) {
      try {
        return { value: validateDeviceInput(value) };
      } catch {
        return { issues: [{ message: 'Invalid continuity request.' }] };
      }
    }
  }
} as const;
const output = { '~standard': { version: 1, vendor: 'bots', validate: (value: unknown) => ({ value }) } } as const;

export default {
  experimental_apiVersion: 1,
  contract: { owner: { input, output }, continuity: { input: continuityInput, output } },
  handlers: {
    owner(value: unknown, context: ExperimentalHostRpcContext) {
      return callOwner(context.experimental_paths.projectRoot, value, context.signal);
    },
    continuity(value: unknown, context: ExperimentalHostRpcContext) {
      const { dataDir, projectRoot } = context.experimental_paths;
      if (projectRoot !== null) throw new Error('Continuity requires the primary daemon.');
      return callContinuityDevice(value, dataDir, context.signal);
    }
  }
} as const;
