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
write_team two-seats seat-a seat-b
register_project
if [ "$MODE" = different ]; then
  SECOND="$SCRATCH/project-two"
  mkdir -p "$SECOND"
  git -C "$SECOND" init -q
      "$ZCC" project create --path "$SECOND" --json >/dev/null
  note "second Project registered: $SECOND (launch the Squad from each Project at the same time)"
fi
cat <<EOT

Pass: both seats claim and complete, each seat's tool calls reach only its own MCP server, no trust, chat or MCP
state collision. Fail: one seat loses its tools, prompts for trust, or sees the other's MCP server.
EOT
plan_step a "Seat A reports" "State your tag, then list the inbox tools you can see." None a.txt "Tag and tool list reported."
plan_step b "Seat B reports" "State your tag, then list the inbox tools you can see." None b.txt "Tag and tool list reported."
require_spend "launches two real cursor-agent seats at once (model spend)"
launch_team two-seats "Run the plan"
