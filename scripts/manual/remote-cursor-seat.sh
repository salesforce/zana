#!/usr/bin/env bash
# MAN-7: a Cursor seat on a remote ssh Project (#804).
# Usage: scripts/manual/remote-cursor-seat.sh <host> [--yes-spend]
#   <host> is an ssh alias that connects WITHOUT a password prompt and already has cursor-agent logged in.
# What it does: registers a scratch remote Project (a scratch directory on <host>), checks the ps scans, pre-binds
# the tunnel port for the squat test, and lists the remote ~/.zcc-seats before and after (sweep, kill -9 check).
# It never touches anything on <host> outside ~/.zcc-seats and its own scratch directory.
usage() { sed -n '2,8p' "$0"; }
# shellcheck source=_lib.sh
. "$(dirname "$0")/_lib.sh"
parse_flags "$@"
HOST="${POSITIONAL[0]:-}"
[ -n "$HOST" ] || { usage; die "host required"; }
need git; need node; need ssh; need python3

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)
ssh "${SSH_OPTS[@]}" "$HOST" true || die "ssh $HOST must work without a prompt"
ssh "${SSH_OPTS[@]}" "$HOST" 'command -v cursor-agent >/dev/null && cursor-agent status' || die "cursor-agent missing or logged out on $HOST (that is MAN-6 on the remote)"

case " $* " in
  *" --scan "*)
    echo "---- local ps ----"; scan_ps_for_credential
    echo "---- remote ps ----"
    ssh "${SSH_OPTS[@]}" "$HOST" "ps -axww -o pid=,command= | grep -E '/mcp/[^/ ]+/[^/ ]+/[0-9a-f]{16,}' | grep -v grep || echo 'PASS: no credential URL in remote ps output'"
    exit 0 ;;
  *" --squat "*)
    # Holds a remote loopback port for 120s so the seat's reverse bind has to fail. Pick the port the app prints
    # (the seat refusal message names it); default to scanning the dynamic range for the one the launch asks for.
    PORT="${SQUAT_PORT:-}"
    [ -n "$PORT" ] || die "set SQUAT_PORT=<remote port the seat tunnel will bind> (see the app log of a first attempt)"
    note "holding $HOST 127.0.0.1:$PORT for 120s"
    ssh "${SSH_OPTS[@]}" "$HOST" "python3 -c 'import socket,time; s=socket.socket(); s.bind((\"127.0.0.1\", $PORT)); s.listen(1); time.sleep(120)'"
    exit 0 ;;
esac

new_scratch
REMOTE_DIR="$(ssh "${SSH_OPTS[@]}" "$HOST" 'mktemp -d "${TMPDIR:-/tmp}/zcc-seat-manual-XXXXXX"')"
ssh "${SSH_OPTS[@]}" "$HOST" "git -C '$REMOTE_DIR' init -q"
write_persona remote-seat cursor-yolo "You are REMOTE-TAG. State your tag, claim zcc-inbox work, finish. A denied tool must be blocked." '["Bash(git push:*)"]'
write_persona lead cursor-yolo "You are LEAD-TAG, the coordinator. Assign each plan step to a worker seat and wait for it to finish; do not do the work yourself." '[]'
write_team remote-seat lead remote-seat
# The remote Project is registered from the app (Machines > add Project on this host, path $REMOTE_DIR); the
# persona and team files must exist in the remote Project, so copy them there.
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p '$REMOTE_DIR/.zcc/personas' '$REMOTE_DIR/.zcc/teams'"
scp -q "${SSH_OPTS[@]}" "$PROJECT"/.zcc/personas/*.json "$HOST:$REMOTE_DIR/.zcc/personas/"
scp -q "${SSH_OPTS[@]}" "$PROJECT"/.zcc/teams/*.json "$HOST:$REMOTE_DIR/.zcc/teams/"
note "remote scratch Project: $HOST:$REMOTE_DIR (register it in the app: Machines > $HOST > add Project)"

echo "---- remote ~/.zcc-seats BEFORE ----"
ssh "${SSH_OPTS[@]}" "$HOST" 'ls -la ~/.zcc-seats 2>/dev/null || echo "(none)"'

cat <<EOT

Checks (yours, with the helpers below):
  1. Launch the Squad (register $HOST:$REMOTE_DIR first). The seat states REMOTE-TAG, claims inbox work, a
     "git push" is blocked.
  2. While it runs, scan both machines for the credential URL (any match is a FAIL):
       $0 $HOST --scan
  3. After exit: ssh $HOST 'ls ~/.zcc-seats' must not list the session directory.
  4. Kill test: ssh $HOST "pkill -9 -f 'cursor-agent.*zcc-seat'" mid-run. The directory remains; the NEXT launch
     (idle dirs older than one day are swept; to see the sweep now, touch the dir back 2 days:
     ssh $HOST "touch -t \$(date -v-2d +%Y%m%d%H%M 2>/dev/null || date -d '2 days ago' +%Y%m%d%H%M) ~/.zcc-seats/<id>")
     removes it.
  5. Port squat: run  $0 $HOST --squat  in a second shell BEFORE launching. Expect a refusal with the bind
     message, no seat started.
Record: host, ssh options (${SSH_OPTS[*]}), results.
EOT

require_spend "launches a real cursor-agent seat on $HOST (model spend, remote install into ~/.zcc-seats)"
echo "Launch from the app (the remote Project must be registered there); there is no CLI path to a not-yet-registered remote Project."
