# Home

> Japanese version: [README.md](README.md)

A Muse home screen (TypeScript space). This README covers installation steps and installation notes only.

## Prerequisites

- Install into your own Muse environment. Do not overwrite an existing space.
- Place it at `~/workspace/ts-spaces/<slug>/`. Keep `space.json`'s `slug`, the directory name, the real config's `SPACE_SLUG`, and `vm/install.sh --slug` identical.
- Changing the slug makes it a different space (the database, blobs, and VM-side paths are tied to the slug). Do not change the slug just to rename the display. Leave `runtime`/`entry` as they are; match `platformVersion` to your environment.
- Do not bring in: the real config, the real model (`character.glb`) or icon, tokens, the database (`app.db*`), `blobs/`, audit material (`audits/`, `.harness/`), `DATA-PLAN.md`, `AGENTS.md`, `.env*`, or build output (`node_modules/`, `dist/`, …).

## Installing

Copy-paste prompt:

```text
Clone https://github.com/Reno-Go/Muse-Home.git and install it as a home space in my Muse environment following the README installation steps. Do not overwrite an existing space. Create the real config files from the samples (client/src/config.ts, server/src/config.ts) and set USER_NAME / CHARACTER_NAME / SPACE_SLUG for my environment (real names only in the real config). Place a model meeting the requirements at client/src/assets/character.glb, or install with the guidance display and report that. Point @hatch/space-sdk at my environment's local path and turn any other local-tarball dependency pins into npm version pins. Build and audit through Muse's normal flow, and report what was verified and what was not, separately. Voice is optional: only if I want it, install with vm/install.sh (dry-run first) without overwriting an existing wrapper or token. Do not bring in real data, the real config, the original model/icon, or build output.
```

1. Clone into `~/workspace/ts-spaces/<slug>/`.
2. Create the real config files (next section).
3. Prepare the 3D model and icon (below; without a model it still builds and shows placement guidance).
4. Fix up dependencies (see "Dependencies and database").
5. Publish through Muse's normal flow (builder build and audit). The database is created fresh from `drizzle/` migrations.
6. Verify: the page displays, display names are not left as placeholders, and the phone-width layout is intact. Record what was verified and what was not, separately.

## Real config (slug and display names)

The real config is gitignored; only the placeholder samples are tracked. Create the real config from the samples, and never write real names or the real hash into a sample.

```sh
cp client/src/config.sample.ts client/src/config.ts
cp server/src/config.sample.ts server/src/config.ts
```

- Set `USER_NAME`/`CHARACTER_NAME` in both to your display name and the character's name (same values in both), and the server side's `SPACE_SLUG` to the install slug.
- Only when using VM-side TTS, also set the server side's `TTS_VOICE`/`TTS_INSTRUCTIONS`/`TTS_MODEL`/`TTS_DAEMON_LANGS` and `VOICE_WORKER_TOKEN_SHA256` (the token's SHA-256 hash only — never the token itself) in the real config. A real config still carrying the legacy `TTS_HTTP_LANGS` name is read as the same setting, so no rewrite is needed.
- If a real config was ever committed, untrack it with `git rm --cached client/src/config.ts server/src/config.ts`.

## 3D model and icon

The model is not in the repository. Place your own at `client/src/assets/character.glb` (GLB, fixed filename), and prepare `icon.webp` in your own environment too. Missing/unreadable shows the room with placement guidance.

Model requirements (assumed by `client/src/room3d.ts`):

- Single mesh assumed. Textures, materials, and animation are unused; colour comes from vertex colours (`POSITION`/`COLOR_0`/`NORMAL` required).
- Axes in model space: `+x` = front (face), `+y` = right seen from the front, `+z` = up.
- Size and origin are auto-adjusted (height 1.16, feet at `y=0`).
- The cheek glow assumes pink vertex colour at the lower left/right of the front.

Checking the rights of the 3D model, icon, and TTS engine/model/voice file you supply is your own responsibility.

## Dependencies and database

- Dependencies are npm version pins (`three`, `lucide-react`, …) in their canonical form. Turn any leftover local-tarball pins (`file:/home/.../*.tgz`, etc.) back into npm version pins, and regenerate `bun.lock` if it holds old paths. The only exception is `@hatch/space-sdk` (a Muse-only SDK, not on npm): point its `file:/opt/hatch/...` path at your environment. Add dependencies through Muse's mechanism (`web_artifacts.add_dependencies`).
- The `drizzle/` migrations (0001–0016) create all current tables. Back up `app.db` before importing into an environment that has one.

## VM-side install (optional: voice)

Install only if you want voice. No specific TTS product, model, or voice is assumed; supply your own engine, model, and reference audio. Synthesis requests from the space go only over a Unix socket to a resident VM daemon — there is no HTTP route or wrapper-command route to configure (the generic wrapper the daemon uses internally is the daemon's own generation means).

Bundled: `vm/home-voice-worker.py` (resident daemon), `vm/home-tts.example.sh` (generic wrapper template), `vm/hooks/` (supervisor/keepalive scripts and hook definition templates), `vm/install.sh` (installer).

```sh
vm/install.sh --dry-run   # preview changes
vm/install.sh             # slug from space.json; --slug <slug> if different
```

- Everything installed is a **symlink** (absolute) back into the repository's `vm/`, never a copy. Updating the repository (`git pull` or editing `vm/`) updates the installed pieces at once; no re-install is needed for content changes. The daemon watches its own source: once a changed version is stable, compilable, and it is idle, it exits and the supervisor hook restarts it on the new code. Register each hook's saved script as the exact content of `vm/hooks/*.launcher.sh` (a thin launcher that execs the repository script): the hook runtime executes the saved script content, so the launcher makes repository edits apply from the next poll. The supervisor and daemon restore any installed link replaced by a copy. Hook definitions (prompt/interval/timeout) are held by the registered hook, so when a template drifts from the registered definition the supervisor wakes an agent to re-register it. Edit the repository files, not installed copies. Absolute links break when the repository moves; re-run `install.sh` from the new location to repair them.
- The slug is not substituted into code; it is written to a real `space-slug` file in the runtime directory, which the daemon and supervisor read (`HOME_SPACE_SLUG` wins).
- Idempotent. Existing real files are replaced by links (a differing real file is first backed up to `<dst>.pre-symlink.bak`; edit on the repository side).
- Real TTS settings (engine, model, reference voice, start command, …) go in the real file outside git, `~/workspace/scripts/private/home-tts.env` (mode 600; `HOME_TTS_CONFIG` overrides), and the wrapper `~/workspace/scripts/home-tts.sh` itself is a symlink into the repository. A legacy configured wrapper with no config file is kept until its settings are migrated into the config (then re-run install, or `--force` to back it up and link). The supervisor hook detects wrapper/config/`HOME_TTS_WATCH_FILES` (model/voice/executable, …) changes and, once stable and validated, restarts only the resident service the wrapper started and recorded in its pidfile (deferred while synthesis runs; unknown listeners are never stopped; no `--stop`-style contract is required from the engine). The keepalive hook is the backup health check.
- Socket candidates: `HOME_TTS_SOCKET` (`off` disables) → `home-tts.sock` beside the privileged module → `home-tts.sock` at the space root → `/tmp/home-tts.sock`.
- If no insurance-queue token exists, one is generated with mode 600; the value is never shown, only its SHA-256 hash. Put that hash in the real config's `VOICE_WORKER_TOKEN_SHA256` and rebuild. Never put the token or reply text in code, README, logs, the screen, or chat.
- Token, hash, heartbeat, runtime state, cache, and model/reference/generated audio are real files outside git, not links. Registering the hooks themselves is a Muse-side operation.

What remains to set up: your TTS resident service and its real config file, the token hash entry, and hook registration.

## Notes on publishing and redistribution

- `client/src/assets/character.glb` and `icon.webp` have unconfirmed redistribution rights: exclude them when publishing and substitute your own. The wave BGM is CC0 and may be bundled.
- Keep real data (`app.db*`, `blobs/`), `DATA-PLAN.md`, `audits/`, the real config, and voice assets (model, reference/generated audio, token, socket, cache) out of anything published (separated via `.gitignore`).

## License

The code is MIT License (`LICENSE`, copyright RenoGo).

The wave BGM (`client/src/assets/waves.mp3`) is CC0, separate from the code's MIT license, and may be bundled and redistributed.

- "Gentle ocean waves fizzing bubbles 2.WAV" by jackmichaelking
- Source: https://freesound.org/people/jackmichaelking/sounds/610325/
- License: CC0 (public domain). Bundled as a ~26-second loop crossfaded from a 30-second preview excerpt
