#!/usr/bin/env bash
# MAN-8: a Codex or OpenCode Squad behaves as on main (#804). Lead plus one worker on the same harness, no denies.
# Usage: scripts/manual/squad-codex-opencode.sh <codex|opencode> [--yes-spend]
usage() { sed -n '2,3p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
HARNESS="${POSITIONAL[0]:-}"
case "$HARNESS" in
  codex) PROFILE=codex-yolo; BIN=codex ;;
  opencode) PROFILE=opencode-yolo; BIN=opencode ;;
  *) usage; die "harness must be codex or opencode" ;;
esac
need git; need node; need "$BIN"

new_scratch
write_persona worker "$PROFILE" "You are WORKER-TAG. Do what the plan step says and state your tag." '[]'
write_persona lead "$PROFILE" "You are LEAD-TAG, the coordinator. Give each plan step to the worker seat; do not do the work yourself." '[]'
write_team "$HARNESS" lead worker
register_project
cat <<EOT

Pass: both seats start, the worker states WORKER-TAG, writes hello.txt, and the plan finishes, as it does on main.
Fail: a seat that launches on main refuses to launch or starts without its persona. A refusal is only expected for a
persona with an unmappable deny, and this persona has none.
EOT
plan_step build "Write hello.txt" "Create hello.txt containing hello and state your tag." None hello.txt "hello.txt exists and says hello."
require_spend "launches a real $BIN seat pair (model spend)"
launch_team "$HARNESS" "Run the plan"
wait_execution 900
