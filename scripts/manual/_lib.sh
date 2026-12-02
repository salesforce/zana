#!/usr/bin/env bash
# Shared helpers for the manual Squad seat checks (#804, docs/live-zana-verification.md).
# Sourced by the other scripts; not run directly.
#
# Safety contract, enforced here and in each script:
#   - Everything is created under one scratch directory (mktemp), printed at the start.
#   - Personas and teams are written to the dev app's own data dir (~/.zcc-dev, never the installed app's
#     ~/.zcc), with ids prefixed "m804-"; the app only reads Squads from there (project-scoped .zcc/teams
#     files are not picked up by the launch path). cleanup.sh removes them, the scratch Projects and the
#     scratch dirs. The real ~/.cursor and any real Project are only ever READ (snapshots), never written
#     by these scripts (cursor-agent itself writes under ~/.cursor; --diff lists exactly what).
#   - Steps that spend model tokens or touch a remote host need --yes-spend; without it the script sets up,
#     prints what it would do, and stops.
#   - Needs the dev app running (pnpm run dev, config ~/.zcc-dev) and the built CLI (packages/cli/dist/bin/zcc).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ZCC="${ZCC_BIN:-$REPO_ROOT/packages/cli/dist/bin/zcc}"
# The dev app listens on :8781 beside the installed app on :8780; never drive the installed one.
export ZCC_SERVER_URL="${ZCC_SERVER_URL:-http://127.0.0.1:8781}"
DEV_DATA="${ZCC_DEV_DATA:-$HOME/.zcc-dev}"
PREFIX="m804-"

YES_SPEND=0
DO_DIFF=0
POSITIONAL=()

parse_flags() {
  for arg in "$@"; do
    case "$arg" in
      --yes-spend) YES_SPEND=1 ;;
      --diff) DO_DIFF=1 ;;
      -h|--help) usage; exit 0 ;;
      *) POSITIONAL+=("$arg") ;;
    esac
  done
}

die() { echo "error: $*" >&2; exit 1; }
note() { echo "==> $*"; }

need() { command -v "$1" >/dev/null 2>&1 || die "$1 not found on PATH"; }

# Stops (exit 0) unless --yes-spend was given. $1 names what would spend tokens or touch a host.
require_spend() {
  if [ "$YES_SPEND" -ne 1 ]; then
    echo
    echo "Not launching: this step $1."
    echo "Re-run with --yes-spend once you are ready. Scratch kept at: $SCRATCH"
    exit 0
  fi
}

new_scratch() {
  # One fixed directory per script, wiped on each run, so a re-run reuses the same Project instead of adding another.
  SCRATCH="${TMPDIR:-/tmp}/zcc-seat-manual-$(basename "$0" .sh)"
  rm -rf "$SCRATCH"; mkdir -p "$SCRATCH"
  # The Project name in the sidebar is this directory name, so name it after the script to be findable.
  PROJECT="$SCRATCH/m804-$(basename "$0" .sh)"
  mkdir -p "$PROJECT" "$DEV_DATA/personas" "$DEV_DATA/teams"
  git -C "$PROJECT" init -q
  git -C "$PROJECT" -c user.email=manual@example.invalid -c user.name=manual commit -q --allow-empty -m "scratch"
  note "scratch: $SCRATCH"
}

# write_persona <id> <baseProfile> <prompt> [deniedToolsJsonArray]
write_persona() {
  local id="$1" profile="$2" prompt="$3" denied="${4:-[]}"
  PERSONA_ID="$PREFIX$id" PROFILE="$profile" PROMPT="$prompt" DENIED="$denied" OUT="$DEV_DATA/personas/$PREFIX$id.json" \
    node -e '
      const e = process.env;
      const body = { id: e.PERSONA_ID, name: e.PERSONA_ID, description: "manual seat check", baseProfile: e.PROFILE,
        permissionMode: "default", appendSystemPrompt: e.PROMPT, deniedTools: JSON.parse(e.DENIED) };
      require("node:fs").writeFileSync(e.OUT, JSON.stringify(body, null, 2));'
}

# write_team <id> <orchestratorPersonaId> <workerPersonaId>...
write_team() {
  local id="$1" orch="$2"; shift 2
  TEAM_ID="$PREFIX$id" ORCH="$PREFIX$orch" WORKERS="${*/#/}" OUT="$DEV_DATA/teams/$PREFIX$id.json" node -e '
    const e = process.env;
    const workers = e.WORKERS.split(" ").filter(Boolean).map((w) => "m804-" + w);
    const body = { id: e.TEAM_ID, name: e.TEAM_ID, description: "manual seat check", transport: "CLI",
      orchestratorPersonaId: e.ORCH, slots: [{ personaId: e.ORCH, quantity: 1 }, ...workers.map((personaId) => ({ personaId, quantity: 1 }))] };
    require("node:fs").writeFileSync(e.OUT, JSON.stringify(body, null, 2));'
}

# Registers the scratch Project with the dev app and sets PROJECT_ID.
register_project() {
  [ -x "$ZCC" ] || die "build the CLI first: pnpm --filter @zcc/cli build"
  local out existing
  existing="$("$ZCC" project list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const l=Array.isArray(j)?j:j.projects||[];const f=l.find(p=>require("fs").realpathSync.native(p.path)===require("fs").realpathSync.native(process.argv[1]));console.log(f?f.id:"")})' "$PROJECT" 2>/dev/null || true)"
  if [ -n "$existing" ]; then PROJECT_ID="$existing"; note "reusing Project $PROJECT_ID"; return 0; fi
  out="$("$ZCC" project create --path "$PROJECT" --json)" || die "could not register the Project; is the dev app running?"
  PROJECT_ID="$(printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log((j.project||j).id)})')"
  note "registered Project $PROJECT_ID"
}

# plan_step <id> <title> <work> <dependsOn> <writeScope> <verification>   (appends one step to $SCRATCH/plan.md)
plan_step() {
  [ -f "$SCRATCH/plan.md" ] || printf '# Manual seat check plan\n\n' >"$SCRATCH/plan.md"
  printf '### %s: %s <!-- executable-step -->\n- **Work:** %s\n- **Depends on:** %s\n- **Write scope:** `%s`\n- **Verification:** %s\n\n' "$1" "$2" "$3" "$4" "$5" "$6" >>"$SCRATCH/plan.md"
}

# launch_team <teamId> <goal>   Launches with the plan written by plan_step (a one-persona Squad cannot infer its own plan).
# The seat start can outlast the CLI's 15s control timeout ("TIMEOUT: request timed out") although the launch
# succeeds, so a TIMEOUT is not fatal: the execution id is then read from the dev app log (ZCC_DEV_LOG).
launch_team() {
  [ -f "$SCRATCH/plan.md" ] || die "no plan: call plan_step before launch_team"
  local out log="${ZCC_DEV_LOG:-/tmp/zcc-dev-804.log}" before
  before="$(grep -Eo 'executionId":"[0-9a-f-]{36}' "$log" | tail -1 | grep -Eo '[0-9a-f-]{36}' || true)"
  out="$("$ZCC" team launch --team "$PREFIX$1" --project "$PROJECT_ID" --goal "$2" --plan-file "$SCRATCH/plan.md" 2>&1)" || true
  EXEC_ID="$(printf '%s' "$out" | grep -Eo '[0-9a-f]{8}-[0-9a-f-]{27}' | tail -1 || true)"
  local i
  for i in $(seq 1 90); do
    [ -n "$EXEC_ID" ] && [ "$EXEC_ID" != "$before" ] && break
    EXEC_ID="$(grep -Eo 'executionId":"[0-9a-f-]{36}' "$log" | tail -1 | grep -Eo '[0-9a-f-]{36}' || true)"
    [ "$EXEC_ID" = "$before" ] && EXEC_ID=""
    sleep 2
  done
  [ -n "$EXEC_ID" ] || die "launch failed: $out"
  note "execution $EXEC_ID"
}

# wait_execution [timeoutSeconds]   Polls until the execution leaves RUNNING, then prints each unit's result.
wait_execution() {
  local deadline=$(( $(date +%s) + ${1:-600} )) state=""
  while [ "$(date +%s)" -lt "$deadline" ]; do
    state="$("$ZCC" team status "$EXEC_ID" --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).state))')"
    case "$state" in RUNNING|STARTING|QUEUED) sleep 5 ;; *) break ;; esac
  done
  note "execution state: $state"
  "$ZCC" team status "$EXEC_ID" --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const u of (j.result&&j.result.units)||[])console.log("--- "+u.id+": "+u.state+"\n"+(u.result||""))})'
}

# Snapshot of a tree (file path + size + mtime) to <file>; used by --diff.
snapshot_tree() {
  local dir="$1" out="$2"
  if [ -d "$dir" ]; then
    (cd "$dir" && find . -type f -not -path './.git/*' -exec stat -f '%N %z %m' {} + 2>/dev/null | sort) >"$out" \
      || (cd "$dir" && find . -type f -not -path './.git/*' -exec stat -c '%n %s %Y' {} + | sort) >"$out"
  else
    : >"$out"
  fi
}

# Snapshots ~/.cursor (READ ONLY) and the Project tree before the run.
snapshot_before() {
  mkdir -p "$SCRATCH/snap"
  snapshot_tree "$HOME/.cursor" "$SCRATCH/snap/cursor.before"
  snapshot_tree "$PROJECT" "$SCRATCH/snap/project.before"
}

# Prints what changed under ~/.cursor and the Project since snapshot_before.
diff_after() {
  snapshot_tree "$HOME/.cursor" "$SCRATCH/snap/cursor.after"
  snapshot_tree "$PROJECT" "$SCRATCH/snap/project.after"
  echo "---- ~/.cursor changes (written by cursor-agent itself) ----"
  diff "$SCRATCH/snap/cursor.before" "$SCRATCH/snap/cursor.after" || true
  echo "---- Project tree changes (expect only the plan's intended files) ----"
  diff "$SCRATCH/snap/project.before" "$SCRATCH/snap/project.after" || true
}

# A grep for the MCP credential URL shape in process command lines; prints matches (a match is a FAIL).
scan_ps_for_credential() {
  local hits
  hits="$(ps -axww -o pid=,command= | grep -E '/mcp/[^/ ]+/[^/ ]+/[0-9a-f]{16,}' | grep -v grep || true)"
  if [ -n "$hits" ]; then echo "FAIL: credential URL visible in ps:"; echo "$hits"; else echo "PASS: no credential URL in ps output"; fi
}
