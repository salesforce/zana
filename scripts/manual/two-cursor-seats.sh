#!/usr/bin/env bash
# MAN-5: two concurrent Cursor seats sharing the real ~/.cursor (#804). Run it twice, once per mode:
#   different   two Projects (different working directories); spike 2 proved this case.
#   same        both seats in the SAME working directory; not proven by the spike.
# Usage: scripts/manual/two-cursor-seats.sh <different|same> [--yes-spend]
usage() { sed -n '2,6p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
MODE="${POSITIONAL[0]:-}"
case "$MODE" in different|same) ;; *) usage; die "mode must be different or same" ;; esac
need git; need node; need cursor-agent

new_scratch
write_persona seat-a cursor-yolo "You are SEAT-A-TAG. State your tag, then list your inbox tools." '[]'
write_persona seat-b cursor-yolo "You are SEAT-B-TAG. State your tag, then list your inbox tools." '[]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Assign each plan step to a different worker seat and wait; do not do the work yourself." '[]'
write_team two-seats lead seat-a seat-b
register_project
if [ "$MODE" = different ]; then
  SECOND="$SCRATCH/project-two"
  mkdir -p "$SECOND"
  git -C "$SECOND" init -q
  git -C "$SECOND" -c user.email=manual@example.invalid -c user.name=manual commit -q --allow-empty -m scratch
  SECOND_ID="$("$ZCC" project create --path "$SECOND" --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log((j.project||j).id)})')"
  note "second Project registered: $SECOND (launch the Squad from each Project at the same time)"
fi
cat <<EOT

Pass: both seats claim and complete, each seat's tool calls reach only its own MCP server, no trust, chat or MCP
state collision. Fail: one seat loses its tools, prompts for trust, or sees the other's MCP server.
EOT
plan_step a "Seat A reports" "State your own tag, then list the inbox tools you can see." None a.txt "Tag and tool list reported."
plan_step b "Seat B reports" "State your own tag, then list the inbox tools you can see." None b.txt "Tag and tool list reported."
require_spend "launches two real cursor-agent seats at once (model spend)"
if [ "$MODE" = different ]; then
  # Second Squad in the second Project, started while the first is still running: four seats, two working directories.
  FIRST_ID="$PROJECT_ID"; PROJECT_ID="$SECOND_ID"
  launch_team two-seats "Run the plan"
  SECOND_EXEC="$EXEC_ID"; PROJECT_ID="$FIRST_ID"
fi
launch_team two-seats "Run the plan"
wait_execution 900
