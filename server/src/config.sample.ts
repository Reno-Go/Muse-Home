// Sample display-name config (tracked in git).
// Copy this file to server/src/config.ts, replace the USER_NAME and
// CHARACTER_NAME placeholders with the names to show, and keep client/src/config.ts
// in sync (same values). config.ts itself is gitignored, so a real
// name written there is never committed; never put a real name in
// this sample file. SPACE_SLUG is this space's slug in your Muse
// environment (space.json "slug"); it is used only to tell the agent
// which space to save the task-status snapshot back to.
export const USER_NAME = "{{userName}}";
export const CHARACTER_NAME = "{{characterName}}";
export const SPACE_SLUG = "{{spaceSlug}}";

// Optional VM-side TTS (see README "Voice"): the voice name,
// reading instructions, and model sent to the resident local
// TTS service's speech endpoint, reached over a Unix socket
// (HOME_TTS_SOCKET, main route — a resident daemon you run on
// the VM accepts the request at once and returns the audio on
// the same socket) or explicitly configured HTTP
// (HOME_TTS_URL). Empty means the field is omitted and the
// service's own default applies. Put your real voice /
// instructions / model only in the gitignored config.ts, never
// in this sample; HOME_TTS_VOICE / HOME_TTS_INSTRUCTIONS /
// HOME_TTS_MODEL environment variables override these when set.
// TTS_HTTP_LANGS lists the reply languages the resident
// service (socket / HTTP routes) serves; other languages use
// the wrapper command / device voice instead (narrow it if
// your service speaks one language).
export const TTS_VOICE = "";
export const TTS_INSTRUCTIONS = "";
export const TTS_MODEL = "";
export const TTS_HTTP_LANGS: readonly string[] = ["ja", "en"];

// Optional authenticated insurance voice worker (see README
// "Voice"): the daemon route above is always tried first at
// reply-save time. Only when it fails and this holds the
// SHA-256 hex digest of a token you generated for your
// VM-side worker is the reply enqueued for that worker, which
// claims it with the token, generates the audio with your
// VM-side TTS, and writes it back through the
// token-authenticated worker actions. Only the hash belongs
// here (in the gitignored config.ts, never in this sample);
// the token itself stays with the worker on your VM — never
// commit it, and never put the real hash in this sample.
// Empty (the default) disables the worker actions entirely;
// a daemon-route failure then falls back to the device voice.
export const VOICE_WORKER_TOKEN_SHA256 = "";
