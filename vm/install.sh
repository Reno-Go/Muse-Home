#!/usr/bin/env bash
# Install / initialise the home space's VM-side voice pieces
# from this repository's vm/ directory onto the VM:
#
#   vm/install.sh [--slug <space-slug>] [--dry-run] [--force]
#
# Everything this script installs from the repository is a
# SYMLINK back into the repository (absolute target), never a
# copy: updating the repository (git pull / editing vm/)
# updates the installed daemon, supervisor / keepalive hook
# scripts, hook definition templates, and a fresh wrapper
# template at once, with no re-install needed for content
# changes. Re-running install.sh is only needed to repair
# links (e.g. after moving the repository — absolute links
# break when the repository moves) or to change the slug.
#
# What it does (idempotent — safe to re-run; links already
# pointing at the right repository file are left alone):
#   - creates the install directories (scripts, heartbeats,
#     private, runtime, hooks/scripts)
#   - writes the space slug to <runtime>/space-slug (a real
#     generated config file, deliberately not a symlink: the
#     daemon and supervisor read the slug from there, since
#     symlinked code cannot carry a substituted slug)
#   - links the resident daemon and the supervisor /
#     keepalive hook scripts into place. These are
#     version-managed files: an existing real file or a link
#     to somewhere else is replaced by the link (a differing
#     real file is first backed up to <dst>.pre-symlink.bak
#     when that backup does not exist yet), so hand edits to
#     an installed copy do not survive — edit the repository
#     file instead. Execute permission comes from the
#     repository file itself.
#   - links the generic TTS wrapper (vm/home-tts.example.sh)
#     once a real config file exists outside git (default
#     scripts/private/home-tts.env, mode 600; created as a
#     commented skeleton when missing). Real settings (engine,
#     model, voice, start command) live only in that config,
#     never in the wrapper. A legacy configured real copy with
#     no config file is kept until its settings are migrated
#     into the config (--force backs it up, links the wrapper,
#     and creates the skeleton; migrate settings before use).
#     The supervisor hook fingerprints wrapper + config +
#     HOME_TTS_WATCH_FILES and restarts only the wrapper-started
#     resident service (pidfile identity re-verified, synthesis
#     lock respected) after a stable validated change. The
#     wrapper owns the two-class voice cache (pinned fixed
#     phrases, unlimited; transient ordinary replies, newest
#     200 by default) under its runtime cache/{pinned,transient}.
#   - generates the insurance-queue token (mode 600, value
#     never printed) when missing, and prints / writes only
#     its SHA-256 hash for the space's real config. The token,
#     its hash file, heartbeats, runtime state, caches, and
#     the TTS model / voice / generated audio are real files
#     outside git and are never symlinked.
#   - starts / health-checks the daemon via its supervise
#     command. A healthy running daemon is NOT restarted by
#     install itself, but it watches its own source: after a
#     repository update it exits once the changed source is
#     stable, compilable, and it is idle, and the supervisor
#     hook restarts it on the new code within one poll (5s).
#     Hook scripts are read from the link on each hook run,
#     and the supervisor restores any installed link that was
#     replaced by a real copy. Hook DEFINITIONS (prompt /
#     interval / timeout) live in the registered hook; when a
#     template drifts from the registered definition the
#     supervisor wakes an agent to re-register from the
#     template. Upgrading from a daemon too old to watch its
#     own source needs one manual restart.
#   - links the hook definition templates and prints how to
#     register them (registration itself is a Muse-side
#     operation; this script cannot do it)
#
# The TTS engine, model and voice files are NOT installed:
# prepare your own local TTS service and configure it in the
# real config file outside git (HOME_TTS_BIN / HOME_TTS_MODEL /
# HOME_TTS_VOICE_FILE / HOME_TTS_PORT / HOME_TTS_START_CMD —
# see vm/home-tts.example.sh). Until then the daemon answers
# /health but synthesis fails over to the device voice.
#
# Paths can be overridden: HOME_WORKSPACE (default
# ~/workspace), HOME_HOOKS_DIR (default ~/hooks),
# HOME_TTS_RUNTIME_DIR (default
# ~/workspace/tools/home-tts-runtime). The install targets
# may live outside the repository (they normally do); only
# the link targets point into it.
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
      sed -n '2,82p' "$0" | sed 's/^# \{0,1\}//'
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
TTS_CONFIG_FILE="${HOME_TTS_CONFIG:-$PRIVATE_DIR/home-tts.env}"
SLUG_FILE="$RUNTIME_DIR/space-slug"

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

# link_file <src> <dst>: make <dst> a symlink to the absolute
# repository path <src>. Already-correct link: unchanged.
# Existing symlink to elsewhere (including a broken one) or
# existing real file: replaced (these are version-managed
# files; see the header). A real file whose content differs
# from the repository file — and from the old slug-substituted
# copy of it — is backed up once to <dst>.pre-symlink.bak so
# hand edits are not silently lost.
link_file() {
  local src="$1" dst="$2"
  if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ]; then
    say "unchanged (link): $dst -> $src"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    if [ -L "$dst" ]; then
      say "[dry-run] would re-link: $dst -> $src (now -> $(readlink "$dst"))"
    elif [ -e "$dst" ]; then
      say "[dry-run] would replace file with link: $dst -> $src"
    else
      say "[dry-run] would link: $dst -> $src"
    fi
    return 0
  fi
  mkdir -p "$(dirname "$dst")"
  if [ -f "$dst" ] && [ ! -L "$dst" ]; then
    local tmp
    tmp=$(mktemp)
    sed "s/{{spaceSlug}}/$SLUG/g" "$src" > "$tmp"
    if ! cmp -s "$src" "$dst" && ! cmp -s "$tmp" "$dst" \
       && [ ! -e "$dst.pre-symlink.bak" ]; then
      cp "$dst" "$dst.pre-symlink.bak"
      say "backed up differing existing file: $dst.pre-symlink.bak"
    fi
    rm -f "$tmp"
  fi
  rm -f "$dst"
  ln -s "$src" "$dst"
  say "linked: $dst -> $src"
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

# --- slug config (real generated file, not a symlink) --------------
if [ -f "$SLUG_FILE" ] && [ "$(cat "$SLUG_FILE")" = "$SLUG" ]; then
  say "unchanged: $SLUG_FILE"
elif [ "$DRY_RUN" = 1 ]; then
  say "[dry-run] would write slug config: $SLUG_FILE ($SLUG)"
else
  mkdir -p "$RUNTIME_DIR"
  printf '%s\n' "$SLUG" > "$SLUG_FILE"
  chmod 644 "$SLUG_FILE"
  say "wrote slug config: $SLUG_FILE ($SLUG)"
fi

# --- daemon + hook scripts (symlinks into the repository) ----------
link_file "$VM_DIR/home-voice-worker.py" \
  "$SCRIPTS_DIR/home-voice-worker.py"
link_file "$VM_DIR/hooks/home-voice-worker.sh" \
  "$HOOKS_DIR/scripts/home-voice-worker.sh"
link_file "$VM_DIR/hooks/home-tts-keepalive.sh" \
  "$HOOKS_DIR/scripts/home-tts-keepalive.sh"

# --- TTS wrapper + real config (settings outside git) --------------
# Create the config skeleton (mode 600) when missing; never
# overwrite an existing config. Link the wrapper when a config
# already existed or no wrapper exists yet. A legacy configured
# real copy with no config is kept (settings may be embedded in
# it) unless --force: migrate its settings into the config,
# then re-run install to link the wrapper.
CONFIG_EXISTED=0
CONFIG_ACTIVE=0
if [ -f "$TTS_CONFIG_FILE" ]; then
  CONFIG_EXISTED=1
  # An uncommented skeleton is not a migration yet: only a
  # config with active assignments lets install replace a
  # legacy configured wrapper with the link.
  if grep -Eq '^[[:space:]]*(:[[:space:]]*"\$\{HOME_TTS_|export[[:space:]]+HOME_TTS_|HOME_TTS_)' "$TTS_CONFIG_FILE"; then
    CONFIG_ACTIVE=1
  fi
fi
if [ "$CONFIG_EXISTED" = 1 ]; then
  say "kept existing TTS config: $TTS_CONFIG_FILE"
elif [ "$DRY_RUN" = 1 ]; then
  say "[dry-run] would create TTS config skeleton (mode 600): $TTS_CONFIG_FILE"
else
  mkdir -p "$(dirname "$TTS_CONFIG_FILE")"
  (umask 077 && cat > "$TTS_CONFIG_FILE" <<'EOF'
# Real TTS settings (outside git, mode 600). Uncomment and set.
# : "${HOME_TTS_MANAGE_PROCESS:=1}"
# : "${HOME_TTS_BIN:=/path/to/your-tts}"
# : "${HOME_TTS_MODEL:=your-model}"
# : "${HOME_TTS_VOICE_FILE:=/path/to/voice-file}"
# : "${HOME_TTS_VOICE_NAME:=your-voice}"
# : "${HOME_TTS_PORT:=18080}"
# : "${HOME_TTS_LANGS:=ja en}"
# : "${HOME_TTS_START_CMD:=\"$HOME_TTS_BIN\" serve \"$HOME_TTS_MODEL\" --port \"$HOME_TTS_PORT\" >>\"$HOME_TTS_RUNTIME_DIR/serve.log\" 2>&1 &}"
# : "${HOME_TTS_WATCH_FILES:=}"
EOF
  )
  chmod 600 "$TTS_CONFIG_FILE"
  say "created TTS config skeleton (mode 600): $TTS_CONFIG_FILE"
fi
if [ -L "$WRAPPER_FILE" ] \
   && [ "$(readlink "$WRAPPER_FILE")" = "$VM_DIR/home-tts.example.sh" ]; then
  say "unchanged (link): $WRAPPER_FILE -> $VM_DIR/home-tts.example.sh"
elif [ "$CONFIG_ACTIVE" = 1 ] || [ ! -e "$WRAPPER_FILE" ] && [ ! -L "$WRAPPER_FILE" ]; then
  link_file "$VM_DIR/home-tts.example.sh" "$WRAPPER_FILE"
  say "NOTE: wrapper settings belong in $TTS_CONFIG_FILE"
  say "      (outside git), never in the linked wrapper."
elif [ "$FORCE" = 1 ]; then
  if [ "$DRY_RUN" = 1 ]; then
    say "[dry-run] would back up and replace wrapper with link: $WRAPPER_FILE -> $VM_DIR/home-tts.example.sh"
  else
    if [ -f "$WRAPPER_FILE" ] && [ ! -L "$WRAPPER_FILE" ]; then
      cp "$WRAPPER_FILE" "$WRAPPER_FILE.bak"
      say "backed up existing wrapper: $WRAPPER_FILE.bak"
    fi
    rm -f "$WRAPPER_FILE"
    ln -s "$VM_DIR/home-tts.example.sh" "$WRAPPER_FILE"
    say "linked: $WRAPPER_FILE -> $VM_DIR/home-tts.example.sh"
    say "NOTE: migrate the backed-up wrapper's settings into"
    say "      $TTS_CONFIG_FILE before using voice."
  fi
else
  say "kept legacy configured wrapper (no active config yet): $WRAPPER_FILE"
  say "  migrate its settings into $TTS_CONFIG_FILE, then re-run"
  say "  install to link the wrapper (or use --force)."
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
link_file "$VM_DIR/hooks/home-voice-worker.json" \
  "$RUNTIME_DIR/hook-templates/home-voice-worker.json"
link_file "$VM_DIR/hooks/home-tts-keepalive.json" \
  "$RUNTIME_DIR/hook-templates/home-tts-keepalive.json"
say "hook registration: this script cannot register hooks."
say "  Register these two definitions on the Muse side"
say "  (ask your Muse to create/update the hooks from them):"
say "    $RUNTIME_DIR/hook-templates/home-voice-worker.json"
say "      id=home-voice-worker, poll 5s, saved script ="
say "      vm/hooks/home-voice-worker.launcher.sh (exact content)"
say "    $RUNTIME_DIR/hook-templates/home-tts-keepalive.json"
say "      id=home-tts-keepalive, poll 300s, saved script ="
say "      vm/hooks/home-tts-keepalive.launcher.sh (exact content)"
say "  Procedure: hooks.add with the JSON's id / prompt /"
say "  poll_interval_secs / script_timeout_secs / delivery"
say "  (as [{surface: main}]) plus the launcher content as"
say "  script (hooks.update if the hook already exists), then"
say "  hooks.dry_run, then hooks.enable. Do not pass the JSON's"
say "  script_path / enabled / version / presentation_locale."
say "  The hook runtime executes the SAVED script content, not"
say "  the ~/hooks/scripts/ file (a mirror). The launcher execs"
say "  the repository script, so repository edits apply from"
say "  the next poll without re-registration."
say "  The templates are symlinks into the repository, but a"
say "  registered hook keeps its own copy of the prompt/interval:"
say "  when a template drifts from the registered definition,"
say "  the supervisor hook wakes an agent to re-register it."
say "  Script content changes need no re-registration — the"
say "  saved launcher execs the repository file on each poll,"
say "  the supervisor"
say "  restores links replaced by copies, and the daemon"
say "  restarts itself (via the supervisor) after its source"
say "  changes. Edit the repository files, not installed copies."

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
  say "NOTE: a healthy running daemon was not restarted by"
  say "      install itself. It watches its own source and, once"
  say "      a changed version is stable and it is idle, exits so"
  say "      the supervisor hook restarts it on the new code."
else
  say "daemon not installed; skipping supervise/health"
fi

say "done. Installed files are symlinks into $VM_DIR — updating"
say "the repository updates them (hook scripts from their next"
say "poll, the daemon via its self-restart + supervisor)."
say "Re-running this script repairs links after moving the"
say "repository; your TTS config and token are kept."
