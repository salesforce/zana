import { z } from 'zod';

export const source = {
  repository: z.string().regex(/^[\w-]+\/[\w-][\w.-]{0,99}$/),
  ref: z.string().regex(/^[\w][\w./-]{0,199}$/).refine(value => !value.includes('..') && !value.endsWith('/'))
};
