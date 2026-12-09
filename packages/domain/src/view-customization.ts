import { z } from 'zod';

export const CUSTOMIZE_VIEW_PROMPT_ID = 'builtin:customize-view';
export const VIEW_AI_MAX_REQUEST = 2_000;
export const VIEW_AI_MAX_CONTEXT = 48 * 1024;
export const VIEW_AI_MAX_CHOICES = 128;
export const VIEW_AI_MAX_LABEL = 80;
export const VIEW_AI_TIMEOUT_MS = 60_000;
export const VIEW_AI_BRIDGE_TIMEOUT_MS = VIEW_AI_TIMEOUT_MS + 5_000;

export const VIEW_AI_CHANGE_RULES = [
  'For rearranging or showing existing pages, use a layout patch. Allowed fields are name (up to 80 characters), home (one destination id),',
  'show, hide and order (arrays of destination ids), pin and unpin (arrays of bot ids),',
  'and showContext (boolean). Use exact ids from the supplied inventory, never labels.',
  'A new home must have canBeHome=true and will be shown automatically.',
  'The resulting home and all fixedVisible destinations must remain visible.',
  'order moves the listed destinations to the front in that order, preserving the rest.',
  'pin appends in order. Change bots only when canEditBots is true.',
  'Change showContext only if its current value is a boolean.',
  'When editablePages is present, a user can also ask to build a new page or change the contents of a page they authored.',
  'For an explicit request for a new page or a new dashboard that needs new functionality, use a patch with only {"createPage":"Short page title"} (up to 60 characters).',
  'For an edit to the contents of one identifiable authored page, use a patch with only {"editPage":"pN"} using its exact editablePages alias.',
  'The selectedPage alias identifies the authored page being previewed. Use it for follow-ups such as "group it by account" or "add a column to this page" when the user does not name a different page.',
  'For example, "make Pipeline my home" is a layout patch; "build me a Renewal Desk to show upcoming renewals" creates a page;',
  '"add an account owner column to my Renewal Desk" edits that authored page. Changing the sidebar order of an authored page is still a layout patch.',
  'Never include implementation instructions, code, project paths, or a rewritten request. Creation and editing are separate from layout changes.',
  'If a user wants to modify an unavailable or ambiguous page, do not create a replacement. Use an empty patch.',
  'If the request is ambiguous or unsupported, or requires no changes, use an empty patch.',
].join(' ');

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
