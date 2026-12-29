// Shared hero helpers: time-of-day phase and picking the character's
// spoken lines (greetings, idle chatter). The phrases themselves live
// in lines.ts; talk replies are AI-generated server-side (see
// server/src/actions.ts and server/src/prompts.ts). The 3D room itself
// lives in room3d.ts (Three.js diorama).

import { USER_NAME } from "./config";
import { UI } from "./i18n";
import { DANCE_LINES, PET_LINES, WEATHER_LINES, phaseLines, placeLines } from "./lines";

export type WeatherKind = "clear" | "cloudy" | "rain" | "snow" | "fog" | "thunder" | null;
export type DayPhase = "dawn" | "day" | "dusk" | "night";

// Time-of-day label in the display language (wording in i18n.ts).
export const PHASE_LABEL: Record<DayPhase, string> = UI.phase;

// Anchor hours at which one phase fully owns the scene; between anchors the
// two neighbouring images crossfade, so the room light follows the real
// clock continuously instead of snapping at band boundaries.
const ANCHORS: Array<[number, DayPhase]> = [
  [0, "night"],
  [4.75, "night"],
  [6.25, "dawn"],
  [8, "day"],
  [16.25, "day"],
  [17.75, "dusk"],
  [19.25, "night"],
  [24, "night"],
];

export function phaseWeights(date = new Date()): Record<DayPhase, number> {
  const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  const weights: Record<DayPhase, number> = { dawn: 0, day: 0, dusk: 0, night: 0 };
  for (let i = 0; i < ANCHORS.length - 1; i++) {
    const a = ANCHORS[i];
    const b = ANCHORS[i + 1];
    if (!a || !b) continue;
    if (hour >= a[0] && hour <= b[0]) {
      const t = b[0] === a[0] ? 0 : (hour - a[0]) / (b[0] - a[0]);
      const s = t * t * (3 - 2 * t); // smoothstep
      weights[a[1]] += 1 - s;
      weights[b[1]] += s;
      return weights;
    }
  }
  weights.night = 1;
  return weights;
}

export function dominantPhase(date = new Date()): DayPhase {
  const w = phaseWeights(date);
  return (Object.entries(w) as Array<[DayPhase, number]>).sort((x, y) => y[1] - x[1])[0]?.[0] ?? "night";
}

// ---------- lines ----------
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] as T;

export function pickLine(weather: WeatherKind): string {
  if (weather && Math.random() < 0.45) return pick(WEATHER_LINES[weather]);
  return pick(phaseLines(USER_NAME)[dominantPhase()]);
}

// ---------- idle chatter: while the character is stopped (seated or
// standing still) they keep up a quiet monologue — fixed phrases only
// (lines.ts), chosen by where they are, the time of day, and the
// weather. No tokens involved.
export type IdlePlace =
  | "desk" | "sofa" | "bedSit" | "bedLie" | "bedSleep" | "cushion" | "floor"
  // standing patrol spots: gazing out of the window, on the rug, in
  // front of the desk / bookshelf, beside the plant
  | "window" | "rug" | "deskFront" | "shelf" | "plant";

export function pickIdleLine(weather: WeatherKind, place: IdlePlace): string {
  const r = Math.random();
  const places = placeLines(USER_NAME);
  if (place === "bedSleep") return pick(places.bedSleep);
  if (r < 0.55) return pick(places[place]);
  if (weather && r < 0.75) return pick(WEATHER_LINES[weather]);
  return pick(phaseLines(USER_NAME)[dominantPhase()]);
}

export const pickPetLine = () => pick(PET_LINES);
export const pickDanceLine = () => pick(DANCE_LINES);
