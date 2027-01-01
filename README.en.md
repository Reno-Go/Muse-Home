# Home

> Japanese version: [README.md](README.md)

A Muse home screen (TypeScript space). Installation is done by Muse or an engineer.

## Installation order

1. [Clone and placement](#1-clone-and-placement)
2. [Real config](#2-real-config)
3. [Model and icon (optional)](#3-model-and-icon-optional)
4. [Dependencies and database](#4-dependencies-and-database)
5. [Build and verify](#5-build-and-verify)
6. [Voice (optional)](#6-voice-optional)

Other sections: [Publishing and redistribution](#publishing-and-redistribution) / [License](#license)

Prompt for Muse:

```text
Clone https://github.com/Reno-Go/Muse-Home.git and install it following steps 1–5 of the README "Installation order" (step 6 only if I ask for it). Do not overwrite an existing space. Report what was verified and what was not, separately.
```

## 1. Clone and placement

```sh
git clone https://github.com/Reno-Go/Muse-Home.git ~/workspace/ts-spaces/<slug>
```

- Do not overwrite an existing space.
- Keep `space.json`'s `slug` identical to the directory name. Changing the slug makes it a different space (database, blobs, and VM-side paths are tied to the slug).
- Match `platformVersion` to your environment. Leave `runtime`/`entry` unchanged.

## 2. Real config

```sh
cp client/src/config.sample.ts client/src/config.ts
cp server/src/config.sample.ts server/src/config.ts
```

- Set `USER_NAME`/`CHARACTER_NAME` to the same values in both files.
- Set the server side's `SPACE_SLUG` to the slug from step 1.
- Never write real names or the real hash into a sample. Voice settings are done in [step 6](#6-voice-optional).

## 3. Model and icon (optional)

- Model: place it at `client/src/assets/character.glb`. Without one it still builds and shows placement guidance.
- Icon: place `icon.webp`.

Model requirements:

- Single mesh. `POSITION`/`COLOR_0`/`NORMAL` required. Textures, materials, and animation are unused.
- Axes: `+x` = front, `+y` = right seen from the front, `+z` = up.
- Size and origin are auto-adjusted (height 1.16, feet at `y=0`).
- The cheek glow assumes pink vertex colour at the lower left/right of the front.

## 4. Dependencies and database

- Point `@hatch/space-sdk`'s `file:` path at your environment.
- Other dependencies are npm version pins. Turn any leftover local-tarball pins back into npm pins and regenerate `bun.lock`.
- Add dependencies through Muse's mechanism (`web_artifacts.add_dependencies`).
- The database is created fresh from the `drizzle/` migrations. Back up `app.db` before importing into an environment that has one.

## 5. Build and verify

- Publish through Muse's normal flow (builder build and audit).
- Verify: the page displays, display names are not placeholders, and the phone-width layout is intact.
- Record what was verified and what was not, separately.

## 6. Voice (optional)

Only if you want VM-side TTS. Supply your own TTS engine, model, and reference audio (no specific product is assumed).

A hook is Muse's mechanism for running a script periodically and waking an agent only when a condition is met. The script itself runs at its interval even when no agent is woken, and simply exits. Two are used here:

- `home-voice-worker` (5-second poll, supervisor): voice-daemon health checks and restarts, TTS wrapper/config/watch-file change detection and resident-service restarts, symlink self-healing, and hook-definition drift detection. It normally wakes no agent; it wakes one only on restart/TTS-recovery failure, a queued insurance request waiting 15s+, or definition drift.
- `home-tts-keepalive` (300-second poll, backup): checks the TTS resident service's `/health`. If it does not respond, it tries starting it via the wrapper's `--warmup`, and wakes an agent after 3 consecutive failures.

1. Install.

   ```sh
   vm/install.sh --dry-run
   vm/install.sh            # slug from space.json; --slug <slug> if different
   ```

2. Set `HOME_TTS_*` in `~/workspace/scripts/private/home-tts.env` (mode 600; `HOME_TTS_CONFIG` overrides). See `vm/home-tts.example.sh` for the keys. If a legacy wrapper was kept, migrate its settings into this file and re-run `install.sh` (or use `--force`).
3. Set `TTS_VOICE`/`TTS_INSTRUCTIONS`/`TTS_MODEL`/`TTS_DAEMON_LANGS` in `server/src/config.ts`, put the hash printed by `install.sh` in `VOICE_WORKER_TOKEN_SHA256`, and rebuild. Never write the token itself.
4. Ask your Muse agent to "register the two hooks via `hooks.add`". Registration is an agent-side operation; it cannot be done from `install.sh` or a terminal.

   - `home-voice-worker`: definition `vm/hooks/home-voice-worker.json`, `script` = the full content of `vm/hooks/home-voice-worker.launcher.sh`
   - `home-tts-keepalive`: definition `vm/hooks/home-tts-keepalive.json`, `script` = the full content of `vm/hooks/home-tts-keepalive.launcher.sh`
   - When asked, the agent internally makes these calls (`prompt`/`script` abbreviated here; in reality each file's full content. The JSON's `script_path`/`enabled`/`version`/`presentation_locale` are not passed):

     ```text
     hooks.add({
       id: "home-voice-worker",
       prompt: "<full prompt from vm/hooks/home-voice-worker.json>",
       poll_interval_secs: 5,
       script_timeout_secs: 180,
       delivery: [{ surface: "main" }],
       script: "<full content of vm/hooks/home-voice-worker.launcher.sh>",
     })
     hooks.add({
       id: "home-tts-keepalive",
       prompt: "<full prompt from vm/hooks/home-tts-keepalive.json>",
       poll_interval_secs: 300,
       script_timeout_secs: 120,
       delivery: [{ surface: "main" }],
       script: "<full content of vm/hooks/home-tts-keepalive.launcher.sh>",
     })
     hooks.dry_run({ id: "home-voice-worker" })
     hooks.enable({ id: "home-voice-worker" })
     hooks.dry_run({ id: "home-tts-keepalive" })
     hooks.enable({ id: "home-tts-keepalive" })
     ```

     If a hook already exists, the agent calls `hooks.update` with the same arguments instead of `hooks.add`.
   - The registered `script` is the launcher, which reads the repository's `vm/hooks/<id>.sh` on every run, so updates to that file apply automatically from the next poll (no re-registration). Changes to the JSON definition (`prompt`/interval/timeout) are detected by the supervisor hook (`home-voice-worker`), which wakes an agent to re-register via `hooks.update` (no manual work). Changing the launcher itself requires re-registration
5. Verify.

   ```sh
   ~/workspace/scripts/home-voice-worker.py health
   ~/workspace/scripts/home-tts.sh --warmup
   ```

Notes:

- Installed files are symlinks into the repository's `vm/`. Edit the repository files; re-run `install.sh` after moving the repository.
- Socket candidates: `HOME_TTS_SOCKET` (`off` disables) → `home-tts.sock` beside the privileged module → `home-tts.sock` at the space root → `/tmp/home-tts.sock`.
- Keep the token, real config, model, reference audio, and generated audio out of git, logs, the screen, and chat.

## Publishing and redistribution

- `character.glb` and `icon.webp` are not in the repository. Checking the rights of assets you supply is your own responsibility.
- Keep the real config, real data (`app.db*`, `blobs/`), audit material, and voice assets (model, reference/generated audio, token, socket, cache) out of anything published.

## License

Code: MIT License (`LICENSE`, copyright RenoGo).

Wave BGM (`client/src/assets/waves.mp3`): CC0. "Gentle ocean waves fizzing bubbles 2.WAV" by jackmichaelking, source https://freesound.org/people/jackmichaelking/sounds/610325/
