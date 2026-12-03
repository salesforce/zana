/**
 * Canonical help text for the "Keep finished CLI agents on the board" setting
 * (`cliFriendlyModeEnabled`, salesforce/zana#852). The settings view and the
 * settings-search entry share these strings; the view renders the cross-reference
 * as a link, search shows the joined plain text. Done cards persist across restart (#853).
 */
export const CLI_FRIENDLY_MODE_HELP_BEFORE =
  'CLI Agents only. Finished CLI agents stay in Done until you archive or dismiss them, instead of disappearing when closed, and they are still there after you quit and reopen Zana. Off by default. This does not change what closes an agent; see ';
export const CLI_FRIENDLY_MODE_HELP_LINK = 'Idle, closing & follow-ups';
export const CLI_FRIENDLY_MODE_HELP_AFTER = '. Modern threads already stay until archived.';

export const CLI_FRIENDLY_MODE_HELP =
  CLI_FRIENDLY_MODE_HELP_BEFORE + CLI_FRIENDLY_MODE_HELP_LINK + CLI_FRIENDLY_MODE_HELP_AFTER;
