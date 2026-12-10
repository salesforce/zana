import { createHash } from 'node:crypto';
import { savedViewProfileSchema, type SavedViewProfile } from '@zana-ai/zcc-domain';

export function viewProfileRevision(view: SavedViewProfile | null | undefined): string {
  return createHash('sha256').update(JSON.stringify(view ? savedViewProfileSchema.parse(view) : null)).digest('hex');
}
