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
#   - TTS wrapper/service: the installed wrapper is a symlink
#     into the repository once a real config file exists
#     outside git (settings never live in the wrapper). This
#     supervisor fingerprints wrapper + config + watch files
#     and, after a stable validated change, restarts only the
#     wrapper-started resident service recorded in its pidfile
#     (identity + listening port re-verified, synthesis lock
#     respected). Unknown listeners are never stopped, and no
#     --stop/--restart contract is required from the engine.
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
    # Wrapper link self-heal only once real settings live in
    # the config file outside git; a legacy configured real
    # copy with no config is never replaced here.
    _tts_config = os.environ.get("HOME_TTS_CONFIG") or os.path.join(
        workspace, "scripts/private/home-tts.env")
    _tts_config_active = False
    try:
        import re as _re
        _tts_config_active = bool(_re.search(
            r'^\s*(:\s*"\$\{HOME_TTS_|export\s+HOME_TTS_|HOME_TTS_)',
            open(_tts_config, encoding="utf-8", errors="replace").read(),
            _re.M))
    except Exception:
        pass
    if _tts_config_active:
        targets.append(
            ("tts-wrapper",
             os.environ.get("HOME_TTS_WRAPPER") or os.path.join(
                 workspace, "scripts/home-tts.sh"),
             os.path.join(vm_dir, "home-tts.example.sh")))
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
# --- TTS wrapper / resident service management ----------------
# The wrapper is a symlink into the repository once a real
# config file exists outside git (settings never live in the
# wrapper). This supervisor fingerprints wrapper + config +
# watch files (model/voice/executable by stat, so large files
# are never hashed on the 5s poll). After the same changed
# fingerprint is seen twice and the new wrapper/config pass
# syntax validation, it restarts the resident service: stop
# only the pid the wrapper recorded in its pidfile after
# re-verifying cmdline hash + listening port, under the same
# lock synthesis holds shared (busy = defer to next poll),
# then wrapper --warmup + health check. Unknown listeners
# (externally managed services) are never stopped. No
# --stop/--restart contract is required from the engine.
tts = {"managed": False, "ok": None, "restarted": False,
       "drift": False, "deferred": None, "error": None,
       "fingerprint": None}
tts_wake_reason = None
try:
    import fcntl, re, signal, subprocess, urllib.request
    tts_config = os.environ.get("HOME_TTS_CONFIG") or os.path.join(
        workspace, "scripts/private/home-tts.env")
    tts_wrapper = os.environ.get("HOME_TTS_WRAPPER") or os.path.join(
        workspace, "scripts/home-tts.sh")
    cfg = {}
    if os.path.isfile(tts_config):
        for line in open(tts_config, encoding="utf-8", errors="replace"):
            line = line.strip()
            m = re.match(r':\s*"\$\{(HOME_TTS_[A-Z_]+):=(.*)\}"\s*$', line)
            if not m:
                m = re.match(r'(?:export\s+)?(HOME_TTS_[A-Z_]+)=(.*)$', line)
            if not m:
                continue
            value = m.group(2).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            value = value.replace("${HOME}", os.path.expanduser("~")) \
                         .replace("$HOME", os.path.expanduser("~"))
            cfg[m.group(1)] = value
    def cfg_get(key, default=""):
        return os.environ.get(key) or cfg.get(key) or default
    tts_port = int(cfg_get("HOME_TTS_PORT", "18080"))
    tts_base = cfg_get("HOME_TTS_URL", f"http://127.0.0.1:{tts_port}")
    tts_runtime = cfg_get("HOME_TTS_RUNTIME_DIR") or runtime_dir
    tts_manage = cfg_get("HOME_TTS_MANAGE_PROCESS") == "1"
    local_base = bool(re.match(
        r"https?://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(/|$)", tts_base))
    def tts_health():
        try:
            with urllib.request.urlopen(tts_base + "/health", timeout=2) as r:
                return 200 <= r.status < 300
        except Exception:
            return False
    def listener_pid(port):
        inodes = set()
        for path in ("/proc/net/tcp", "/proc/net/tcp6"):
            try:
                lines = open(path).read().splitlines()[1:]
            except OSError:
                continue
            for line in lines:
                parts = line.split()
                if len(parts) > 9 and parts[3] == "0A" and \
                        int(parts[1].rsplit(":", 1)[1], 16) == port:
                    inodes.add(parts[9])
        if not inodes:
            return None
        for name in os.listdir("/proc"):
            if not name.isdigit():
                continue
            try:
                for fd in os.listdir(f"/proc/{name}/fd"):
                    try:
                        target = os.readlink(f"/proc/{name}/fd/{fd}")
                    except OSError:
                        continue
                    if target.startswith("socket:[") and target[8:-1] in inodes:
                        return int(name)
            except OSError:
                continue
        return None
    def owned_pid():
        try:
            rec = json.load(open(os.path.join(
                tts_runtime, "tts-server.pid.json")))
            pid = int(rec["pid"])
            if int(rec.get("port", -1)) != tts_port:
                return None
            cmdline = open(f"/proc/{pid}/cmdline", "rb").read()
            if hashlib.sha256(cmdline).hexdigest() != rec.get("cmdline_sha256"):
                return None
            return pid
        except Exception:
            return None
    def fingerprint():
        digest = hashlib.sha256()
        for label, path in (("wrapper", os.path.realpath(tts_wrapper)),
                            ("config", tts_config)):
            digest.update(label.encode())
            try:
                with open(path, "rb") as fh:
                    digest.update(fh.read())
            except OSError:
                digest.update(b"<missing>")
        watch = []
        for key in ("HOME_TTS_BIN", "HOME_TTS_VOICE_FILE", "HOME_TTS_MODEL"):
            value = cfg_get(key)
            if value and os.path.isfile(value):
                watch.append(value)
        watch += [p for p in cfg_get("HOME_TTS_WATCH_FILES").split(":") if p]
        for path in sorted(set(watch)):
            digest.update(b"\0watch\0" + path.encode())
            try:
                st = os.stat(path)
                digest.update(f"{st.st_size}:{st.st_mtime_ns}:{st.st_ino}".encode())
            except OSError:
                digest.update(b"<missing>")
        for key in ("HOME_TTS_PORT", "HOME_TTS_URL", "HOME_TTS_MANAGE_PROCESS",
                    "HOME_TTS_START_CMD", "HOME_TTS_PRESTART_CMD"):
            digest.update(b"\0env\0" + key.encode() + b"=" +
                          (os.environ.get(key) or "").encode())
        return digest.hexdigest()
    def validate_new():
        for path in (os.path.realpath(tts_wrapper), tts_config):
            if os.path.isfile(path):
                r = subprocess.run(["sh", "-n", path],
                                   stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, timeout=10)
                if r.returncode != 0:
                    return "syntax-invalid"
        extra = cfg_get("HOME_TTS_REQUEST_EXTRA_JSON")
        if extra:
            try:
                if not isinstance(json.loads(extra), dict):
                    return "extra-json-invalid"
            except Exception:
                return "extra-json-invalid"
        bin_path = cfg_get("HOME_TTS_BIN")
        if bin_path and "/" in bin_path and not os.access(bin_path, os.X_OK):
            return "bin-not-executable"
        if not cfg_get("HOME_TTS_START_CMD"):
            return "start-cmd-missing"
        return None
    current_fp = fingerprint()
    tts["fingerprint"] = current_fp[:16]
    tts["ok"] = tts_health() if local_base else None
    baseline = state.get("tts_baseline")
    tts["drift"] = bool(baseline and baseline != current_fp)
    owned = owned_pid() if local_base else None
    tts["managed"] = bool(local_base and (tts_manage or owned))
    if not dry_run and tts["managed"]:
        def tts_fail(error):
            global tts_wake_reason
            tts["error"] = error
            state["tts_fails"] = int(state.get("tts_fails", 0)) + 1
            wake_key = current_fp[:16] + ":" + error
            if state.get("tts_error_wake_key") != wake_key or \
                    now - float(state.get("tts_error_wake_at", 0)) >= 3600:
                tts_wake_reason = "TTS resident service needs attention"
                state["tts_error_wake_key"] = wake_key
                state["tts_error_wake_at"] = now
        def warmup():
            env = dict(os.environ)
            env["HOME_TTS_CONFIG"] = tts_config
            env["HOME_TTS_LOCK_HELD"] = "1"
            r = subprocess.run([tts_wrapper, "--warmup"], env=env,
                               stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=100)
            return r.returncode == 0 and tts_health()
        def restart_or_start():
            os.makedirs(tts_runtime, exist_ok=True)
            lock_fh = open(os.path.join(tts_runtime, "tts-server.lock"), "a+")
            try:
                try:
                    fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    tts["deferred"] = "busy"
                    return False
                if fingerprint() != current_fp:
                    tts["deferred"] = "changed-again"
                    return False
                pid = owned_pid()
                if tts_health():
                    if not pid or listener_pid(tts_port) != pid:
                        tts_fail("unmanaged-listener")
                        return False
                    os.kill(pid, signal.SIGTERM)
                    deadline = time.time() + 10
                    while time.time() < deadline:
                        try:
                            os.kill(pid, 0)
                        except OSError:
                            break
                        time.sleep(0.2)
                    else:
                        if owned_pid() == pid:
                            os.kill(pid, signal.SIGKILL)
                            time.sleep(0.5)
                    tts["restarted"] = True
                if warmup():
                    tts["ok"] = True
                    state["tts_baseline"] = current_fp
                    state.pop("tts_candidate", None)
                    state.pop("tts_candidate_count", None)
                    state["tts_fails"] = 0
                    return True
                tts["ok"] = False
                tts_fail("warmup-failed")
                return False
            finally:
                lock_fh.close()
        if baseline is None:
            if tts["ok"]:
                state["tts_baseline"] = current_fp
            else:
                restart_or_start()
        elif current_fp == baseline:
            state.pop("tts_candidate", None)
            state.pop("tts_candidate_count", None)
            if not tts["ok"]:
                restart_or_start()
        else:
            if state.get("tts_candidate") == current_fp:
                state["tts_candidate_count"] = \
                    int(state.get("tts_candidate_count", 1)) + 1
            else:
                state["tts_candidate"] = current_fp
                state["tts_candidate_count"] = 1
            if state["tts_candidate_count"] >= 2:
                invalid = validate_new()
                if invalid:
                    # Keep the old service running on a broken edit.
                    tts_fail(invalid)
                else:
                    restart_or_start()
except Exception as e:
    tts["error"] = "supervisor-tts-" + type(e).__name__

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
if tts_wake_reason and not wake:
    wake = True
    reason = tts_wake_reason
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
           "tts_ok": tts["ok"], "tts_restarted": tts["restarted"],
           "tts_error": tts["error"], "tts_drift": tts["drift"],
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
                  "script_drift": script_drift, "tts": tts,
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
