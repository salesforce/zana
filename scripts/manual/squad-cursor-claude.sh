#!/usr/bin/env bash
# MAN-2: mixed Squad, a Cursor engineer plus a Claude reviewer (#804).
# Usage: scripts/manual/squad-cursor-claude.sh [--yes-spend]
usage() { sed -n '2,3p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
need git; need node; need cursor-agent; need claude

new_scratch
write_persona engineer cursor-yolo "You are ENGINEER-TAG. Create hello.txt containing hello, then report it via the inbox." '[]'
write_persona reviewer claude "You are REVIEWER-TAG. Read the engineer's result, confirm hello.txt exists and says hello, then finish." '[]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Give the engineering step to the ENGINEER-TAG seat and the review step to the REVIEWER-TAG seat; do not do the work yourself." '[]'
write_team cursor-claude lead engineer reviewer
register_project
cat <<EOT

Pass: the engineer completes, the reviewer sees the engineer's output and finishes.
Fail: either seat stuck, or the reviewer cannot see the engineer's output.
EOT
plan_step build "Engineer writes hello.txt" "Create hello.txt containing hello, then report it via the inbox." None hello.txt "hello.txt exists and says hello."
plan_step review "Reviewer checks hello.txt" "Read the engineer's result, confirm hello.txt exists and says hello, then finish." build none.txt "Reviewer confirmed hello.txt."
require_spend "launches a real cursor-agent and a real claude seat (model spend)"
launch_team cursor-claude "Run the plan"
wait_execution 900
