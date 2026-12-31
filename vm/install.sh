#!/usr/bin/env bash
# Install / initialise the home space's VM-side voice pieces
# from this repository's vm/ directory onto the VM:
#
#   vm/install.sh [--slug <space-slug>] [--dry-run] [--force]
#
# What it does (idempotent — safe to re-run after updating the
# repository; unchanged files are left alone):
#   - creates the install directories (scripts, heartbeats,
#     private, runtime, hooks/scripts)
#   - installs the resident daemon and the supervisor /
#     keepalive hook scripts, substituting the space slug for
#     the {{spaceSlug}} placeholder, with execute permission
#   - installs the generic TTS wrapper from
#     vm/home-tts.example.sh ONLY when no wrapper exists yet
#     (an existing home-tts.sh is your configured copy and is
#     never overwritten unless --force is given). The wrapper
#     owns the two-class voice cache (pinned fixed phrases,
#     unlimited; transient ordinary replies, newest 200 by
#     default) under its runtime cache/{pinned,transient}
#     directories, created on first use — an existing wrapper
#     from before the split keeps working (the daemon and the
#     privileged handler retry without --cache-class and
#     report bypass), but only an updated wrapper gets the
#     pinned/transient separation, so merge the cache section
#     into a configured copy by hand or re-install --force
#     and re-apply your TTS settings
#   - generates the insurance-queue token (mode 600, value
#     never printed) when missing, and prints / writes only
#     its SHA-256 hash for the space's real config
#   - starts / health-checks the daemon via its supervise
#     command (a healthy running daemon is not restarted, so
#     updated daemon code takes effect on its next restart)
#   - writes slug-substituted hook definition templates and
#     prints how to register them (registration itself is a
#     Muse-side operation; this script cannot do it)
#
# The TTS engine, model and voice files are NOT installed:
# prepare your own local TTS service and configure the wrapper
# (HOME_TTS_BIN / HOME_TTS_MODEL / HOME_TTS_VOICE_FILE /
# HOME_TTS_PORT / HOME_TTS_START_CMD — see
# vm/home-tts.example.sh). Until then the daemon answers
# /health but synthesis fails over to the device voice.
#
# Paths can be overridden: HOME_WORKSPACE (default
# ~/workspace), HOME_HOOKS_DIR (default ~/hooks),
# HOME_TTS_RUNTIME_DIR (default
# ~/workspace/tools/home-tts-runtime).
set -euo pipefail

DRY_RUN=0
FORCE=0
SLUG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --force) FORCE=1; shift ;;
    --slug) SLUG="${2:-}"; shift 2 ;;
    --slug=*) SLUG="${1#--slug=}"; shift ;;
    -h|--help)
      sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) SLUG="$1"; shift ;;
  esac
done

VM_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$VM_DIR")"
WORKSPACE="${HOME_WORKSPACE:-$HOME/workspace}"
SCRIPTS_DIR="$WORKSPACE/scripts"
HEARTBEAT_DIR="$SCRIPTS_DIR/heartbeats"
PRIVATE_DIR="$SCRIPTS_DIR/private"
RUNTIME_DIR="${HOME_TTS_RUNTIME_DIR:-$WORKSPACE/tools/home-tts-runtime}"
HOOKS_DIR="${HOME_HOOKS_DIR:-$HOME/hooks}"
TOKEN_FILE="$PRIVATE_DIR/home-voice-worker-token.txt"
HASH_FILE="$PRIVATE_DIR/home-voice-worker-token.sha256"
WRAPPER_FILE="$SCRIPTS_DIR/home-tts.sh"

# Slug: argument, else the repository's space.json, else ask.
if [ -z "$SLUG" ] && [ -f "$REPO_DIR/space.json" ]; then
  SLUG=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("slug",""))' \
    "$REPO_DIR/space.json" 2>/dev/null || true)
fi
if [ -z "$SLUG" ]; then
  echo "space slug unknown: pass --slug <space-slug>" >&2
  exit 2
fi
case "$SLUG" in
  *[!a-z0-9-]*|-*|"")
    echo "invalid slug: $SLUG" >&2
    exit 2
    ;;
esac

say() { printf '%s\n' "$*"; }
plan() {
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else say "$*"; fi
}

# install_file <src> <dst> <mode>: slug-substituted copy,
# skipped when the installed copy is already identical.
install_file() {
  local src="$1" dst="$2" mode="$3" tmp
  tmp=$(mktemp)
  sed "s/{{spaceSlug}}/$SLUG/g" "$src" > "$tmp"
  if [ -f "$dst" ] && cmp -s "$tmp" "$dst"; then
    say "unchanged: $dst"
    rm -f "$tmp"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    if [ -f "$dst" ]; then
      say "[dry-run] would update: $dst"
    else
      say "[dry-run] would install: $dst"
    fi
    rm -f "$tmp"
    return 0
  fi
  mkdir -p "$(dirname "$dst")"
  mv "$tmp" "$dst"
  chmod "$mode" "$dst"
  say "installed: $dst"
}

say "home voice VM install (slug: $SLUG$([ "$DRY_RUN" = 1 ] && echo ', dry-run'))"

# --- directories ---------------------------------------------------
for dir in "$SCRIPTS_DIR" "$HEARTBEAT_DIR" "$RUNTIME_DIR" \
           "$HOOKS_DIR/scripts" "$RUNTIME_DIR/hook-templates"; do
  if [ "$DRY_RUN" = 1 ]; then
    [ -d "$dir" ] || say "[dry-run] would create directory: $dir"
  else
    mkdir -p "$dir"
  fi
done
if [ "$DRY_RUN" = 1 ]; then
  [ -d "$PRIVATE_DIR" ] || say "[dry-run] would create directory (mode 700): $PRIVATE_DIR"
else
  mkdir -p "$PRIVATE_DIR"
  chmod 700 "$PRIVATE_DIR"
fi

# --- daemon + hook scripts (version-managed copies) ----------------
install_file "$VM_DIR/home-voice-worker.py" \
  "$SCRIPTS_DIR/home-voice-worker.py" 755
install_file "$VM_DIR/hooks/home-voice-worker.sh" \
  "$HOOKS_DIR/scripts/home-voice-worker.sh" 755
install_file "$VM_DIR/hooks/home-tts-keepalive.sh" \
  "$HOOKS_DIR/scripts/home-tts-keepalive.sh" 755

# --- TTS wrapper: never clobber a configured copy ------------------
if [ -f "$WRAPPER_FILE" ] && [ "$FORCE" != 1 ]; then
  say "kept existing wrapper (not overwritten; --force to replace): $WRAPPER_FILE"
else
  if [ -f "$WRAPPER_FILE" ] && [ "$DRY_RUN" != 1 ]; then
    cp "$WRAPPER_FILE" "$WRAPPER_FILE.bak"
    say "backed up existing wrapper: $WRAPPER_FILE.bak"
  fi
  install_file "$VM_DIR/home-tts.example.sh" "$WRAPPER_FILE" 755
  say "NOTE: the wrapper is the generic template — configure your"
  say "      local TTS service in it / via HOME_TTS_BIN,"
  say "      HOME_TTS_MODEL, HOME_TTS_VOICE_FILE, HOME_TTS_PORT and"
  say "      HOME_TTS_START_CMD (see vm/home-tts.example.sh)."
  say "      The TTS engine, model and voice files are yours to"
  say "      prepare; until configured, synthesis falls back to"
  say "      the device voice."
fi

# --- insurance-queue token (value never printed) -------------------
if [ -f "$TOKEN_FILE" ]; then
  say "kept existing insurance token: $TOKEN_FILE"
elif [ "$DRY_RUN" = 1 ]; then
  say "[dry-run] would generate insurance token (mode 600, value not shown): $TOKEN_FILE"
else
  (umask 077 && python3 -c 'import secrets; print(secrets.token_hex(32))' > "$TOKEN_FILE")
  chmod 600 "$TOKEN_FILE"
  say "generated insurance token (mode 600, value not shown): $TOKEN_FILE"
fi
if [ -f "$TOKEN_FILE" ]; then
  TOKEN_HASH=$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read().strip()).hexdigest())' "$TOKEN_FILE")
  if [ "$DRY_RUN" = 1 ]; then
    say "[dry-run] would write token SHA-256 hash: $HASH_FILE"
  else
    (umask 077 && printf '%s\n' "$TOKEN_HASH" > "$HASH_FILE")
    chmod 600 "$HASH_FILE"
    say "wrote token SHA-256 hash: $HASH_FILE"
  fi
  say "token SHA-256 (hash only — put this in the space's real"
  say "config server/src/config.ts as VOICE_WORKER_TOKEN_SHA256,"
  say "then rebuild; never commit the token itself):"
  say "  $TOKEN_HASH"
fi

# --- hook definition templates (registration is Muse-side) -------
install_file "$VM_DIR/hooks/home-voice-worker.json" \
  "$RUNTIME_DIR/hook-templates/home-voice-worker.json" 644
install_file "$VM_DIR/hooks/home-tts-keepalive.json" \
  "$RUNTIME_DIR/hook-templates/home-tts-keepalive.json" 644
say "hook registration: this script cannot register hooks."
say "  Register these two definitions on the Muse side"
say "  (ask your Muse to create/update the hooks from them):"
say "    $RUNTIME_DIR/hook-templates/home-voice-worker.json"
say "      id=home-voice-worker, poll 5s, script ~/hooks/scripts/home-voice-worker.sh"
say "    $RUNTIME_DIR/hook-templates/home-tts-keepalive.json"
say "      id=home-tts-keepalive, poll 300s, script ~/hooks/scripts/home-tts-keepalive.sh"
say "  If hooks with those ids already exist, updating the"
say "  scripts above is enough; the definitions only need"
say "  re-registering when their prompt/interval changes."

# --- daemon supervise + health -------------------------------------
DAEMON_FILE="$SCRIPTS_DIR/home-voice-worker.py"
if [ "$DRY_RUN" = 1 ]; then
  say "[dry-run] would run: $DAEMON_FILE supervise (then health)"
elif [ -x "$DAEMON_FILE" ]; then
  say "daemon supervise:"
  HOME_SPACE_SLUG="$SLUG" HOME_WORKSPACE="$WORKSPACE" \
    HOME_VOICE_RUNTIME_DIR="$RUNTIME_DIR" \
    "$DAEMON_FILE" supervise || say "  supervise reported a problem (see above)"
  say "daemon health:"
  HOME_SPACE_SLUG="$SLUG" HOME_WORKSPACE="$WORKSPACE" \
    HOME_VOICE_RUNTIME_DIR="$RUNTIME_DIR" \
    "$DAEMON_FILE" health || say "  health check failed — the supervisor hook will retry"
else
  say "daemon not installed; skipping supervise/health"
fi

say "done. Re-running this script after a repository update is"
say "safe (idempotent); your configured wrapper and token are kept."
