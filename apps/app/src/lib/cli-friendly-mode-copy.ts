/**
 * Canonical help text for the "Keep finished CLI agents on the board" setting
 * (`cliFriendlyModeEnabled`, salesforce/zana#852). The settings view and the
 * settings-search entry share these strings; the view renders the cross-reference
 * as a link, search shows the joined plain text. Drop the "For now" sentence when
 * #853 (persist Done cards across restart) lands.
 */
export const CLI_FRIENDLY_MODE_HELP_BEFORE =
  'CLI Agents only. Finished CLI agents stay in Done until you archive or dismiss them, instead of disappearing when closed. For now they are cleared when you quit Zana; keeping them across restarts is coming. Off by default. This does not change what closes an agent; see ';
export const CLI_FRIENDLY_MODE_HELP_LINK = 'Idle, closing & follow-ups';
export const CLI_FRIENDLY_MODE_HELP_AFTER = '. Modern threads already stay until archived.';

export const CLI_FRIENDLY_MODE_HELP =
  CLI_FRIENDLY_MODE_HELP_BEFORE + CLI_FRIENDLY_MODE_HELP_LINK + CLI_FRIENDLY_MODE_HELP_AFTER;
