#!/bin/sh
# Generic VM-side TTS wrapper template for the home space.
#
# Contract (called by the resident daemon, the privileged-TTS
# fallback leg, and the insurance-queue agent):
#   home-tts.sh --lang ja --text "..." --out /tmp/voice.wav \
#     [--cache-class pinned|transient]
#   home-tts.sh --warmup   # start the resident service only
#
# Two cache classes, kept in separate directories so eviction
# can never mix them:
#   pinned    fixed/deterministic phrases (the finite set of
#             stock replies). Unlimited: never evicted.
#   transient ordinary replies (the default when the flag is
#             omitted). Bounded to the newest
#             HOME_TTS_TRANSIENT_CACHE_MAX phrases (default
#             200, least-recently-used first out; a hit counts
#             as use).
# On success exactly one line is printed to stdout,
#   home-voice-cache: pinned-hit|pinned-miss|transient-hit|
#                     transient-miss|bypass
# so callers can record which class hit/missed (measurement
# must not mix a pinned hit's ~0s with a generation). bypass
# means the cache was disabled. Nothing else goes to stdout;
# the reply text is never printed.
#
# It talks to a local resident TTS service that speaks an
# OpenAI-shaped API (GET /health, POST /v1/audio/speech with a
# JSON body {"input": ..., "response_format": "wav"} and wav
# bytes back). The TTS engine, model and voice files are your
# own — nothing engine-specific is bundled. Configure through
# the environment (export these where the daemon/hook runs).
# install.sh links a fresh home-tts.sh to this template file in
# the repository: editing through that symlink edits the
# repository template, so never put secrets or machine-specific
# settings in it — replace the symlink with a real copy first
# (see README) and edit that; install.sh then keeps your copy
# and never overwrites it without --force:
#
#   HOME_TTS_PORT        resident service port (default 18080)
#   HOME_TTS_URL         service base URL (default
#                        http://127.0.0.1:$HOME_TTS_PORT)
#   HOME_TTS_BIN         your TTS executable (passed to the
#                        start command below)
#   HOME_TTS_MODEL       model name/path (sent as "model" when
#                        set, and passed to the start command)
#   HOME_TTS_VOICE_FILE  reference voice file (passed to the
#                        start command; never copied into git)
#   HOME_TTS_VOICE_NAME  voice name sent as "voice" when set
#   HOME_TTS_INSTRUCTIONS  optional speaking instructions sent
#                        as "instructions" when set
#   HOME_TTS_START_CMD   shell command that starts your resident
#                        service in the background when /health
#                        does not answer. It runs with
#                        HOME_TTS_BIN / HOME_TTS_MODEL /
#                        HOME_TTS_VOICE_FILE / HOME_TTS_PORT /
#                        HOME_TTS_RUNTIME_DIR exported, e.g.
#                          HOME_TTS_START_CMD='"$HOME_TTS_BIN" serve "$HOME_TTS_MODEL" --port "$HOME_TTS_PORT" >>"$HOME_TTS_RUNTIME_DIR/serve.log" 2>&1 &'
#                        If the service is managed elsewhere
#                        (systemd, launchd, ...), leave this
#                        unset: the wrapper then only uses an
#                        already-running service and exits
#                        non-zero while it is down, so callers
#                        fall back to the device voice.
#   HOME_TTS_RUNTIME_DIR logs/cache directory (default
#                        ~/workspace/tools/home-tts-runtime)
#   HOME_TTS_LANGS       space-separated accepted --lang values
#                        (default "ja en")
#   HOME_TTS_CACHE       1 (default) caches identical phrases
#                        under $HOME_TTS_RUNTIME_DIR/cache/
#                        {pinned,transient} so repeated lines
#                        return instantly; 0 disables both
#                        classes (status bypass).
#   HOME_TTS_TRANSIENT_CACHE_MAX
#                        transient class bound (default 200).
#                        The pinned class has no bound and no
#                        setting: fixed phrases are a finite
#                        set and are never evicted.
#
# Exit non-zero when synthesis is unavailable so the caller
# falls back (insurance queue, then the device voice). The
# reply text is passed in the JSON body / argv only and is
# never logged.
set -eu
LANG_CODE="ja"
TEXT=""
OUT=""
WARMUP=0
CACHE_CLASS="transient"
while [ $# -gt 0 ]; do
  case "$1" in
    --lang) LANG_CODE="$2"; shift 2 ;;
    --text) TEXT="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --cache-class) CACHE_CLASS="$2"; shift 2 ;;
    --warmup) WARMUP=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
case "$CACHE_CLASS" in
  pinned|transient) ;;
  # omitted/invalid class means an ordinary reply: transient
  # (the bounded class), never pinned by accident
  *) CACHE_CLASS="transient" ;;
esac
[ "$WARMUP" = 1 ] || { [ -n "$TEXT" ] && [ -n "$OUT" ] || { echo "text/out required" >&2; exit 2; }; }

PORT="${HOME_TTS_PORT:-18080}"
BASE="${HOME_TTS_URL:-http://127.0.0.1:$PORT}"
RUNTIME_DIR="${HOME_TTS_RUNTIME_DIR:-$HOME/workspace/tools/home-tts-runtime}"
VOICE_NAME="${HOME_TTS_VOICE_NAME:-}"
MODEL="${HOME_TTS_MODEL:-}"
mkdir -p "$RUNTIME_DIR"

case " ${HOME_TTS_LANGS:-ja en} " in
  *" $LANG_CODE "*) ;;
  *) echo "unsupported lang: $LANG_CODE" >&2; exit 1 ;;
esac

# Cache identical phrases before touching the service: repeated
# lines return instantly even when the service is cold. Two
# classes in separate directories (see the header): pinned is
# unlimited and never evicted; transient keeps the newest
# TRANSIENT_MAX (default 200) by last use. A phrase cached
# under the other class, or in the legacy flat cache/ layout
# from before the split, is adopted into the requested class
# on first use (a pinned request promotes a transient/legacy
# entry; a transient request that finds a pinned entry just
# uses it and reports pinned-hit — pinned entries are never
# demoted or evicted by transient traffic).
CACHE_DIR="$RUNTIME_DIR/cache"
CACHE_FILE=""
TRANSIENT_MAX="${HOME_TTS_TRANSIENT_CACHE_MAX:-200}"
case "$TRANSIENT_MAX" in
  ''|*[!0-9]*|0) TRANSIENT_MAX=200 ;;
esac
evict_transient() {
  # Newest TRANSIENT_MAX survive; pinned/ is never touched.
  ls -t "$CACHE_DIR/transient"/*.wav 2>/dev/null \
    | tail -n +"$((TRANSIENT_MAX + 1))" | xargs -r rm -f || true
}
if [ "$WARMUP" != 1 ] && [ "${HOME_TTS_CACHE:-1}" = 1 ]; then
  mkdir -p "$CACHE_DIR/pinned" "$CACHE_DIR/transient"
  CACHE_KEY=$(printf '%s|%s|%s|%s' "$LANG_CODE" "$VOICE_NAME" "$MODEL" "$TEXT" | sha256sum | cut -c1-32)
  CACHE_FILE="$CACHE_DIR/$CACHE_CLASS/$CACHE_KEY.wav"
  HIT_FILE=""
  HIT_STATUS=""
  if [ -s "$CACHE_FILE" ]; then
    HIT_FILE="$CACHE_FILE"
    HIT_STATUS="$CACHE_CLASS-hit"
  elif [ "$CACHE_CLASS" = transient ] \
      && [ -s "$CACHE_DIR/pinned/$CACHE_KEY.wav" ]; then
    HIT_FILE="$CACHE_DIR/pinned/$CACHE_KEY.wav"
    HIT_STATUS="pinned-hit"
  elif [ "$CACHE_CLASS" = pinned ] \
      && [ -s "$CACHE_DIR/transient/$CACHE_KEY.wav" ]; then
    # promote: a fixed phrase first heard as an ordinary reply
    mv "$CACHE_DIR/transient/$CACHE_KEY.wav" "$CACHE_FILE" 2>/dev/null || true
    if [ -s "$CACHE_FILE" ]; then
      HIT_FILE="$CACHE_FILE"
      HIT_STATUS="pinned-hit"
    fi
  elif [ -s "$CACHE_DIR/$CACHE_KEY.wav" ]; then
    # legacy flat entry from before the two-class split
    mv "$CACHE_DIR/$CACHE_KEY.wav" "$CACHE_FILE" 2>/dev/null || true
    if [ -s "$CACHE_FILE" ]; then
      HIT_FILE="$CACHE_FILE"
      HIT_STATUS="$CACHE_CLASS-hit"
      if [ "$CACHE_CLASS" = transient ]; then evict_transient; fi
    fi
  fi
  if [ -n "$HIT_FILE" ]; then
    # a hit counts as use (transient LRU); pinned is unaffected
    touch "$HIT_FILE" 2>/dev/null || true
    cp "$HIT_FILE" "$OUT"
    echo "home-voice-cache: $HIT_STATUS"
    exit 0
  fi
fi

if ! curl -sf -m 2 "$BASE/health" >/dev/null 2>&1; then
  if [ -z "${HOME_TTS_START_CMD:-}" ]; then
    echo "tts service not running and HOME_TTS_START_CMD is not set" >&2
    exit 1
  fi
  # Start the resident service (your command backgrounds it).
  HOME_TTS_PORT="$PORT" HOME_TTS_RUNTIME_DIR="$RUNTIME_DIR" \
    sh -c "$HOME_TTS_START_CMD" >>"$RUNTIME_DIR/serve.log" 2>&1 || true
  i=0
  while [ $i -lt 60 ]; do
    curl -sf -m 2 "$BASE/health" >/dev/null 2>&1 && break
    i=$((i+1)); sleep 1
  done
  curl -sf -m 2 "$BASE/health" >/dev/null 2>&1 || { echo "tts service did not start" >&2; exit 1; }
fi

# Warmup only: service is resident and healthy; synthesis later.
[ "$WARMUP" = 1 ] && exit 0

# Build the JSON body safely (text never goes through a shell
# string or a log).
REQ_FILE=$(mktemp "$RUNTIME_DIR/home-tts-req.XXXXXX.json")
trap 'rm -f "$REQ_FILE"' EXIT
python3 - "$TEXT" "$VOICE_NAME" "$MODEL" "${HOME_TTS_INSTRUCTIONS:-}" > "$REQ_FILE" <<'PY'
import json, sys
body = {"input": sys.argv[1], "response_format": "wav"}
if sys.argv[2]:
    body["voice"] = sys.argv[2]
if sys.argv[3]:
    body["model"] = sys.argv[3]
if sys.argv[4]:
    body["instructions"] = sys.argv[4]
print(json.dumps(body, ensure_ascii=False))
PY
curl -sf -m 60 "$BASE/v1/audio/speech" \
  -H 'Content-Type: application/json' \
  --data-binary @"$REQ_FILE" \
  -o "$OUT"
[ -s "$OUT" ] || { echo "empty audio" >&2; exit 1; }
if [ -n "$CACHE_FILE" ]; then
  cp "$OUT" "$CACHE_FILE" 2>/dev/null || true
  # Only the transient class is bounded (newest TRANSIENT_MAX,
  # default 200, by last use). Pinned is unlimited: no
  # eviction runs for it, ever.
  if [ "$CACHE_CLASS" = transient ]; then evict_transient; fi
  echo "home-voice-cache: $CACHE_CLASS-miss"
else
  echo "home-voice-cache: bypass"
fi
