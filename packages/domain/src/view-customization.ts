import { z } from 'zod';

export const CUSTOMIZE_VIEW_PROMPT_ID = 'builtin:customize-view';
export const VIEW_AI_MAX_REQUEST = 2_000;
export const VIEW_AI_MAX_CONTEXT = 48 * 1024;
export const VIEW_AI_MAX_CHOICES = 128;
export const VIEW_AI_MAX_LABEL = 80;
export const VIEW_AI_TIMEOUT_MS = 60_000;
export const VIEW_AI_BRIDGE_TIMEOUT_MS = VIEW_AI_TIMEOUT_MS + 5_000;

export const viewDestinationAlias = z.string().regex(/^d(?:0|[1-9]\d{0,2})$/);
export const viewBotAlias = z.string().regex(/^b(?:0|[1-9]\d{0,2})$/);
export const viewPageAlias = z.string().regex(/^p(?:0|[1-9]\d{0,2})$/);
const label = z.string().max(VIEW_AI_MAX_LABEL).regex(/^[^\p{Cc}]*$/u);

/** The only view metadata the owning host may send to the model. */
export const viewAiContextSchema = z.object({
  name: label,
  home: viewDestinationAlias.nullable(),
  destinations: z.array(z.object({
    id: viewDestinationAlias,
    label: label.min(1),
    visible: z.boolean(),
    canBeHome: z.boolean(),
    fixedVisible: z.boolean(),
  }).strict()).max(VIEW_AI_MAX_CHOICES),
  bots: z.array(z.object({
    id: viewBotAlias,
    label: label.min(1),
    pinned: z.boolean(),
  }).strict()).max(VIEW_AI_MAX_CHOICES),
  canEditBots: z.boolean(),
  // Present only when the editor can launch the local page builder.
  editablePages: z.array(z.object({ id: viewPageAlias, label: label.min(1) }).strict()).max(VIEW_AI_MAX_CHOICES).optional(),
  selectedPage: viewPageAlias.optional(),
  showContext: z.boolean().nullable(),
}).strict().refine(view => !view.selectedPage || view.editablePages?.some(page => page.id === view.selectedPage),
  { message: 'The selected page must belong to the editable page inventory.', path: ['selectedPage'] });

export type ViewAiContext = z.infer<typeof viewAiContextSchema>;
