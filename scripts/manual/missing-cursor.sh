#!/usr/bin/env bash
# MAN-6: a Cursor seat when cursor-agent is missing (#804). Points the dev app's cursorBinary at a path that
# does not exist, launches a Squad with one Cursor seat, then restores the setting (also on Ctrl-C).
# Logged-out is not scripted: it would log your real cursor-agent out. To try it, run `cursor-agent logout`
# yourself, launch the Squad from the dev app, then `cursor-agent login` again.
# --hold leaves the binary missing (so you can read the messages in the app); the script prints the restore command.
# Usage: scripts/manual/missing-cursor.sh [--yes-spend] [--hold]
usage() { sed -n '2,8p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
need git; need node; need curl

new_scratch
write_persona worker cursor-yolo "You are WORKER-TAG. Do what the plan step says and state your tag." '[]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Assign each plan step to a worker seat and wait; do not do the work yourself." '[]'
write_team missing lead worker
register_project
plan_step one "Write a file" "Create one.txt containing 1 and state your tag." None one.txt "one.txt exists."
cat <<EOT

Pass: the launch is refused (or the seat reports) with a message that names Cursor and the missing binary and what to
fix, in the seat card or inbox. Fail: a seat tab sits blank or at a login prompt and the Squad hangs.
EOT
require_spend "points cursorBinary at a missing path in the dev app config (restored afterwards); no model spend expected"
API="$ZCC_SERVER_URL/api/v1/config"
need jq
set_binary() { curl -s -X PATCH "$API" -H 'content-type: application/json' -d "$(jq -nc --arg v "$1" '{cursorBinary:$v}')" >/dev/null; }
PREVIOUS_BINARY="$(curl -s "$API" | jq -r '.config.cursorBinary // ""')"
note "current cursorBinary: ${PREVIOUS_BINARY:-(unset)}"
HOLD=0; for a in "$@"; do [ "$a" = "--hold" ] && HOLD=1; done
if [ "$HOLD" -eq 0 ]; then trap 'set_binary "$PREVIOUS_BINARY"; note "cursorBinary restored to ${PREVIOUS_BINARY:-(unset)}"' EXIT; fi
set_binary "$SCRATCH/no-such-cursor-agent"
note "cursorBinary now points to a missing file"
launch_team missing "Run the plan" || true
wait_execution 120 || true
if [ "$HOLD" -eq 1 ]; then
  echo "cursorBinary is still missing. Restore with: curl -s -X PATCH $API -H 'content-type: application/json' -d '{\"cursorBinary\":\"$PREVIOUS_BINARY\"}'"
fi
