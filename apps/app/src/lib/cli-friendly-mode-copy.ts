/**
 * Canonical help text for the "Keep finished CLI agents on the board" setting
 * (`cliFriendlyModeEnabled`, salesforce/zana#852). The settings view and the
 * settings-search entry share these strings; the view renders the cross-reference
 * as a link, search shows the joined plain text. Done cards persist across restart (#853).
 */
export const CLI_FRIENDLY_MODE_HELP_BEFORE =
  'CLI Agents only. Finished CLI agents stay in Done instead of disappearing when closed, and they are still there after you quit and reopen Zana, until you archive or dismiss them or they pass the limits below. Agents that were open when you quit reopen on the same conversation the next time you start Zana (local projects only, up to 20 per launch; the rest stay in Done, as do agents without a saved conversation or that need approval). Off by default. This does not change what closes an agent; see ';
export const CLI_FRIENDLY_MODE_HELP_LINK = 'Idle, closing & follow-ups';
export const CLI_FRIENDLY_MODE_HELP_AFTER = '. Modern threads already stay until archived.';

export const CLI_FRIENDLY_MODE_HELP =
  CLI_FRIENDLY_MODE_HELP_BEFORE + CLI_FRIENDLY_MODE_HELP_LINK + CLI_FRIENDLY_MODE_HELP_AFTER;

/** Restore sentence in the "Confirm before quitting with live sessions" help (#855); shared by the view and settings search. */
export const CONFIRM_QUIT_RESTORE_HELP =
  'Quitting closes running sessions in Zana. With Keep finished CLI agents on the board on, open CLI Agents in local projects reopen on the same conversation the next time you start Zana; tmux-backed ones stay running and are reattached. Shells, scheduled runs and background runs are not reopened.';

/** Help under the retention pickers (#854). Harness-neutral; does not promise Resume from History. */
export const CLI_FINISHED_RETENTION_HELP =
  'Limits apply to the Done board only, per project. A card that passes a limit leaves the board; its conversation stays in History.';

/** Confirmation text when tightening retention would remove cards; `count` null when the count is unavailable. */
export function retentionConfirmText(count: number | null): string {
  const what = count === null ? 'Some finished agents' : `${count} finished ${count === 1 ? 'agent' : 'agents'}`;
  return `${what} will be removed from the board now. Their conversations stay in History.`;
}
