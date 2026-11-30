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
write_team five-cursor contrib-1 contrib-2 contrib-3 contrib-4 contrib-5
printf '# plan\n- [ ] write a.txt containing "a"\n- [ ] write b.txt containing "b"\n- [ ] write c.txt containing "c"\n' >"$PROJECT/plan.md"
register_project
snapshot_before
cat <<EOT

Setup done. Persona model: set each persona's model to auto in the app if you want it explicit (the stand-in
default is the harness default). Expected: five seats start, each states its CONTRIB-n-TAG, the plan reaches its end.
FAIL signs: a seat idle with no message, a prompt waiting for approval, a seat without its tag.
EOT
require_spend "launches five real cursor-agent seats (model spend)"
launch_team five-cursor "Work through plan.md; each seat claims one unchecked item."
echo; echo "When finished: SCRATCH=$SCRATCH $0 --diff"
