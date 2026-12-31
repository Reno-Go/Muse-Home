# Home

> Japanese version: [README.md](README.md)

A Muse home screen (TypeScript space): a character lives in a pale blue-and-white 3D room overlooking the sea, following the clock and the weather, and you can talk to it in chat.

## What it does

- **Room**: full-screen 3D. Tap to walk, tap furniture to sit/lie, drag to orbit, long-press to pet. Light and sky follow the clock and weather (fetched from Open-Meteo with the location rounded to a ~11 km grid; the exact position is never sent or stored). Ocean-wave BGM included (CC0, see License).
- **Chat**: bottom-right button on phone widths, an always-open bar at 768px and up. Plain chat is answered directly by server-side inference; only tool-needing requests go to the owner's background agent. History is owner-only, and chat itself is owner-only.
- **Lights**: the side button opens the light window (all / bed / sofa / floor / main). Each lamp can link several HomeKit lights (one light belongs to at most one circuit); with "real link" on, the real lights switch together and bidirectional sync (off / 1 / 3 / 5 / 10 / 30 min) reflects real state back into the room. "Update from HomeKit" in the header fetches/refreshes the light list; manual sync is "Sync now" in the sync area. A chat light request with a unique target switches at once; an ambiguous one opens a choice window. Operations that may raise a permission card show a guidance window (15s grace for manual lights, 5s otherwise, never for automatic sync; approval itself happens in the main chat).
- **Voice (optional)**: the side voice toggle reads replies aloud. Until playback actually starts, the bubble and history show only "…". Without VM-side TTS, or on failure, it falls back to the device voice. See "Voice" below.
- **Diagnostics**: the left measurement button shows talk/light-job round-trip breakdowns (including which voice path succeeded: daemon / insurance queue / device-voice fallback — insurance only when enqueue → claim → write-back are all recorded, daemon only when the TTS ran and the reply never entered the queue; the audio-settled stamp alone decides neither) and a reload-vs-redraw check (boot count/time/verdict, operation/job/approval/finish times, where the boot sits against the operation/finish with the differences, refetch and render counts, WebGL quality tier, GL context loss). The latest operation record is kept in the device's session storage so a same-session reboot does not lose it; it is restored and shown after the reboot, with a finish the page never saw filled in from the server's record. No personal data, location, accessory IDs, or request IDs are recorded or shown.
- **Language**: Japanese when the device language is Japanese, English otherwise (UI, lines, AI replies).

State changes are partial updates only — no full-screen reload. The light window is memoised in sections, so only the part that changed re-renders.

## Installing into your Muse

Copy-paste prompt:

```text
Clone https://github.com/Reno-Go/Muse-Home.git and install it as a home space in my Muse environment following the README "Installing" steps. Do not overwrite an existing space. Create the real config files from the samples (client/src/config.ts, server/src/config.ts) and set USER_NAME / CHARACTER_NAME / SPACE_SLUG for my environment (real names only in the real config). Place a model meeting the requirements at client/src/assets/character.glb, or install with the guidance display and report that. Point @hatch/space-sdk at my environment's local path and turn any other absolute dependency paths into npm version pins. Build and audit through Muse's normal flow, and report what was verified and what was not, separately. Voice is optional: only if I want it, install with vm/install.sh (dry-run first) without overwriting an existing wrapper or token. Do not bring in real data, dev notes, audits, the original real config, the original model/icon, or build output.
```

Steps:

1. Clone into `~/workspace/ts-spaces/<slug>/` (do not overwrite an existing space). Keep `space.json`'s `slug`, the directory, the real config's `SPACE_SLUG`, and `vm/install.sh --slug` identical. In an existing environment the slug is tied to the database and VM-side paths, so do not change it just to rename the display. Leave `runtime`/`entry` as they are; match `platformVersion` to your environment.
2. Create the real config files (see "Name configuration").
3. Place a 3D model (see "3D model"; without one it still builds and shows placement guidance). Prepare `icon.webp` in your own environment too.
4. Point `@hatch/space-sdk` in `package.json` (a Muse-only SDK, not on npm) at your environment's `file:/opt/hatch/...` path. Turn any other leftover absolute paths into npm version pins, and regenerate `bun.lock` if it holds old paths. Add dependencies through Muse's mechanism (`web_artifacts.add_dependencies`).
5. Publish through Muse's normal flow (builder build and audit). The database is created fresh from `drizzle/` migrations; do not bring in the original `app.db`.
6. Verify: full-screen room, clock and weather, character (or placement guidance), chat reply, history window, display names not left as placeholders, phone-width layout.

Do not bring in: `app.db*` (real data), `DATA-PLAN.md`, `audits/`, `.harness/`, `AGENTS.md`, `.env*`, the original real config, the original `character.glb`/`icon.webp`, or build output (`node_modules/`, `dist/`, …).

## Name configuration

The real config (where real names go) is gitignored; only the placeholder samples are tracked.

```sh
cp client/src/config.sample.ts client/src/config.ts
cp server/src/config.sample.ts server/src/config.ts
```

Set `USER_NAME`/`CHARACTER_NAME` in both to your display name and the character's name (same values in both), and the server side's `SPACE_SLUG` to the install slug. Only when using VM-side TTS, also set the server side's `TTS_VOICE`/`TTS_INSTRUCTIONS`/`TTS_MODEL`/`TTS_HTTP_LANGS` and `VOICE_WORKER_TOKEN_SHA256` (the token's SHA-256 hash only — never the token itself) in the real config. Never put real names or the real hash in a sample. If a real config was ever committed, untrack it with `git rm --cached client/src/config.ts server/src/config.ts`.

## 3D model

The model is not in the repository. Place your own at `client/src/assets/character.glb` (GLB, fixed filename). Missing/unreadable shows the room with placement guidance.

Requirements (assumed by `client/src/room3d.ts`):

- Single mesh assumed. Textures, materials, and animation are unused; colour comes from vertex colours (`POSITION`/`COLOR_0`/`NORMAL` required).
- Axes in model space: `+x` = front (face), `+y` = right seen from the front, `+z` = up.
- Size and origin are auto-adjusted (height 1.16, feet at `y=0`).
- The cheek glow assumes pink vertex colour at the lower left/right of the front.

## Voice (optional VM-side TTS)

No specific TTS product, model, or voice is assumed; supply your own. Routes, in order:

1. **Unix socket (main)**: `POST /v1/audio/speech` (OpenAI-compatible; `input`/`lang`/`cache_class`, optionally `voice`/`instructions`/`model`) to a resident VM daemon, generating the whole reply in one call and returning the audio on the same socket. `GET /health` is the warmup check. Socket candidates: `HOME_TTS_SOCKET` (`off` disables) → `home-tts.sock` beside the privileged module → `home-tts.sock` at the space root → `/tmp/home-tts.sock`.
2. **HTTP (explicit config only)**: direct POST only when `HOME_TTS_URL` is set.
3. **Wrapper**: `HOME_TTS_CMD`, else `~/workspace/scripts/home-tts.sh`, called with `--lang`/`--text`/`--out`/`--cache-class`. `--warmup` support lets cold start finish first.

On failure/timeout (~90s overall) the reply enters the authenticated insurance queue when configured, and otherwise (or after 180s) is read by the device voice. Fixed lines (greetings, idle chatter) are never synthesized. Generated audio is stored temporarily and deleted on the next talk. Reply text, paths, and command output are never logged.

The voice cache has two classes: fixed light replies are **pinned** (unlimited), ordinary replies **transient** (newest 200 by default, `HOME_TTS_TRANSIENT_CACHE_MAX` to change). `HOME_TTS_CACHE=0` disables both. Outcomes (hit/miss/bypass/unmeasured) appear in the diagnostic readout.

### Installing the VM side (vm/install.sh)

Bundled: `vm/home-voice-worker.py` (resident daemon), `vm/home-tts.example.sh` (generic wrapper template), `vm/hooks/` (supervisor/keepalive scripts and hook definition templates), `vm/install.sh` (installer).

```sh
vm/install.sh --dry-run   # preview changes
vm/install.sh             # slug from space.json; --slug <slug> if different
```

- Everything installed is a **symlink** (absolute) back into the repository's `vm/`, never a copy. Updating the repository (`git pull` or editing `vm/`) updates the installed pieces at once; no re-install is needed for content changes. A running daemon does not reload itself, though — daemon code changes take effect at its next restart. Hook definitions (prompt/interval) are held by the registered hook, so template changes need re-registration in Muse. Absolute links break when the repository moves; re-run `install.sh` from the new location to repair them.
- The slug is not substituted into code; it is written to a real `space-slug` file in the runtime directory, which the daemon and supervisor read (`HOME_SPACE_SLUG` wins).
- Idempotent. Existing real files are replaced by links (a differing real file is first backed up to `<dst>.pre-symlink.bak`; edit on the repository side).
- An existing `~/workspace/scripts/home-tts.sh` (configured wrapper) is neither overwritten nor linked. If absent, a link to the template is created (`--force` backs it up and replaces it with the link). Editing through the link changes the template itself, so never write secrets or environment-specific settings into it — pass them via environment variables (`HOME_TTS_BIN`/`HOME_TTS_MODEL`/`HOME_TTS_VOICE_FILE`/`HOME_TTS_PORT`/`HOME_TTS_START_CMD`, …) or replace the link with a real copy first.
- If no insurance-queue token exists, one is generated with mode 600; the value is never shown, only its SHA-256 hash. Put that hash in the real config's `VOICE_WORKER_TOKEN_SHA256` and rebuild.
- Token, hash, heartbeat, runtime state, cache, model/reference/generated audio are real files outside git, not links. Registering the hooks themselves is a Muse-side operation.

What remains to set up: your TTS resident service and wrapper settings, the token hash entry, and hook registration.

### Insurance queue contract

Only replies whose daemon route failed enter it. The supervisor hook wakes an agent, which uses only these authenticated actions (there is no unauthenticated path):

1. `claimVoiceRequest` (`token` required): claims the oldest in-deadline request and returns the reply text, language, `cacheClass`, `claimId`, etc. (120s claim lease, max 3 attempts, no double claim).
2. Generate the whole reply in one wrapper call (pass `--cache-class` through unchanged).
3. Report with `completeVoiceRequest` (audio write-back, idempotent) or `failVoiceRequest` (short failure code). If the wrapper printed a `home-voice-cache:` line, pass it through as `cacheStatus`. Audio is wav/mp3/ogg/m4a, ≤12MB, magic-byte checked.

While the hash is unset, all worker actions are refused and failures fall back to the device voice. Never put the token or reply text in code, README, logs, the screen, or chat.

## Customizing

| File | Contents |
| --- | --- |
| `server/src/prompts.ts` | Character setup, routing instructions, agent instructions (ja/en) |
| `client/src/lines.ts` | Fixed lines (ja/en) |
| `client/src/i18n.ts` | Language detection and UI strings (ja/en), date/time formats |
| `client/src/config.ts` / `server/src/config.ts` | Real config (gitignored; see "Name configuration") |
| `vm/` | VM daemon, wrapper template, hooks, installer |

Names come from `config.ts`, so prompts and lines never need real names inline.

## Database and dependencies

The `drizzle/` migrations (0001–0016) create all current tables. Back up `app.db` before importing into an environment that has one. Dependencies are npm version pins (`three`, `lucide-react`, …) except `@hatch/space-sdk`, a Muse-only local-path reference (replace it to build outside Muse).

## Notes on publishing and redistribution

- `client/src/assets/character.glb` and `icon.webp` have unconfirmed redistribution rights: exclude them when publishing and substitute your own. The wave BGM is CC0 and may be bundled.
- Keep real data (`app.db*`), `DATA-PLAN.md` (contains request text and location details), `audits/`, the real config, and voice assets (model, reference/generated audio, token, socket, cache) out of anything published (separated via `.gitignore`).
- Check the rights and terms of your voice model and reference audio yourself.

## License

The code is MIT License (`LICENSE`, copyright RenoGo).

The wave BGM (`client/src/assets/waves.mp3`) is CC0, separate from the code, and may be bundled and redistributed.

- "Gentle ocean waves fizzing bubbles 2.WAV" by jackmichaelking
- Source: https://freesound.org/people/jackmichaelking/sounds/610325/
- License: CC0 (public domain). Bundled as a ~26-second loop crossfaded from a 30-second preview excerpt
