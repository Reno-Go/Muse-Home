#!/usr/bin/env bash
# Keepalive for the resident local TTS service the home voice
# wrapper talks to (bundled under vm/hooks/ in the home space
# repository and installed by vm/install.sh). The service
# itself, its model and voice files are the user's own; this
# only checks /health and asks the generic wrapper to warm up
# (which starts the service when HOME_TTS_START_CMD is set).
# Primary lifecycle management (wrapper/config/watch-file
# change detection and restart of the wrapper-started
# service) lives in the 5s supervisor hook; this 300s
# keepalive is the backup health check. The wrapper lock
# serialises warmup against supervisor restarts/synthesis.
# HOME_TTS_PORT / HOME_TTS_URL / HOME_TTS_WRAPPER /
# HOME_WORKSPACE override the defaults below.
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"
STATE_FILE="$HATCH_HOOK_STATE_DIR/state.json"
WORKSPACE="${HOME_WORKSPACE:-$HOME/workspace}"
HEARTBEAT="${HOME_TTS_KEEPALIVE_HEARTBEAT:-$WORKSPACE/scripts/heartbeats/home-tts-keepalive.json}"
WRAPPER="${HOME_TTS_WRAPPER:-$WORKSPACE/scripts/home-tts.sh}"
BASE="${HOME_TTS_URL:-http://127.0.0.1:${HOME_TTS_PORT:-18080}}"
mkdir -p "$(dirname "$HEARTBEAT")" "$HATCH_HOOK_STATE_DIR"
fails=0
if [ -f "$STATE_FILE" ]; then
  fails=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("fails",0))' "$STATE_FILE" 2>/dev/null || echo 0)
fi
ok=0; restarted=0
if curl -sf -m 2 "$BASE/health" >/dev/null 2>&1; then
  ok=1
else
  restarted=1
  if timeout 90 "$WRAPPER" --warmup >/dev/null 2>&1 && curl -sf -m 2 "$BASE/health" >/dev/null 2>&1; then
    ok=1
  fi
fi
if [ "$ok" = 1 ]; then fails=0; else fails=$((fails+1)); fi
python3 - "$STATE_FILE" "$HEARTBEAT" "$fails" "$ok" "$restarted" <<'PY'
import json,sys,datetime
state,heartbeat,fails,ok,restarted=sys.argv[1],sys.argv[2],int(sys.argv[3]),sys.argv[4]=="1",sys.argv[5]=="1"
now=datetime.datetime.now(datetime.timezone.utc).isoformat()
json.dump({"fails":fails,"last_run_at":now},open(state,"w"))
json.dump({"id":"home-tts-keepalive","last_run_at":now,"last_success_at":now if ok else None,"consecutive_failures":fails,"restarted":restarted,"last_result":"no_condition" if ok else "error","result":"ok" if ok else "failed"},open(heartbeat,"w"),ensure_ascii=False)
PY
log "home-tts keepalive" "{\"ok\":$ok,\"restarted\":$restarted,\"fails\":$fails}"
if [ "$fails" -ge 3 ]; then
  wake "home-tts keepalive failed 3 times" "{\"fails\":$fails}"
else
  silent "home-tts healthy or restarting" "{\"ok\":$ok,\"restarted\":$restarted,\"fails\":$fails}"
fi
