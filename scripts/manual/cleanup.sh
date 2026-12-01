#!/usr/bin/env bash
# Removes everything the manual seat scripts created: m804-* personas/teams in the dev data dir, scratch Projects
# registered in the dev app, and the scratch dirs. Usage: scripts/manual/cleanup.sh
usage() { sed -n '2,3p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
rm -f "$DEV_DATA"/personas/${PREFIX}*.json "$DEV_DATA"/teams/${PREFIX}*.json
note "removed ${PREFIX}* personas and teams from $DEV_DATA"
for dir in "${TMPDIR:-/tmp}"/zcc-seat-manual-*; do
  [ -d "$dir" ] || continue
  chmod -R u+w "$dir" 2>/dev/null || true
  rm -rf "$dir"
  note "removed $dir"
done
echo "Registered scratch Projects (names 'project', 'project-two') stay in the dev app until removed in its sidebar."
