// Character voice. Two sources, one playback session at a time:
//  - generated audio: when the voice toggle is on, the
//    background agent may synthesise the whole talk reply in one
//    call to an optional VM-side TTS the user prepared and save
//    it together with the reply; the client plays that one file
//    (playAudioChunk below; several rows only from the legacy
//    chunk callbacks, played in order).
//  - the device's speech synthesis (Web Speech API): only the
//    fallback for a talk reply whenever its generated audio is
//    unavailable, fails, or takes too long. Fixed lines (the
//    acknowledgement on send, greetings, idle/interaction lines,
//    failure lines) are never read in the device voice: without
//    VM-side TTS audio they stay silent, bubble only, so the
//    character does not switch voices for stock phrases.
// Toggled from the voice button under the wave BGM button; the
// choice is remembered on this device. Starting a new utterance
// (a new line, a new talk, toggling voice off) stops whatever is
// playing, so a late reply is never read over a newer one.

import { LANG } from "./i18n";

export const VOICE_STORAGE_KEY = "home-voice-on";

export function readVoicePreference(): boolean {
  try {
    return localStorage.getItem(VOICE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveVoicePreference(on: boolean): void {
  try {
    localStorage.setItem(VOICE_STORAGE_KEY, on ? "1" : "0");
  } catch {
    // storage is optional
  }
}

/** Strip what should not be read aloud: code, URLs, markdown. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~|]/g, " ")
    .replace(/^\s*[-・]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split into short chunks: some engines cut a long utterance off
 * partway, so sentences (and over-long sentences at commas) are
 * queued one by one instead.
 */
export function chunkForSpeech(text: string): string[] {
  const sentences = text.match(/[^。！？.!?\n]+[。！？.!?]?/g) ?? [text];
  const chunks: string[] = [];
  for (const sentence of sentences) {
    let rest = sentence.trim();
    while (rest.length > 120) {
      const cut = Math.max(
        rest.lastIndexOf("、", 120),
        rest.lastIndexOf(",", 120),
        rest.lastIndexOf(" ", 120),
      );
      const at = cut > 40 ? cut + 1 : 120;
      chunks.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) chunks.push(rest);
  }
  return chunks.filter(Boolean);
}

// Preferred voice names per language: the softer/female voices the
// common platforms ship, so the character does not suddenly sound
// like a newsreader. Falls back to any voice in the language.
const PREFERRED_VOICES: Record<string, string[]> = {
  ja: ["kyoko", "o-ren", "haruka", "nanami", "ayumi", "sayuri", "mizuki"],
  en: ["samantha", "zira", "aria", "jenny", "female", "woman"],
};

function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const inLang = voices.filter((v) =>
    v.lang.toLowerCase().startsWith(LANG),
  );
  if (inLang.length === 0) return null;
  for (const name of PREFERRED_VOICES[LANG] ?? []) {
    const hit = inLang.find((v) => v.name.toLowerCase().includes(name));
    if (hit) return hit;
  }
  return inLang[0] ?? null;
}

// ---- playback session -------------------------------------------------
// One session at a time. beginVoiceSession() starts a new one and
// stops the previous playback; async chunk playback checks
// isCurrentVoiceSession() before playing each chunk, so audio from
// an older reply is dropped instead of spoken late.
let sessionCounter = 0;
let currentSession = 0;
let chunkAudio: HTMLAudioElement | null = null;
// Later chunks fetched while an earlier one is still playing, so
// playback does not pause on the network between chunks. Keyed by
// URL; cleared whenever a new session starts.
const preloadedChunks = new Map<string, HTMLAudioElement>();

function stopChunkAudio(): void {
  if (chunkAudio) {
    chunkAudio.pause();
    chunkAudio.removeAttribute("src");
    chunkAudio.load();
  }
  for (const audio of preloadedChunks.values()) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  preloadedChunks.clear();
}

/** Fetch a later chunk now so it can start without a load gap. */
export function preloadAudioChunk(url: string, session: number): void {
  if (!isCurrentVoiceSession(session) || preloadedChunks.has(url)) return;
  try {
    const audio = new Audio();
    audio.preload = "auto";
    audio.src = url;
    audio.load();
    preloadedChunks.set(url, audio);
  } catch {
    // playback will load it on demand instead
  }
}

export function beginVoiceSession(): number {
  currentSession = ++sessionCounter;
  stopChunkAudio();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  return currentSession;
}

export function isCurrentVoiceSession(session: number): boolean {
  return session === currentSession && session !== 0;
}

/** Stop all voice playback (device synthesis and generated audio). */
export function stopVoicePlayback(): void {
  currentSession = ++sessionCounter;
  stopChunkAudio();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

export function stopSpeaking(): void {
  stopVoicePlayback();
}

// A few samples of silence: playing it inside the send/toggle tap
// unlocks the shared audio element on mobile browsers, so a
// generated chunk that arrives seconds later can still play
// without a fresh tap. The same element is reused for every chunk.
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";

export function primeVoiceAudio(): void {
  try {
    if (!chunkAudio) chunkAudio = new Audio();
    chunkAudio.src = SILENT_WAV;
    void chunkAudio.play().catch(() => undefined);
  } catch {
    // playback will fall back to the device voice if this fails
  }
}

/**
 * Unlock the device voice inside a tap (send / voice toggle):
 * iOS only lets speechSynthesis speak after a user gesture has
 * queued an utterance, and a fallback queued seconds later
 * without that prime can sit silent forever — its onstart
 * never fires, which used to leave the reply hidden behind
 * "…" permanently when generated audio had failed. A silent,
 * near-instant utterance in the tap primes the engine; the
 * real fallback later cancels it (already finished) and speaks.
 */
export function primeDeviceVoice(): void {
  try {
    if (!("speechSynthesis" in window)) return;
    const utterance = new SpeechSynthesisUtterance(" ");
    utterance.volume = 0;
    utterance.rate = 10;
    utterance.lang = LANG === "ja" ? "ja-JP" : "en-US";
    window.speechSynthesis.speak(utterance);
  } catch {
    // the fallback watchdog still reveals the reply text
  }
}

export type ChunkPlayResult = "played" | "blocked" | "error" | "stale";

/**
 * Play one generated audio file (the whole reply, normally) and
 * resolve when it finishes.
 * "blocked" means the browser refused playback without a user
 * gesture (NotAllowedError — e.g. the page was reloaded before
 * the voice could be heard and no tap has unlocked audio yet);
 * the caller parks the reply voice and retries on the next tap
 * instead of falling back to a device voice that would be
 * blocked the same way. "error" is a load/decode failure (the
 * caller falls back to the device voice for the remainder), and
 * "stale" means a newer utterance superseded this session.
 */
export function playAudioChunk(
  url: string,
  session: number,
  // fired once, the moment sound actually starts (the reply text
  // is revealed then, never before it is heard)
  onStarted?: () => void,
): Promise<ChunkPlayResult> {
  if (!isCurrentVoiceSession(session)) return Promise.resolve("stale");
  // any device-voice fallback still speaking yields to the chunk
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  const preloaded = preloadedChunks.get(url);
  if (preloaded) preloadedChunks.delete(url);
  const audio = preloaded ?? chunkAudio ?? new Audio();
  chunkAudio = audio;
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    // Watchdogs: a chunk whose load/play stalls without any
    // event (network hang, range-request trouble, a wedged
    // element) must never leave the reply hidden behind "…"
    // forever. Not started within 10s counts as an error (the
    // caller falls back to the device voice, which reveals the
    // text); started but never ended resolves as played once
    // the known duration (or a generous cap) has passed.
    const startWatchdog = setTimeout(() => {
      if (!started) done("error");
    }, 10000);
    let endWatchdog: ReturnType<typeof setTimeout> | null = null;
    const done = (result: ChunkPlayResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(startWatchdog);
      if (endWatchdog) clearTimeout(endWatchdog);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("playing", onPlaying);
      resolve(
        result === "played" && !isCurrentVoiceSession(session)
          ? "stale"
          : result,
      );
    };
    const onEnded = () => done("played");
    const onError = () => done("error");
    const onPlaying = () => {
      if (started) return;
      started = true;
      clearTimeout(startWatchdog);
      const durationMs =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration * 1000 + 5000
          : 120000;
      endWatchdog = setTimeout(
        () => done("played"),
        Math.min(durationMs, 180000),
      );
      if (isCurrentVoiceSession(session)) onStarted?.();
    };
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("playing", onPlaying);
    if (!preloaded) audio.src = url;
    audio.play().catch((err: unknown) => {
      const name =
        err instanceof Error ? err.name : "";
      done(name === "NotAllowedError" ? "blocked" : "error");
    });
  });
}

/**
 * Speak a talk reply aloud with the device voice (the fallback
 * when its generated audio is unavailable), replacing whatever
 * is being read. Fixed lines never come through here. Returns
 * false when the device has no speech synthesis or the text has
 * nothing speakable in it.
 */
export function speakAloud(text: string, onStarted?: () => void): boolean {
  stopChunkAudio();
  if (!("speechSynthesis" in window)) return false;
  const cleaned = cleanForSpeech(text);
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return false;
  const synth = window.speechSynthesis;
  synth.cancel();
  const voice = pickVoice();
  let first = true;
  for (const chunk of chunkForSpeech(cleaned)) {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.lang = LANG === "ja" ? "ja-JP" : "en-US";
    if (voice) utterance.voice = voice;
    // a little higher and brighter than the device default
    utterance.pitch = 1.25;
    utterance.rate = 1.02;
    if (first && onStarted) {
      // The reply text is revealed when the fallback voice
      // actually starts, not when it is queued — but onstart
      // is not guaranteed: an unprimed/blocked engine on iOS
      // can queue the utterance silently forever (the "…"
      // never lifted and no voice played). Reveal on error
      // too, and after a short watchdog if neither arrives,
      // so the text is never held hostage by a silent engine.
      let fired = false;
      const fire = () => {
        if (fired) return;
        fired = true;
        onStarted();
      };
      utterance.onstart = fire;
      utterance.onerror = fire;
      setTimeout(fire, 2500);
    }
    first = false;
    synth.speak(utterance);
  }
  // Chrome sometimes starts paused after a cancel; nudge it.
  synth.resume();
  return true;
}
