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
#
# Update propagation (the installed pieces are symlinks into the
# repository, and this supervisor keeps them that way):
#   - daemon code: the daemon watches its own source and exits
#     when a changed, compilable version is stable and it is
#     idle; this hook's supervise then restarts it on new code.
#   - hook scripts: the hook runtime executes the script
#     content saved at registration, not the file under
#     ~/hooks/scripts/ (a mirror that hook updates rewrite as a
#     real copy). The saved script is therefore the thin
#     launcher in vm/hooks/*.launcher.sh, which execs this
#     repository file, so a repository edit applies from the
#     next poll (5s here, 300s for keepalive) with no
#     re-registration. This supervisor also restores the
#     installed symlinks when an update replaced them with
#     mirror copies, backing a differing copy up to
#     <dst>.pre-symlink[.hash].bak first; a mirror copy that is
#     neither this file nor the launcher means the saved script
#     itself was changed, and wakes an agent to re-register the
#     launcher. Edit the repository file, not installed copies.
#   - hook definitions: a registered hook keeps its own prompt /
#     interval / timeout. When a vm/hooks/*.json template drifts
#     from the registered definition, this hook wakes an agent
#     (throttled to once an hour per template version) to
#     re-register from the template; script content never needs
#     re-registration.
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
HOOKS_DIR="${HOME_HOOKS_DIR:-$HOME/hooks}"
RUNTIME_DIR_VM="${HOME_VOICE_RUNTIME_DIR:-${HOME_TTS_RUNTIME_DIR:-$WORKSPACE/tools/home-tts-runtime}}"
# Repository vm/ directory: this script's real location when it
# is the installed symlink (.../vm/hooks/this file), else the
# daemon link's real location (.../vm/home-voice-worker.py).
VM_DIR=""
_real=$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$0" 2>/dev/null || echo "")
case "$_real" in
  */vm/hooks/*) VM_DIR=$(dirname "$(dirname "$_real")") ;;
esac
if [ -z "$VM_DIR" ]; then
  _real=$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$DAEMON" 2>/dev/null || echo "")
  case "$_real" in
    */vm/*) VM_DIR=$(dirname "$_real") ;;
  esac
fi
mkdir -p "$(dirname "$SUPERVISOR_HEARTBEAT")" "$HATCH_HOOK_STATE_DIR"

supervise_json='{"ok":false,"restarted":false}'
if [ "${HATCH_HOOK_DRY_RUN:-0}" = "1" ]; then
  # Dry runs report health only: no restart, no wake side effects.
  supervise_json=$("$DAEMON" health 2>/dev/null || echo '{"ok":false}')
else
  supervise_json=$("$DAEMON" supervise 2>/dev/null || echo '{"ok":false,"restarted":true}')
fi

result=$(python3 - "$DB" "$STATE_FILE" "$SUPERVISOR_HEARTBEAT" "$supervise_json" "$VM_DIR" "$HOOKS_DIR" "$WORKSPACE" "$RUNTIME_DIR_VM" "${HATCH_HOOK_DRY_RUN:-0}" <<'PY'
import hashlib, json, os, shutil, sqlite3, sys, time, datetime
(db, state_file, heartbeat, supervise_raw,
 vm_dir, hooks_dir, workspace, runtime_dir, dry_run) = sys.argv[1:10]
dry_run = dry_run == "1"
now = time.time()
state = {}
if os.path.exists(state_file):
    try: state = json.load(open(state_file))
    except Exception: state = {}
try: supervise = json.loads(supervise_raw)
except Exception: supervise = {"ok": False}
daemon_ok = bool(supervise.get("ok"))
restarted = bool(supervise.get("restarted"))

# --- symlink self-heal + definition-template drift -----------
# Installed pieces must stay symlinks into the repository (see
# the header). A dry run only reports drift; a live poll
# restores links, backing a differing real copy up first.
healed, link_drift, heal_errors, script_drift = [], [], [], []
definition_drift, drift_hash = [], None
if vm_dir and os.path.isdir(vm_dir):
    targets = [
        ("supervisor-script",
         os.path.join(hooks_dir, "scripts/home-voice-worker.sh"),
         os.path.join(vm_dir, "hooks/home-voice-worker.sh")),
        ("keepalive-script",
         os.path.join(hooks_dir, "scripts/home-tts-keepalive.sh"),
         os.path.join(vm_dir, "hooks/home-tts-keepalive.sh")),
        ("daemon",
         os.path.join(workspace, "scripts/home-voice-worker.py"),
         os.path.join(vm_dir, "home-voice-worker.py")),
        ("supervisor-template",
         os.path.join(runtime_dir, "hook-templates/home-voice-worker.json"),
         os.path.join(vm_dir, "hooks/home-voice-worker.json")),
        ("keepalive-template",
         os.path.join(runtime_dir, "hook-templates/home-tts-keepalive.json"),
         os.path.join(vm_dir, "hooks/home-tts-keepalive.json")),
    ]
    launchers = {
        "supervisor-script": os.path.join(
            vm_dir, "hooks/home-voice-worker.launcher.sh"),
        "keepalive-script": os.path.join(
            vm_dir, "hooks/home-tts-keepalive.launcher.sh"),
    }
    for name, dst, src in targets:
        if not os.path.isfile(src):
            continue
        if os.path.islink(dst) and os.readlink(dst) == src:
            continue
        # A mirror copy that is neither the repository file nor
        # the registered launcher means the saved script itself
        # was replaced; the launcher must be re-registered.
        if name in launchers and os.path.isfile(dst) \
                and not os.path.islink(dst):
            try:
                with open(dst, "rb") as fh:
                    dst_bytes = fh.read()
                known = []
                for known_path in (src, launchers[name]):
                    with open(known_path, "rb") as fh:
                        known.append(fh.read())
                if dst_bytes not in known:
                    script_drift.append(name)
            except Exception:
                pass
        link_drift.append(name)
        if dry_run:
            continue
        try:
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.isfile(dst) and not os.path.islink(dst):
                with open(dst, "rb") as fh:
                    dst_bytes = fh.read()
                with open(src, "rb") as fh:
                    src_bytes = fh.read()
                launcher_bytes = None
                if name in launchers:
                    try:
                        with open(launchers[name], "rb") as fh:
                            launcher_bytes = fh.read()
                    except Exception:
                        pass
                if dst_bytes != src_bytes and dst_bytes != launcher_bytes:
                    backup = dst + ".pre-symlink.bak"
                    if os.path.exists(backup):
                        tag = hashlib.sha256(dst_bytes).hexdigest()[:8]
                        backup = dst + f".pre-symlink.{tag}.bak"
                    if not os.path.exists(backup):
                        shutil.copyfile(dst, backup)
            if os.path.lexists(dst):
                os.unlink(dst)
            os.symlink(src, dst)
            healed.append(name)
        except Exception:
            heal_errors.append(name)
    # Registered definitions keep their own prompt/interval/
    # timeout; compare those fields against the templates.
    digest = hashlib.sha256()
    for hook_id in ("home-voice-worker", "home-tts-keepalive"):
        template_path = os.path.join(vm_dir, "hooks", hook_id + ".json")
        registered_path = os.path.join(
            hooks_dir, "definitions", hook_id + ".json")
        try:
            with open(template_path, "rb") as fh:
                template_bytes = fh.read()
            digest.update(template_bytes)
            template = json.loads(template_bytes)
        except Exception:
            continue
        try:
            registered = json.load(open(registered_path))
        except Exception:
            definition_drift.append({"id": hook_id, "fields": ["missing"]})
            continue
        fields = [k for k in ("prompt", "poll_interval_secs",
                              "script_timeout_secs")
                  if template.get(k) != registered.get(k)]
        if fields:
            definition_drift.append({"id": hook_id, "fields": fields})
    if definition_drift:
        drift_hash = digest.hexdigest()[:16]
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
if (definition_drift or script_drift) and not dry_run and (
        drift_hash != state.get("drift_wake_hash")
        or script_drift != state.get("script_drift_woken")
        or now - float(state.get("drift_wake_at", 0)) >= 3600):
    if not wake:
        wake = True
        reason = ("hook definition/launcher drift "
                  "(re-register from vm/hooks template/launcher)")
    # Record even when another reason woke the agent: the
    # payload carries the drift and the prompt covers both.
    state["drift_wake_hash"] = drift_hash
    state["script_drift_woken"] = script_drift
    state["drift_wake_at"] = now
state["fails"] = fails
json.dump(state, open(state_file, "w"))
iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
json.dump({"id": "home-voice-worker-supervisor", "last_run_at": iso,
           "last_success_at": iso if daemon_ok else state.get("last_success_at", state.get("last_success")),
           "consecutive_failures": fails,
           "daemon_ok": daemon_ok, "restarted": restarted,
           "pending_id": pending_id, "pending_age_secs": pending_age_secs,
           "healed_links": healed,
           "definition_drift": [d["id"] for d in definition_drift],
           "script_drift": script_drift,
           "result": "condition_met" if wake else "no_condition",
           "last_result": "condition_met" if wake else "no_condition"},
          open(heartbeat, "w"), ensure_ascii=False)
if daemon_ok:
    state["last_success_at"] = iso
    json.dump(state, open(state_file, "w"))
print(json.dumps({"wake": wake, "reason": reason, "daemon_ok": daemon_ok,
                  "restarted": restarted, "pending_id": pending_id,
                  "pending_age_secs": pending_age_secs,
                  "healed_links": healed, "link_drift": link_drift,
                  "heal_errors": heal_errors,
                  "definition_drift": definition_drift,
                  "script_drift": script_drift,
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
