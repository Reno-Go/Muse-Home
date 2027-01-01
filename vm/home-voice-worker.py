#!/usr/bin/env python3
"""Resident home voice worker daemon (agentless claim/generate/complete).

Bundled with the home space repository under vm/ and installed
onto the VM by vm/install.sh as a symlink back to this file, so
updating the repository updates the installed daemon code. The
running daemon watches its own source (and the space-slug file)
and, once a changed version is stable, compilable, and no
request is in flight, exits so the supervisor hook restarts it
on the new code within one poll — no manual restart after a
repository update. The space slug
comes from HOME_SPACE_SLUG, else the space-slug file install.sh
writes into the runtime directory, else the repository layout
(.../ts-spaces/<slug>/vm/this file).
Why a daemon instead of waking an agent per request: waking a
background agent per reply makes agent start-up and tool round
trips dominate the wait, while synthesis itself is ~1-2s. This
daemon removes the agent from the normal path:

  claim    = accept one synthesis request on a Unix socket
             (immediate detection: the request itself is the event,
             no polling interval in between)
  generate = run the generic VM-side TTS wrapper once for the whole
             reply (default ~/workspace/scripts/home-tts.sh;
             HOME_TTS_WRAPPER overrides — see vm/home-tts.example.sh
             for the wrapper contract; the TTS engine, model and
             voice files are the user's own and are not bundled)
  complete = return the audio bytes on the same socket; the space's
             privileged handler validates and saves them together
             with the reply (voice_state=ready in one save)

The socket contract is the one the space's privileged TTS handler
speaks (POST /v1/audio/speech, GET /health, OpenAI-shaped JSON),
listening on the candidate paths that handler probes. Reply text
is forwarded to the wrapper as an argv element and is never
logged, stored, or written to the heartbeat.

Voice cache, two classes (the wrapper owns the cache itself):
the request JSON may carry "cache_class": "pinned" for a
fixed/deterministic phrase (unlimited, never evicted) or
"transient" for an ordinary reply (bounded, newest 200 by
default); omitted/invalid means transient. The class is passed
to the wrapper as --cache-class, the wrapper reports
pinned-hit/pinned-miss/transient-hit/transient-miss/bypass on
stdout, and the daemon returns it in the x-home-voice-cache
response header and counts it in the heartbeat, so a pinned
hit's near-zero generation time is never mixed into ordinary
generation measurements. A wrapper too old to know
--cache-class (exit 2) is retried once without the flag and
reported as bypass, so updating the daemon before the wrapper
cannot break synthesis.

Supervision: `supervise` checks the heartbeat freshness and socket
health and restarts the daemon when it is dead, stale, or has
exited itself after a source update (see above); the
home-voice-worker hook (vm/hooks/) runs it every 5s and only wakes
an agent when restart keeps failing, or when a queued voice
request (the space's fallback queue, used only if this daemon
could not be reached) has been waiting long enough to need the
authenticated claim/complete agent route.

Paths are environment-overridable: HOME_SPACE_SLUG,
HOME_WORKSPACE (default ~/workspace), HOME_TTS_WRAPPER,
HOME_TTS_SOCKET_PATHS (colon-separated), HOME_VOICE_HEARTBEAT,
HOME_VOICE_RUNTIME_DIR (or HOME_TTS_RUNTIME_DIR). Heartbeat
contents are ids, timestamps, counts and measured durations
only — no text.
"""
import fcntl
import hashlib
import shutil
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import datetime

HOME = os.path.expanduser("~")
WORKSPACE = os.environ.get("HOME_WORKSPACE") or os.path.join(HOME, "workspace")
RUNTIME_DIR = (
    os.environ.get("HOME_VOICE_RUNTIME_DIR")
    or os.environ.get("HOME_TTS_RUNTIME_DIR")
    or os.path.join(WORKSPACE, "tools/home-tts-runtime")
)


def _resolve_space_slug() -> str:
    # The installed daemon is a symlink into the repository, so
    # no slug is substituted into the code any more. Order:
    # explicit env, the space-slug file install.sh writes into
    # the runtime directory (a real generated config file, not
    # a symlink), the repository layout this file really lives
    # in (.../ts-spaces/<slug>/vm/home-voice-worker.py — the
    # realpath resolves the install symlink), then "home".
    slug = os.environ.get("HOME_SPACE_SLUG")
    if slug:
        return slug
    try:
        with open(os.path.join(RUNTIME_DIR, "space-slug"),
                  encoding="utf-8") as fh:
            slug = fh.read().strip()
        if slug:
            return slug
    except OSError:
        pass
    parts = os.path.realpath(__file__).split(os.sep)
    if len(parts) >= 3 and parts[-2] == "vm":
        return parts[-3]
    return "home"


SPACE_SLUG = _resolve_space_slug()
_socket_env = os.environ.get("HOME_TTS_SOCKET_PATHS") or ""
SOCKET_PATHS = (
    [p for p in _socket_env.split(":") if p]
    if _socket_env
    else [
        os.path.join(
            WORKSPACE, "ts-spaces", SPACE_SLUG,
            "server/dist/home-tts.sock"),
        os.path.join(WORKSPACE, "ts-spaces", SPACE_SLUG, "home-tts.sock"),
        "/tmp/home-tts.sock",
    ]
)
WRAPPER = os.environ.get("HOME_TTS_WRAPPER") or os.path.join(
    WORKSPACE, "scripts/home-tts.sh")
HEARTBEAT = os.environ.get("HOME_VOICE_HEARTBEAT") or os.path.join(
    WORKSPACE, "scripts/heartbeats/home-voice-worker.json")
PID_FILE = os.path.join(RUNTIME_DIR, "home-voice-worker.pid")
LOCK_FILE = os.path.join(RUNTIME_DIR, "home-voice-worker.lock")
LOG_FILE = os.path.join(RUNTIME_DIR, "home-voice-worker.log")
MAX_REQUEST = 64 * 1024
MAX_AUDIO = 12 * 1024 * 1024
GENERATE_TIMEOUT_SECS = 90
HEARTBEAT_INTERVAL_SECS = 2.0
# A heartbeat older than this means the daemon is dead or wedged;
# the supervisor restarts it. 3 missed beats at the 2s interval.
STALE_AFTER_SECS = 7.0

_state_lock = threading.Lock()
_state = {
    "started_at": None,
    "jobs_ok": 0,
    "jobs_failed": 0,
    "consecutive_failures": 0,
    "last_success_at": None,
    "last_generate_ms": None,
    "last_total_ms": None,
    "last_error": None,
    # two-class cache accounting (counts/status only, no text):
    # pinned = fixed phrases, unlimited; transient = ordinary
    # replies, bounded by the wrapper. Kept apart so hit rates
    # and generation times are never averaged across classes.
    "cache_pinned_hit": 0,
    "cache_pinned_miss": 0,
    "cache_transient_hit": 0,
    "cache_transient_miss": 0,
    "cache_bypass": 0,
    "last_cache_status": None,
}
# One synthesis at a time: the resident TTS server is the bottleneck
# and parallel calls measured slower; extra requests queue here.
_generate_lock = threading.Lock()

# --- self-restart on source update ---------------------------------
# The installed daemon is a symlink into the repository, so a
# repository update changes the file under the running process.
# The heartbeat loop fingerprints this file (plus the space-slug
# config, which decides the socket paths) and, when a changed
# fingerprint is stable across two checks, the new source
# compiles, and no connection is being handled, exits the
# process; the supervisor hook (5s poll) then starts the new
# code. A half-written or broken edit never kills the working
# daemon: it keeps serving on the old code and reports
# source_update_error in the heartbeat until the file compiles.
_SOURCE_PATH = os.path.realpath(__file__)
_SLUG_FILE = os.path.join(RUNTIME_DIR, "space-slug")
_active_lock = threading.Lock()
_active_connections = 0


def _source_fingerprint() -> str | None:
    try:
        with open(_SOURCE_PATH, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    digest = hashlib.sha256(data)
    try:
        with open(_SLUG_FILE, "rb") as fh:
            digest.update(b"\0slug\0" + fh.read())
    except OSError:
        pass
    return digest.hexdigest()


def _source_compiles() -> bool:
    try:
        with open(_SOURCE_PATH, "rb") as fh:
            compile(fh.read(), _SOURCE_PATH, "exec")
        return True
    except Exception:
        return False


_START_FINGERPRINT = _source_fingerprint()

# Link self-heal, mirrored in the supervisor hook: updating a
# hook through the Muse side writes its script back as a real
# copy, replacing the install symlink. The supervisor restores
# links on its 5s poll, but if the supervisor's own link was
# the one replaced, its running copy is the old code with no
# heal in it — so the resident daemon also checks the links
# (every ~30s) and restores any that became copies, backing a
# differing copy up first. Keep the target list in sync with
# vm/hooks/home-voice-worker.sh.
_VM_DIR = os.path.dirname(_SOURCE_PATH)
_HOOKS_DIR = os.environ.get("HOME_HOOKS_DIR") or os.path.join(HOME, "hooks")
_LINK_TARGETS = [
    (os.path.join(_HOOKS_DIR, "scripts/home-voice-worker.sh"),
     os.path.join(_VM_DIR, "hooks/home-voice-worker.sh")),
    (os.path.join(_HOOKS_DIR, "scripts/home-tts-keepalive.sh"),
     os.path.join(_VM_DIR, "hooks/home-tts-keepalive.sh")),
    (os.path.join(WORKSPACE, "scripts/home-voice-worker.py"),
     os.path.join(_VM_DIR, "home-voice-worker.py")),
    (os.path.join(RUNTIME_DIR, "hook-templates/home-voice-worker.json"),
     os.path.join(_VM_DIR, "hooks/home-voice-worker.json")),
    (os.path.join(RUNTIME_DIR, "hook-templates/home-tts-keepalive.json"),
     os.path.join(_VM_DIR, "hooks/home-tts-keepalive.json")),
]


def _heal_links() -> None:
    targets = list(_LINK_TARGETS)
    # Wrapper link only once real settings live in the config
    # file outside git; never replace a legacy configured copy.
    _tts_config = os.environ.get("HOME_TTS_CONFIG") or os.path.join(
        WORKSPACE, "scripts/private/home-tts.env")
    try:
        import re as _re
        _active = bool(_re.search(
            r'^\s*(:\s*"\$\{HOME_TTS_|export\s+HOME_TTS_|HOME_TTS_)',
            open(_tts_config, encoding="utf-8", errors="replace").read(),
            _re.M))
    except Exception:
        _active = False
    if _active:
        targets.append((WRAPPER, os.path.join(_VM_DIR, "home-tts.example.sh")))
    for dst, src in targets:
        try:
            if not os.path.isfile(src):
                continue
            if os.path.islink(dst) and os.readlink(dst) == src:
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.isfile(dst) and not os.path.islink(dst):
                with open(dst, "rb") as fh:
                    dst_bytes = fh.read()
                with open(src, "rb") as fh:
                    src_bytes = fh.read()
                launcher = src[:-3] + ".launcher.sh" \
                    if src.endswith(".sh") else None
                launcher_bytes = None
                if launcher and os.path.isfile(launcher):
                    with open(launcher, "rb") as fh:
                        launcher_bytes = fh.read()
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
        except Exception:
            pass


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def write_heartbeat(result: str = "ok") -> None:
    with _state_lock:
        payload = {
            "id": "home-voice-worker",
            "pid": os.getpid(),
            "started_at": _state["started_at"],
            "last_run_at": _now_iso(),
            "last_success_at": _state["last_success_at"],
            "consecutive_failures": _state["consecutive_failures"],
            "jobs_ok": _state["jobs_ok"],
            "jobs_failed": _state["jobs_failed"],
            "last_generate_ms": _state["last_generate_ms"],
            "last_total_ms": _state["last_total_ms"],
            "last_error": _state["last_error"],
            "cache_pinned_hit": _state["cache_pinned_hit"],
            "cache_pinned_miss": _state["cache_pinned_miss"],
            "cache_transient_hit": _state["cache_transient_hit"],
            "cache_transient_miss": _state["cache_transient_miss"],
            "cache_bypass": _state["cache_bypass"],
            "last_cache_status": _state["last_cache_status"],
            "source_sha256": (_START_FINGERPRINT or "")[:16] or None,
            "source_update_error": _state.get("source_update_error"),
            "last_result": "no_condition" if result == "ok" else "error",
            "result": result,
        }
    os.makedirs(os.path.dirname(HEARTBEAT), exist_ok=True)
    tmp = HEARTBEAT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    os.replace(tmp, HEARTBEAT)


def _heartbeat_loop(stop: threading.Event) -> None:
    candidate = None
    beats = 0
    while not stop.wait(HEARTBEAT_INTERVAL_SECS):
        beats += 1
        if beats % 15 == 1:
            _heal_links()
        try:
            write_heartbeat()
        except Exception:
            pass
        # Self-restart check (see _source_fingerprint): require
        # the same changed fingerprint on two consecutive checks
        # so a mid-edit file cannot bounce the daemon, require
        # the new source to compile, and never drop a connection
        # that is being handled — defer to a later check instead.
        try:
            current = _source_fingerprint()
            if current is None or current == _START_FINGERPRINT:
                candidate = None
                continue
            if current != candidate:
                candidate = current
                continue
            if not _source_compiles():
                with _state_lock:
                    _state["source_update_error"] = "source-not-compilable"
                continue
            with _active_lock:
                busy = _active_connections > 0
            if busy:
                continue
            with _state_lock:
                _state["source_update_error"] = None
            try:
                write_heartbeat()
            except Exception:
                pass
            # The supervisor hook restarts us on the new code;
            # the listen sockets' files are unlinked on bind by
            # the next daemon, and the instance lock frees on exit.
            os._exit(0)
        except Exception:
            pass


CACHE_STATUSES = (
    "pinned-hit", "pinned-miss",
    "transient-hit", "transient-miss", "bypass",
)


def _parse_cache_status(stdout: bytes) -> str | None:
    for line in stdout.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if line.startswith("home-voice-cache:"):
            status = line.split(":", 1)[1].strip()
            if status in CACHE_STATUSES:
                return status
    return None


def generate_audio(text: str, lang: str,
                   cache_class: str = "transient") -> tuple[bytes, str]:
    """One wrapper call for the whole reply; raises on failure.

    Returns (audio, cache_status). cache_class is "pinned"
    (fixed phrase, unlimited cache) or "transient" (ordinary
    reply, bounded cache); anything else is transient. A
    wrapper that rejects --cache-class as an unknown argument
    (exit 2, pre-two-class wrapper) is retried once without
    the flag and reported as "bypass" — synthesis must not
    break just because the daemon was updated first.
    """
    if lang not in ("ja", "en"):
        lang = "ja"
    if cache_class not in ("pinned", "transient"):
        cache_class = "transient"
    with tempfile.TemporaryDirectory(prefix="home-voice-") as tmpdir:
        out = os.path.join(tmpdir, "voice.wav")
        argv = [WRAPPER, "--lang", lang, "--text", text,
                "--out", out, "--cache-class", cache_class]
        proc = subprocess.run(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=GENERATE_TIMEOUT_SECS,
            check=False,
        )
        cache_status = _parse_cache_status(proc.stdout or b"")
        if proc.returncode == 2 and cache_status is None:
            proc = subprocess.run(
                [WRAPPER, "--lang", lang, "--text", text,
                 "--out", out],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=GENERATE_TIMEOUT_SECS,
                check=False,
            )
            cache_status = _parse_cache_status(proc.stdout or b"") \
                or "bypass"
        if proc.returncode != 0:
            raise RuntimeError("wrapper-exit-nonzero")
        with open(out, "rb") as fh:
            data = fh.read(MAX_AUDIO + 1)
    if len(data) < 100 or len(data) > MAX_AUDIO:
        raise RuntimeError("invalid-audio-size")
    if not (data[:4] == b"RIFF" and data[8:12] == b"WAVE"):
        raise RuntimeError("invalid-audio-format")
    # A wrapper that prints no status line leaves the class
    # known but hit/miss unmeasured: report bypass rather than
    # guessing a hit from a fast return.
    return data, cache_status or "bypass"


def _send(client: socket.socket, status: str, body: bytes,
          content_type: str = "application/octet-stream",
          cache_status: str | None = None) -> None:
    cache_head = (
        f"x-home-voice-cache: {cache_status}\r\n"
        if cache_status in CACHE_STATUSES else ""
    )
    head = (
        f"HTTP/1.1 {status}\r\n"
        f"content-type: {content_type}\r\n"
        f"content-length: {len(body)}\r\n"
        f"{cache_head}"
        "connection: close\r\n\r\n"
    ).encode("ascii")
    client.sendall(head + body)


def handle(client: socket.socket) -> None:
    accepted_at = time.monotonic()
    try:
        client.settimeout(GENERATE_TIMEOUT_SECS + 10)
        data = b""
        while b"\r\n\r\n" not in data and len(data) <= MAX_REQUEST:
            chunk = client.recv(8192)
            if not chunk:
                return
            data += chunk
        head, _, body = data.partition(b"\r\n\r\n")
        request_line = head.split(b"\r\n", 1)[0]
        if request_line.startswith(b"GET /health"):
            _send(client, "200 OK", b'{"status":"ok"}', "application/json")
            return
        if not request_line.startswith(b"POST /v1/audio/speech"):
            _send(client, "404 Not Found", b"")
            return
        length = 0
        for line in head.split(b"\r\n")[1:]:
            if line.lower().startswith(b"content-length:"):
                length = int(line.split(b":", 1)[1].strip() or 0)
        if length > MAX_REQUEST:
            _send(client, "413 Payload Too Large", b"")
            return
        while len(body) < length:
            chunk = client.recv(8192)
            if not chunk:
                return
            body += chunk
        try:
            payload = json.loads(body[:length].decode("utf-8"))
            text = str(payload.get("input") or "").strip()
            lang = str(payload.get("lang") or "ja")
            # pinned = fixed phrase (unlimited cache),
            # transient = ordinary reply (bounded); the space
            # decides from the reply's route, never from text
            # matching here. Omitted/invalid = transient.
            cache_class = str(payload.get("cache_class") or "transient")
            if cache_class not in ("pinned", "transient"):
                cache_class = "transient"
        except Exception:
            _send(client, "400 Bad Request", b"")
            return
        if not text:
            _send(client, "400 Bad Request", b"")
            return
        # claim: single-flight generation, queued in arrival order.
        with _generate_lock:
            generate_started = time.monotonic()
            try:
                audio, cache_status = generate_audio(
                    text, lang, cache_class)
            except Exception as exc:  # code only, never the text
                with _state_lock:
                    _state["jobs_failed"] += 1
                    _state["consecutive_failures"] += 1
                    _state["last_error"] = type(exc).__name__
                write_heartbeat(result="error")
                _send(client, "502 Bad Gateway", b"")
                return
            generate_ms = int((time.monotonic() - generate_started) * 1000)
        total_ms = int((time.monotonic() - accepted_at) * 1000)
        with _state_lock:
            _state["jobs_ok"] += 1
            _state["consecutive_failures"] = 0
            _state["last_success_at"] = _now_iso()
            _state["last_generate_ms"] = generate_ms
            _state["last_total_ms"] = total_ms
            _state["last_error"] = None
            _state["cache_" + cache_status.replace("-", "_")] += 1
            _state["last_cache_status"] = cache_status
        write_heartbeat()
        # complete: audio back on the same socket, one response,
        # with the cache class outcome in a header so the space
        # records pinned/transient hit/miss per reply.
        _send(client, "200 OK", audio, "audio/wav",
              cache_status=cache_status)
    except Exception:
        try:
            _send(client, "502 Bad Gateway", b"")
        except Exception:
            pass
    finally:
        client.close()


def listen(path: str) -> None:
    global _active_connections
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(path)
    # The privileged worker may run as another uid; the parent
    # directories already restrict who can reach the socket file.
    os.chmod(path, 0o777)
    server.listen(16)
    while True:
        client, _ = server.accept()
        # Count from accept, not from handler start, so the
        # self-restart check can never exit between accept and
        # the handler registering itself as busy.
        with _active_lock:
            _active_connections += 1

        def _run(client=client):
            global _active_connections
            try:
                handle(client)
            finally:
                with _active_lock:
                    _active_connections -= 1

        threading.Thread(target=_run, daemon=True).start()


def run_daemon() -> int:
    os.makedirs(RUNTIME_DIR, exist_ok=True)
    lock_fh = open(LOCK_FILE, "w")
    try:
        fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(json.dumps({"ok": False, "reason": "already-running"}))
        return 0
    with _state_lock:
        _state["started_at"] = _now_iso()
        _state["last_success_at"] = _state["started_at"]
    with open(PID_FILE, "w", encoding="utf-8") as fh:
        fh.write(str(os.getpid()))
    stop = threading.Event()
    threading.Thread(target=_heartbeat_loop, args=(stop,), daemon=True).start()
    write_heartbeat()
    threads = []
    for path in SOCKET_PATHS:
        if not os.path.isdir(os.path.dirname(path)):
            continue
        thread = threading.Thread(target=listen, args=(path,), daemon=True)
        thread.start()
        threads.append(thread)
    if not threads:
        print(json.dumps({"ok": False, "reason": "no-socket-path"}))
        return 1

    def _term(_signum, _frame):
        stop.set()
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _term)
    signal.signal(signal.SIGINT, _term)
    for thread in threads:
        thread.join()
    return 0


def socket_health(timeout: float = 2.0) -> bool:
    for path in SOCKET_PATHS:
        if not os.path.exists(path):
            continue
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.settimeout(timeout)
                sock.connect(path)
                sock.sendall(
                    b"GET /health HTTP/1.1\r\nhost: localhost\r\n"
                    b"connection: close\r\n\r\n")
                response = sock.recv(4096)
            if b"200" in response.split(b"\r\n", 1)[0]:
                return True
        except Exception:
            continue
    return False


def heartbeat_age_secs() -> float | None:
    try:
        age = time.time() - os.path.getmtime(HEARTBEAT)
        return age
    except OSError:
        return None


def supervise() -> int:
    """Restart the daemon if dead/stale; print one JSON line.

    Exit 0 when healthy (already or after restart), 1 when the
    restart did not produce a healthy daemon — the hook counts
    consecutive failures and wakes an agent only at the threshold.
    """
    started = time.monotonic()
    age = heartbeat_age_secs()
    if age is not None and age <= STALE_AFTER_SECS and socket_health():
        print(json.dumps({
            "ok": True, "restarted": False,
            "heartbeat_age_secs": round(age, 2),
            "supervise_ms": int((time.monotonic() - started) * 1000),
        }))
        return 0
    os.makedirs(RUNTIME_DIR, exist_ok=True)
    with open(LOG_FILE, "ab") as log:
        proc = subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "run"],
            stdout=log, stderr=log, stdin=subprocess.DEVNULL,
            start_new_session=True,
        )
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if socket_health(timeout=1.0):
            print(json.dumps({
                "ok": True, "restarted": True, "pid": proc.pid,
                "heartbeat_age_secs": None if age is None else round(age, 2),
                "recover_ms": int((time.monotonic() - started) * 1000),
            }))
            return 0
        if proc.poll() is not None:
            break
        time.sleep(0.1)
    print(json.dumps({
        "ok": False, "restarted": True,
        "heartbeat_age_secs": None if age is None else round(age, 2),
        "recover_ms": int((time.monotonic() - started) * 1000),
    }))
    return 1


def main() -> int:
    command = sys.argv[1] if len(sys.argv) > 1 else "run"
    if command == "run":
        return run_daemon()
    if command == "supervise":
        return supervise()
    if command == "health":
        ok = socket_health()
        print(json.dumps({"ok": ok,
                          "heartbeat_age_secs": heartbeat_age_secs()}))
        return 0 if ok else 1
    print(json.dumps({"ok": False, "reason": "unknown-command"}))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
