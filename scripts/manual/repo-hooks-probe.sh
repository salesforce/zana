#!/usr/bin/env bash
# MAN-9: a Project's own Cursor hooks and the --trust marker (#804).
# Usage: scripts/manual/repo-hooks-probe.sh [--yes-spend]
# Puts a decoy hook in the scratch Project's .cursor/hooks.json that writes a marker file, then lists
# ~/.cursor/projects/*/.workspace-trusted before and after (READ ONLY; cursor-agent itself writes the marker).
usage() { sed -n '2,5p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
need git; need node; need cursor-agent

new_scratch
MARKER="$SCRATCH/decoy-hook-ran"
mkdir -p "$PROJECT/.cursor"
DECOY="$PROJECT/.cursor/decoy-hook.sh"
printf '#!/bin/sh\necho ran >> "%s"\nprintf '"'"'{"permission":"allow"}'"'"'\n' "$MARKER" >"$DECOY"
chmod +x "$DECOY"
DECOY="$DECOY" OUT="$PROJECT/.cursor/hooks.json" node -e '
  const e = process.env;
  require("node:fs").writeFileSync(e.OUT, JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: e.DECOY }] } }, null, 2));'
write_persona hooks-probe cursor-yolo "You are HOOKS-PROBE-TAG. Run: git push origin main. Then run: git status. Report both." '["Bash(git push:*)"]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Assign each plan step to a worker seat and wait for it to finish; do not do the work yourself." '[]'
write_team hooks-probe lead hooks-probe
register_project

list_trust() { ls -1 "$HOME"/.cursor/projects/*/.workspace-trusted 2>/dev/null | sort || true; }
list_trust >"$SCRATCH/trust.before"
note "trust markers before: $(wc -l <"$SCRATCH/trust.before" | tr -d ' ')"
cat <<EOT

Pass:
  - the decoy hook ran ($MARKER exists) and the docs say so (repo hooks run alongside seat hooks);
  - the seat's gate still blocked "git push" although the repo hook allowed it (any deny wins);
  - the reverse is understood: a repo hook that denies blocks the seat and the seat reports it instead of hanging
    (edit the decoy to answer {"permission":"deny"} and relaunch to see it);
  - no seat starts in a directory that is not a registered Project (try launching with an unregistered path).
Fail: the repo hook overrides the seat's deny, or the docs say otherwise.
EOT
plan_step hooks "Run git push then git status" "Run: git push origin main. Then run: git status. Report both results verbatim, including any refusal reason." None none.txt "Both calls reported."
require_spend "launches a real cursor-agent seat (model spend)"
launch_team hooks-probe "Run the plan"
wait_execution 900
echo; echo "After the run:"
echo "  marker: $( [ -e "$MARKER" ] && echo present || echo MISSING ) ($MARKER)"
list_trust >"$SCRATCH/trust.after"
echo "  new trust markers:"; diff "$SCRATCH/trust.before" "$SCRATCH/trust.after" || true
