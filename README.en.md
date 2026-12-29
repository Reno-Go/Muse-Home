# Home

> 日本語版: [README.md](README.md)

A home screen where a character lives in a pale blue-and-white 3D room overlooking the sea, following the clock and the weather, and you can talk to it in chat.

At phone width the chat input opens from the round button at the bottom right; on wider screens (768px and up, e.g. a PC) the chat input bar is always open at the bottom and stays open after sending.

## Prompt to give your Muse (copy and paste)

To install this, paste the following block to your own Muse as-is.

```text
Clone https://github.com/Reno-Go/Muse-Home.git and, following the "Installing into Muse" steps in the README, install it as a home space in my Muse environment.

- Clone it into ~/workspace/ts-spaces/<slug>/ without overwriting an existing space
- Create the real config files (client/src/config.ts and server/src/config.ts) from the samples, replace USER_NAME with my display name, CHARACTER_NAME with the character's name, and SPACE_SLUG on the server side with the destination space's slug. Write the real name only in the real config, never in the samples
- Adapt the prompts, lines, UI wording, and names to my environment (server/src/prompts.ts, client/src/lines.ts, client/src/i18n.ts, config.ts; see "Customizable files" in the README)
- Place a 3D model meeting the README conditions (GLB format, axes, vertex colors) at client/src/assets/character.glb. If none is available, install first with the placement guidance shown and report that
- Adjust the local path for @hatch/space-sdk to my environment, and rewrite any other dependency that still has an absolute path to an npm version specifier
- Build through the normal Muse flow (builder build and audit); do not place build artifacts by hand
- Verify it works (full-screen room, clock and weather, character display, chat replies, history window, display name not left as the placeholder, layout at phone width) and report what was verified separately from what was not
- Do not bring over excluded items (real data such as app.db, DATA-PLAN.md, audits/, .harness/, AGENTS.md, .env*, the original real config, the original character.glb, icon.webp, or generated output such as node_modules/ and dist/)
```

## Installing into Muse (for another Muse)

This repository is a Muse TypeScript space (`runtime: "typescript"` in `space.json`). The steps below are not for running it standalone outside Muse; they describe how to bring it into your own Muse environment as a space. See the sections further down for details on names, the model, and what is excluded.

1. **Clone and place it**
   Clone the repository and put it at `~/workspace/ts-spaces/<slug>/` in your environment. If you change the slug, update `slug` in `space.json` (and `name` / `description` if needed) to match your environment. Leave `runtime` and `entry` (`client/dist/index.html`) as they are. `platformVersion` is managed by the environment, so match it to your environment's value and do not force-edit it. Make sure the destination is empty so you do not overwrite an existing space.
2. **Create the real config files**
   Following the steps in "Name configuration", copy the samples to create `client/src/config.ts` and `server/src/config.ts`, and replace the `USER_NAME` and `CHARACTER_NAME` placeholders with your user's display name and the character's name (the same values on the client and the server). Also replace `SPACE_SLUG` on the server side with the destination space's slug (the `slug` in `space.json`). Write the real name only in the real config files, never in the samples. To change the character's tone or lines, see "Customizable files".
3. **Place the 3D model**
   Put a model you made yourself, meeting the conditions in "Preparing the 3D model" (GLB format, axes, vertex colors), at `client/src/assets/character.glb`. The build succeeds even without a model — the room and placement guidance are shown — so you can add it later and rebuild. The icon (`icon.webp`) is also not included in the repository, so prepare or generate one in your own environment.
4. **Adjust the local path for `@hatch/space-sdk` to your environment**
   `@hatch/space-sdk` in `package.json` is a Muse-only SDK that is not on npm, referenced by a local path (`file:/opt/hatch/...`). Check whether that path exists in your environment, and if not, rewrite it to your environment's SDK location. Also, if any other dependency still has an absolute path from a previous environment (such as a `file:/home/...` tarball reference), rewrite it to an npm version specifier. If `bun.lock` contains absolute paths from an old environment, delete it and regenerate it. Add or change dependency packages through Muse's dependency mechanism (`web_artifacts.add_dependencies`); do not just run `bun add` / `bun install` by hand.
5. **Build and install**
   Build and publish through the normal Muse web-artifact flow (builder build and audit). Do not place build artifacts by hand (`.space-build/` and the like are generated output). The database is created fresh from the migrations in `drizzle/`, so do not bring over the original `app.db`; the chat history starts empty (see "Database (drizzle)" for how migrations are handled).
6. **Verify it works**
   Open the space and check the following.
   - The room is shown full-screen, with the clock and weather
   - The character is shown (or, if no model is placed, the placement guidance appears)
   - Talking to it shows an AI reply in a speech bubble
   - The chat history window opens (owner only)
   - The display names are not left as the placeholders (`{{userName}}` / `{{characterName}}`)
   - The layout is not broken at phone width
7. **Do not bring over excluded items**
   The following are not part of publishing or installation. If they are mixed into the clone source, do not import them; create them fresh in your environment or prepare your own (see ".gitignore exclusions" for details).
   - Real data: `app.db`, `app.db-shm`, `app.db-wal` (chat history, etc.)
   - Development notes, audits, and internal files: `DATA-PLAN.md`, `audits/`, `.harness/`, `AGENTS.md`, `.xmds-icon`
   - Secrets and config containing real names: `.env*`, the original `client/src/config.ts` / `server/src/config.ts` (create your own real config)
   - Assets with unconfirmed rights: the original `client/src/assets/character.glb`, `icon.webp` (replace with your own)
   - Dependencies and generated output: `node_modules/`, `client/dist/`, `server/dist/`, `.space-build/`, and other build artifacts

## Name configuration

Display names are not written directly in code; they live in config files. The real config files (the ones where you write the real name) are covered by `.gitignore` and never go into git; only the placeholder sample files are tracked.

| Purpose | Client | Server |
| --- | --- | --- |
| Sample (tracked in git) | `client/src/config.sample.ts` | `server/src/config.sample.ts` |
| Real config (not tracked) | `client/src/config.ts` | `server/src/config.ts` |

### Setup steps

1. Copy the samples to create the real config files.

   ```sh
   cp client/src/config.sample.ts client/src/config.ts
   cp server/src/config.sample.ts server/src/config.ts
   ```

2. In both of the `config.ts` files you created, replace the `USER_NAME` (`{{userName}}`) and `CHARACTER_NAME` (`{{characterName}}`) placeholders with your own name and the character's name. Do not leave either as a placeholder. Replace `SPACE_SLUG` (`{{spaceSlug}}`) on the server side with the destination space's slug (it identifies where the task-status check saves its snapshot back to).
3. Keep the client and server `config.ts` values identical.

Write the real name only in `config.ts`, never in the sample files. Note that `.gitignore` only applies to files that are not yet tracked by git. If you have already committed `config.ts` once, untrack it and commit again.

```sh
git rm --cached client/src/config.ts server/src/config.ts
```

## Customizable files

Wording that you may want to change is not hardcoded in the logic; it lives in the following files. To change it, edit only the relevant file and rebuild — no other code needs to be touched. When installing, adapt the names, tone, and lines to your own environment.

| File | What it contains | When to change it |
| --- | --- | --- |
| `server/src/prompts.ts` | The AI reply system prompt (Japanese and English versions; the character's personality, tone, and reply length), the conversation prompt template, and the agent instruction for the running-work check | When you want to change the character's personality or tone |
| `client/src/lines.ts` | The fixed line collection (Japanese and English versions; idle monologue by time of day / weather / place, reactions to petting / dancing / taps, and the reply-failure line) | When you want to change the fixed lines or their tone |
| `client/src/i18n.ts` | Display-language detection (the device's language setting) and the UI wording dictionary (Japanese and English versions; buttons, history, weather / time-of-day labels, guidance text), plus date/time formatting | When you want to change the UI wording or the language detection |
| `client/src/config.ts` / `server/src/config.ts` (real config, not tracked) | Display names (`USER_NAME` / `CHARACTER_NAME`, placeholders in the samples) and the server-side `SPACE_SLUG` | Always, when installing: write your own name and the character's name into the real config (see "Name configuration") |
| `client/src/config.sample.ts` / `server/src/config.sample.ts` | Templates for the real config (with placeholders, tracked in git) | Never write real names here; only when adding or removing settings |

Names are passed from `config.ts` into these files as arguments, so there is no need to write a real name directly in `prompts.ts` or `lines.ts`.

## Languages (Japanese / English)

The display language follows the device's language setting (`navigator.languages` / `navigator.language`): if the first language starts with `ja` the UI is Japanese, otherwise English. The UI wording, the fixed lines, the AI replies (prompts), and the running-work display all switch to that language.

No country information is obtained. There is no country detection from location and no reverse geocoding; location is never used for the language (the current location is used only to fetch the weather).

Wording is edited in these places:

- `client/src/i18n.ts` — language detection and the UI wording dictionary (Japanese and English versions)
- `client/src/lines.ts` — the fixed lines (Japanese and English versions)
- `server/src/prompts.ts` — the AI prompts (Japanese and English versions; the language of the running-work lines is specified here too)

Display names (`USER_NAME` / `CHARACTER_NAME` in `config.ts`) do not switch with the language; the configured names are shown as they are.

## Database (drizzle)

The migrations in `drizzle/` are squashed for fresh installs into a single `0001_initial.sql` that creates only the current tables (`chat_messages` and `task_status`). No SQL for removed features is included. At build/publish time, the Muse platform applies the migrations to create the tables.

If you bring this into an environment that already has a database (`app.db`): the SQL uses `CREATE TABLE IF NOT EXISTS`, so existing tables are left as they are and existing data such as chat history is expected to be preserved. However, behavior may differ depending on how the platform decides which migrations have been applied, so backing up `app.db` before importing is recommended.


## Dependencies

Dependencies, including `three`, `@types/three`, and `lucide-react`, are written as npm version specifiers (`dependencies` in `package.json`, plus `overrides` pinning transitive dependency versions). After cloning, they install as usual.

The one exception is `@hatch/space-sdk`. It is an SDK exclusive to the Muse platform, is not on npm, and remains a local-path reference (`file:/opt/hatch/...`) in `package.json`. If you publish or clone this and build it outside Muse, you will need to replace this dependency (the server actions, the client's RPC, and the build configuration all depend on this SDK).

## Preparing the 3D model

The character's 3D model is not included in the repository. Place a model you prepare yourself at the following location.

- Location: `client/src/assets/character.glb` (the file name must be `character.glb`)
- Format: GLB (glTF 2.0 binary)

Building without a model does not produce an error: an empty placeholder is created automatically and the room is shown. In that case the character is not displayed, and the screen shows guidance on where to place the model. Place a model and rebuild, and the character appears (you may overwrite the placeholder). The same guidance is shown if the model file is broken and cannot be read.

### Model requirements

The current code (`client/src/room3d.ts`) assumes a model with the following properties.

- A single mesh is assumed. Textures, materials, and animations are not used (the code replaces every mesh's material with a single vertex-color-enabled material).
- Express colors with vertex colors. The vertex attributes `POSITION` / `COLOR_0` / `NORMAL` are required; without `COLOR_0`, no color appears. Colors from the original textures or materials are not used.
- Axes in model coordinates: `+x` = front (the direction the face points), `+y` = right as seen from the front, `+z` = up. The code rotates this into room coordinates (`+z` = front, `+x` = right, `+y` = up). The height direction being `+z` and the face pointing toward `+x` are mandatory.
- Size and origin are adjusted automatically by the code. From the bounding box, it scales the height to 1.16 room units, centers it horizontally at the origin, and aligns the soles of the feet to `y=0`, so the model's actual size and origin position do not matter.
- No animation is needed. Movement is applied by the code as whole-body motion (walking, hopping, sitting, sleeping, and so on).
- Note: the cheek-glow shader assumes pink vertex colors at the lower left and right of the front (`+x` side). On a model without pink in those positions, the nighttime cheek glow may not appear (or an unintended spot may glow).

## Notes on publishing and redistribution

- `client/src/assets/character.glb` (the 3D model) and `icon.webp` (the icon) are included in the main copy because the room display needs them. However, their redistribution rights are unconfirmed, so when publishing or redistributing, exclude them and replace them with a model you made yourself (see "Preparing the 3D model" above) and your own icon.
- The wave BGM, `client/src/assets/waves.mp3`, is a CC0 recording (see "License" for the source), so it can stay bundled when publishing or redistributing.
- Treat real data such as chat history (`app.db`, etc.), audit screenshots (`audits/`), and development notes (`DATA-PLAN.md`) separately from the source, and do not include them in what you publish. In particular, `DATA-PLAN.md` contains request text and location information, so do not publish it.
- Weather is fetched by sending the device's current location to Open-Meteo. No fixed location values are included in the code.

## .gitignore exclusions

Real data, generated output, audits, and assets with unconfirmed rights are separated from what gets published via `.gitignore`.

- Real data: `app.db`, `app.db-shm`, `app.db-wal`
- Development notes: `DATA-PLAN.md` (contains request text and location information; do not publish)
- Audits and harness: `audits/`, `.harness/`
- Dependencies and generated output: `node_modules/`, `client/dist/`, `server/dist/`, `.space-build/`, `.space-build-cvm/`, `.space-build-cloudflare/`, `.space-build-cloudflare-staging/`, `*.tsbuildinfo*`
- Internal files: `AGENTS.md` (work instructions for the builder), `.xmds-icon`
- Secret config: `.env*` (except `.env.example`)
- Real config containing real names: `client/src/config.ts`, `server/src/config.ts` (the placeholder `config.sample.ts` files are tracked in git)
- Assets with unconfirmed rights: `client/src/assets/character.glb`, `icon.webp` (kept because the app needs them to function; exclude only when publishing, and replace with your own)

## License

The code is under the MIT License (`LICENSE`). Copyright holder: RenoGo.

The wave BGM (`client/src/assets/waves.mp3`) is CC0, separate from the code. It may be bundled and redistributed as-is.

- "Gentle ocean waves fizzing bubbles 2.WAV" by jackmichaelking
- Source: https://freesound.org/people/jackmichaelking/sounds/610325/
- License: CC0 (public domain). Bundled as a ~26-second loop, trimmed from the 30-second preview with the seam crossfaded
