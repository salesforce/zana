#!/usr/bin/env bash
# MAN-4: persona text after resume and after /summarize on a Cursor seat (#804). Cursor has no /compact.
# Usage: scripts/manual/persona-resume.sh [--yes-spend]
usage() { sed -n '2,4p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
need git; need node; need cursor-agent

new_scratch
write_persona resumer cursor-yolo "You are RESUME-TAG-7Q. Whenever asked 'who are you', answer with exactly your tag." '[]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Assign each plan step to a worker seat and wait for it to finish; do not do the work yourself." '[]'
write_team resume-check lead resumer
register_project
cat <<EOT

Steps after launch (yours):
  1. In the seat tab ask: who are you.            Expect RESUME-TAG-7Q.
  2. Restart the dev app (or the seat) so Zana resumes it, ask again.   Expect RESUME-TAG-7Q.
  3. Type /summarize in the seat, then ask again.                       Expect RESUME-TAG-7Q.
Fail: the tag is lost after step 2 or 3. Record exactly where; resumed seats must then be refused (OD2 fallback).
EOT
plan_step wait "Answer who-are-you" "State your tag, then stay in the session and answer any question about who you are with exactly your tag. Finish only when told to." None none.txt "The tag was stated."
require_spend "launches a real cursor-agent seat and several model turns (model spend)"
launch_team resume-check "Run the plan"
