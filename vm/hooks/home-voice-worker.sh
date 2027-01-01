#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"
# Supervisor for the resident home voice daemon, plus the fallback
# (bundled under vm/hooks/ in the home space repository and
# installed by vm/install.sh as a symlink back to this file, so
# updating the repository updates the installed script from its
# next run; HOME_SPACE_SLUG / HOME_WORKSPACE override below).
# queue watch. Normal voice generation is agentless: the daemon
# (~/workspace/scripts/home-voice-worker.py) accepts the space's
# privileged-TTS socket request immediately, generates with the
# VM-side wrapper, and returns the audio on the same socket.
# This hook only (a) restarts the daemon when its heartbeat is
# stale or its socket is unhealthy, and (b) wakes an agent as
# insurance when restart keeps failing (3 consecutive) or a queued
# voice request (enqueued only when the daemon route failed at
# reply save) has waited 15s+. Reply text is never read or logged
# here — only ids and timestamps. The daemon owns
# heartbeats/home-voice-worker.json; this supervisor writes its own
# heartbeat file so the two never overwrite each other.
WORKSPACE="${HOME_WORKSPACE:-$HOME/workspace}"
# Slug: env, else the space-slug file install.sh writes into the
# runtime directory, else this script's real location in the
# repository (.../ts-spaces/<slug>/vm/hooks/this file, resolving
# the install symlink), else "home".
SPACE_SLUG="${HOME_SPACE_SLUG:-}"
if [ -z "$SPACE_SLUG" ]; then
  _slug_file="${HOME_VOICE_RUNTIME_DIR:-${HOME_TTS_RUNTIME_DIR:-$WORKSPACE/tools/home-tts-runtime}}/space-slug"
  if [ -f "$_slug_file" ]; then
    SPACE_SLUG=$(tr -d ' \t\r\n' < "$_slug_file")
  fi
fi
if [ -z "$SPACE_SLUG" ]; then
  _real=$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$0" 2>/dev/null || echo "")
  case "$_real" in
    */vm/hooks/*) SPACE_SLUG=$(basename "$(dirname "$(dirname "$(dirname "$_real")")")") ;;
    *) SPACE_SLUG="home" ;;
  esac
fi
DB="${HOME_SPACE_DB:-$WORKSPACE/ts-spaces/$SPACE_SLUG/app.db}"
DAEMON="${HOME_VOICE_DAEMON:-$WORKSPACE/scripts/home-voice-worker.py}"
STATE_FILE="$HATCH_HOOK_STATE_DIR/state.json"
SUPERVISOR_HEARTBEAT="${HOME_VOICE_SUPERVISOR_HEARTBEAT:-$WORKSPACE/scripts/heartbeats/home-voice-worker-supervisor.json}"
mkdir -p "$(dirname "$SUPERVISOR_HEARTBEAT")" "$HATCH_HOOK_STATE_DIR"

supervise_json='{"ok":false,"restarted":false}'
if [ "${HATCH_HOOK_DRY_RUN:-0}" = "1" ]; then
  # Dry runs report health only: no restart, no wake side effects.
  supervise_json=$("$DAEMON" health 2>/dev/null || echo '{"ok":false}')
else
  supervise_json=$("$DAEMON" supervise 2>/dev/null || echo '{"ok":false,"restarted":true}')
fi

result=$(python3 - "$DB" "$STATE_FILE" "$SUPERVISOR_HEARTBEAT" "$supervise_json" <<'PY'
import json, os, sqlite3, sys, time, datetime
db, state_file, heartbeat, supervise_raw = sys.argv[1:5]
now = time.time()
state = {}
if os.path.exists(state_file):
    try: state = json.load(open(state_file))
    except Exception: state = {}
try: supervise = json.loads(supervise_raw)
except Exception: supervise = {"ok": False}
daemon_ok = bool(supervise.get("ok"))
restarted = bool(supervise.get("restarted"))
fails = 0 if daemon_ok else int(state.get("fails", 0)) + 1
pending_id = None
pending_age_secs = None
error = None
try:
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)
    row = con.execute(
        "SELECT id, voice_requested_at FROM talk_requests "
        "WHERE voice_state='pending' AND reply_message_id IS NOT NULL "
        "AND voice_requested_at IS NOT NULL "
        "AND voice_deadline_at > ? ORDER BY id ASC LIMIT 1",
        (int(now * 1000),)).fetchone()
    con.close()
    if row:
        pending_id = row[0]
        pending_age_secs = round(now - row[1] / 1000.0, 1)
except Exception as e:
    error = type(e).__name__
wake = False
reason = "daemon healthy, no stale queued request"
if not daemon_ok and fails >= 3 and now - float(state.get("last_error_wake_at", 0)) >= 3600:
    wake = True
    reason = "voice daemon restart failing"
    state["last_error_wake_at"] = now
elif pending_id is not None and pending_age_secs is not None and pending_age_secs >= 15:
    # Insurance route only: the daemon route already failed at
    # reply save, so an agent claims/generates/completes via the
    # authenticated queue actions. Re-wake after 60s, max 3.
    last_id = state.get("last_woken_id")
    last_at = float(state.get("last_woken_at", 0))
    wakes = int(state.get("wakes_for_id", 0)) if last_id == pending_id else 0
    if wakes == 0 or (now - last_at >= 60 and wakes < 3):
        wake = True
        reason = "queued voice request waiting (daemon route failed)"
        state.update(last_woken_id=pending_id, last_woken_at=now,
                     wakes_for_id=wakes + 1)
    else:
        reason = "queued voice request already woken"
state["fails"] = fails
json.dump(state, open(state_file, "w"))
iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
json.dump({"id": "home-voice-worker-supervisor", "last_run_at": iso,
           "last_success_at": iso if daemon_ok else state.get("last_success_at", state.get("last_success")),
           "consecutive_failures": fails,
           "daemon_ok": daemon_ok, "restarted": restarted,
           "pending_id": pending_id, "pending_age_secs": pending_age_secs,
           "result": "condition_met" if wake else "no_condition"},
          open(heartbeat, "w"), ensure_ascii=False)
if daemon_ok:
    state["last_success_at"] = iso
    json.dump(state, open(state_file, "w"))
print(json.dumps({"wake": wake, "reason": reason, "daemon_ok": daemon_ok,
                  "restarted": restarted, "pending_id": pending_id,
                  "pending_age_secs": pending_age_secs,
                  "fails": fails, "error": error}))
PY
)
wake_flag=$(printf '%s' "$result" | python3 -c 'import json,sys; print(1 if json.load(sys.stdin)["wake"] else 0)')
log "home-voice-worker supervise" "$result"
if [ "$wake_flag" = 1 ]; then
  wake "home voice daemon needs attention" "$result"
else
  silent "home voice daemon healthy" "$result"
fi
