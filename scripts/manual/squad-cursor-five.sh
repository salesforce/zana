#!/usr/bin/env bash
# MAN-1: five Contributor personas on cursor-yolo + auto in a real Cursor Squad (#804).
# Usage: scripts/manual/squad-cursor-five.sh [--yes-spend] [--diff]
#   (no flag)   set up the scratch Project, personas, team and plan; snapshot ~/.cursor and the tree; stop.
#   --yes-spend launch the Squad (real cursor-agent, real model spend).
#   --diff      after you have watched the run, list what changed under ~/.cursor and in the Project.
#               Run it with the SAME scratch dir: SCRATCH=<dir> scripts/manual/squad-cursor-five.sh --diff
usage() { sed -n '2,8p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
need git; need node; need cursor-agent

if [ "$DO_DIFF" -eq 1 ]; then
  [ -n "${SCRATCH:-}" ] && [ -d "$SCRATCH/snap" ] || die "set SCRATCH=<dir printed by the setup run>"
  PROJECT="$SCRATCH/project"
  diff_after
  exit 0
fi

new_scratch
for n in 1 2 3 4 5; do
  write_persona "contrib-$n" cursor-yolo "You are CONTRIB-$n-TAG. State your tag when you claim a task." '[]'
done
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Spread the plan steps across different worker seats and wait; do not do the work yourself." '[]'
write_team five-cursor lead contrib-1 contrib-2 contrib-3 contrib-4 contrib-5
# --hold keeps every seat open after its file is written (until you stop the Squad) so you can inspect the tabs.
HOLD=""; for a in "$@"; do [ "$a" = "--hold" ] && HOLD=" Then stay in the session and wait; finish only when told to."; done
for n in 1 2 3 4 5; do
  plan_step "item-$n" "Write file $n" "Create file-$n.txt containing the text $n and state your tag.$HOLD" None "file-$n.txt" "file-$n.txt exists."
done
register_project
snapshot_before
cat <<EOT

Setup done. Persona model: set each persona's model to auto in the app if you want it explicit (the stand-in
default is the harness default). Expected: five seats start, each states its CONTRIB-n-TAG, the plan reaches its end.
FAIL signs: a seat idle with no message, a prompt waiting for approval, a seat without its tag.
EOT
require_spend "launches five real cursor-agent seats (model spend)"
launch_team five-cursor "Run the plan"
if [ -n "$HOLD" ]; then
  cat <<EOT

Seats are running and held open. Look at: dev app (:8781) -> Project "m804-squad-cursor-five" ($PROJECT_ID) -> its Squad tab.
  1. One tab per seat (lead + 5 contributors), each readable and distinct (title shows the persona).
  2. Each contributor tab shows its CONTRIB-n-TAG, file-n.txt written, then idle at the prompt (no approval prompt).
  3. No tab shows an error banner, a trust prompt, or "Could not reopen this session".
Stop with: ZCC_SERVER_URL=$ZCC_SERVER_URL $ZCC team stop $EXEC_ID
EOT
  exit 0
fi
wait_execution 900
echo; echo "When finished: SCRATCH=$SCRATCH $0 --diff"
