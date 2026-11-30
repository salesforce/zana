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
write_team resume-check resumer
register_project
cat <<EOT

Steps after launch (yours):
  1. In the seat tab ask: who are you.            Expect RESUME-TAG-7Q.
  2. Restart the dev app (or the seat) so Zana resumes it, ask again.   Expect RESUME-TAG-7Q.
  3. Type /summarize in the seat, then ask again.                       Expect RESUME-TAG-7Q.
Fail: the tag is lost after step 2 or 3. Record exactly where; resumed seats must then be refused (OD2 fallback).
EOT
require_spend "launches a real cursor-agent seat and several model turns (model spend)"
launch_team resume-check "Wait for questions and answer them."
