// Three.js interior hero: a pale blue-white room by the sea, lit by the
// real clock and tinted by the real weather.
//
// The character is loaded from a real
// 3D model (assets/character.glb, vertex-coloured): a fluffy cream rounded
// body, pale cream face, black round eyes, a small smile, pink cheeks,
// drooping arms, and small feet. The whole model turns toward its
// direction of travel, so it remains solid from the front, side, back,
// and every camera angle. Shell fur (decimated copies of the mesh pushed
// out along their normals, strand-patterned in the shader, kept off the
// face) gives the plush silhouette the vertex colours alone cannot, and
// a cheek-only emissive keeps the pink readable under night lighting.
//
// Movement is a small fixed-step physics simulation (120 Hz substeps with
// render interpolation): velocity/acceleration steering along an A* path,
// circle-vs-AABB/circle collision with push-out and wall sliding, gravity
// with damped bounces, and grab-and-throw with friction. The ground is not
// flat: the centre rug has real thickness, so the floor height follows the
// rug surface while the character stands on it and eases back to the boards at its
// edge (see groundHeightAt). No network and no tokens: rendering and
// physics are purely client-side.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { pickIdleLine, type IdlePlace, type WeatherKind } from "./scene";
import { INTERACTION_LINES } from "./lines";
import {
  diagNoteContextLost,
  diagNoteContextRestored,
  diagNotePerfFirstFrame,
  diagNotePerfFrame,
  diagNotePerfInit,
  diagNotePerfStep,
  diagNoteQuality,
} from "./reloadDiag";
import {
  FrameGovernor,
  classifyInitialQuality,
  type PerfPlan,
} from "./perfGovernor";
// NOTE (publishing): assets/character.glb and the space icon (icon.webp)
// are included only because the room needs them to run. Their
// redistribution rights are unconfirmed, so exclude both when
// publishing or redistributing this code and replace them with
// your own model and icon.
import characterUrl from "./assets/character.glb";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] as T;
const damp = (cur: number, target: number, lambda: number, dt: number) =>
  THREE.MathUtils.damp(cur, target, lambda, dt);
const smoothstep = (lo: number, hi: number, v: number) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Shortest-arc damped angle, so yaw never snaps or spins the long way. */
function dampAngle(cur: number, target: number, lambda: number, dt: number) {
  let d = (target - cur) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return cur + d * (1 - Math.exp(-lambda * dt));
}

// ---------- procedural textures (fabric / wood / wall / rug) ----------
function canvasTexture(
  w: number,
  h: number,
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
  opts: { repeat?: [number, number]; srgb?: boolean } = {},
): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (g) draw(g, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1]);
  tex.anisotropy = 8;
  if (opts.srgb !== false) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Deterministic pseudo-random so textures look the same every load. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function woodTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 512, (g, w, h) => {
    const rnd = seeded(1234);
    g.fillStyle = "#f0ece4";
    g.fillRect(0, 0, w, h);
    const planks = 6;
    const pw = w / planks;
    for (let p = 0; p < planks; p++) {
      const tone = 0.92 + rnd() * 0.16;
      g.fillStyle = `rgb(${Math.round(244 * tone)},${Math.round(240 * tone)},${Math.round(232 * tone)})`;
      g.fillRect(p * pw, 0, pw, h);
      // grain streaks
      for (let i = 0; i < 46; i++) {
        const x = p * pw + rnd() * pw;
        g.strokeStyle = `rgba(150,145,132,${0.04 + rnd() * 0.09})`;
        g.lineWidth = 0.6 + rnd() * 1.6;
        g.beginPath();
        g.moveTo(x, -10);
        g.bezierCurveTo(x + rand(-4, 4), h * 0.33, x + rand(-4, 4), h * 0.66, x + rand(-3, 3), h + 10);
        g.stroke();
      }
      // plank seams + staggered end joints
      g.fillStyle = "rgba(150,148,138,0.35)";
      g.fillRect(p * pw - 1, 0, 2, h);
      const joint = rnd() * h;
      g.fillRect(p * pw, joint, pw, 2);
    }
  }, { repeat: [2.2, 1.8] });
}

function fabricTexture(base: string, fleck: string, seed = 77): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g, w, h) => {
    const rnd = seeded(seed);
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 5200; i++) {
      g.fillStyle = rnd() < 0.5 ? fleck : "rgba(255,255,255,0.10)";
      g.globalAlpha = 0.05 + rnd() * 0.12;
      g.fillRect(rnd() * w, rnd() * h, 1.6, 1.1);
    }
    g.globalAlpha = 0.07;
    g.strokeStyle = fleck;
    for (let y = 0; y < h; y += 3) {
      g.beginPath();
      g.moveTo(0, y + rnd());
      g.lineTo(w, y + rnd());
      g.stroke();
    }
    g.globalAlpha = 1;
  }, { repeat: [2, 2] });
}

function wallTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g, w, h) => {
    const rnd = seeded(41);
    g.fillStyle = "#e2ecf4";
    g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 32) {
      g.fillStyle = "rgba(255,255,255,0.16)";
      g.fillRect(x, 0, 14, h);
      g.fillStyle = "rgba(105,145,185,0.16)";
      g.fillRect(x + 14, 0, 2, h);
    }
    for (let i = 0; i < 1600; i++) {
      g.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.12)" : "rgba(140,170,198,0.10)";
      g.fillRect(rnd() * w, rnd() * h, 1.4, 1.4);
    }
  }, { repeat: [3, 1.6] });
}

function rugTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 512, (g, w, h) => {
    const rnd = seeded(9);
    g.fillStyle = "#f7fafc";
    g.fillRect(0, 0, w, h);
    // watercolor pools of blue, like the reference rug
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w, y = rnd() * h, r = 40 + rnd() * 130;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() < 0.3 ? "36,80,126" : rnd() < 0.6 ? "127,179,213" : "207,227,239";
      grad.addColorStop(0, `rgba(${tone},${0.1 + rnd() * 0.14})`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.45 + rnd() * 0.4), rnd() * Math.PI, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = rnd() < 0.5 ? "rgba(126,164,198,0.16)" : "rgba(255,255,255,0.24)";
      g.fillRect(rnd() * w, rnd() * h, 2, 1.4);
    }
  });
}

function blanketTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = "#2c5a8c";
    g.fillRect(0, 0, w, h);
    const rnd = seeded(31);
    for (let i = 0; i < 3600; i++) {
      g.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.13)" : "rgba(90,130,165,0.13)";
      g.fillRect(rnd() * w, rnd() * h, 1.7, 1.2);
    }
    // tiny stars on the deep-blue throw
    const srnd = seeded(97);
    g.fillStyle = "rgba(255,255,255,0.8)";
    for (let i = 0; i < 90; i++) {
      const x = srnd() * w, y = srnd() * h, r = 0.8 + srnd() * 1.6;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  }, { repeat: [1.6, 1.6] });
}

function screenTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 160, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "#6fa8d2");
    grad.addColorStop(0.55, "#cfe7f6");
    grad.addColorStop(1, "#f2dcc8");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.fillStyle = "rgba(255,255,255,0.75)";
    g.beginPath();
    g.arc(w * 0.74, h * 0.3, 17, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "rgba(62,105,150,0.55)";
    g.beginPath();
    g.moveTo(0, h * 0.78);
    g.quadraticCurveTo(w * 0.3, h * 0.55, w * 0.55, h * 0.74);
    g.quadraticCurveTo(w * 0.8, h * 0.9, w, h * 0.72);
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.fill();
  });
}


/** Rain streaks for the window glass. */
function rainGlassTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 320, (g, w, h) => {
    const rnd = seeded(55);
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 130; i++) {
      const x = rnd() * w, y = rnd() * h, len = 14 + rnd() * 70;
      const grad = g.createLinearGradient(x, y, x, y + len);
      grad.addColorStop(0, "rgba(230,244,255,0)");
      grad.addColorStop(0.7, `rgba(230,244,255,${0.25 + rnd() * 0.4})`);
      grad.addColorStop(1, "rgba(230,244,255,0.75)");
      g.strokeStyle = grad;
      g.lineWidth = 1 + rnd() * 1.6;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (rnd() - 0.5) * 3, y + len);
      g.stroke();
      g.fillStyle = "rgba(240,250,255,0.8)";
      g.beginPath();
      g.arc(x, y + len, 1.4 + rnd() * 1.6, 0, Math.PI * 2);
      g.fill();
    }
  });
}

function starShape(outer: number, inner: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function moonShape(r: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, r, Math.PI * 0.32, Math.PI * 1.68, false);
  shape.absarc(r * 0.42, 0, r * 0.82, Math.PI * 1.62, Math.PI * 0.38, true);
  shape.closePath();
  return shape;
}

function softSprite(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(255,255,255,0.55)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  return new THREE.CanvasTexture(c);
}

/** Alpha that fades on every edge, so light shafts have no hard rectangle. */
function shaftTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const img = g.createImageData(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const u = x / 127, v = y / 127;
        const edge = Math.sin(u * Math.PI) ** 1.6 * Math.sin(v * Math.PI) ** 0.8;
        const i = (y * 128 + x) * 4;
        const grey = Math.round(255 * edge);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = grey;
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }
  return new THREE.CanvasTexture(c);
}

function mat(
  color: number,
  roughness = 0.92,
  extra: Partial<THREE.MeshStandardMaterialParameters> = {},
) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, ...extra });
}

// ---------- time-of-day lighting stops (real clock, continuous) ----------
interface LightStop {
  h: number;
  skyTop: number; skyBot: number; sea: number; seaHi: number; fog: number;
  hemiSky: number; hemiGround: number; hemiI: number;
  sun: number; sunI: number; starO: number; shaftO: number; dark: number;
}
const STOPS: LightStop[] = [
  { h: 0,    skyTop: 0x0d1d38, skyBot: 0x2d4d78, sea: 0x17365c, seaHi: 0xa9cbe8, fog: 0x243d5e, hemiSky: 0x4d6f9c, hemiGround: 0x24334a, hemiI: 0.78, sun: 0xbdd4f2, sunI: 0.62, starO: 0.95, shaftO: 0.07, dark: 1 },
  { h: 4.75, skyTop: 0x162c52, skyBot: 0x41648f, sea: 0x21466e, seaHi: 0xb4d2ec, fog: 0x2e4a6e, hemiSky: 0x5b7fae, hemiGround: 0x2a3c56, hemiI: 0.82, sun: 0xc4d8f4, sunI: 0.66, starO: 0.82, shaftO: 0.09, dark: 0.94 },
  { h: 6.25, skyTop: 0x4d7fb2, skyBot: 0xd9c9bd, sea: 0x4d7fa8, seaHi: 0xffdfba, fog: 0x8fabc4, hemiSky: 0x9dbfdd, hemiGround: 0x66758c, hemiI: 0.8, sun: 0xffd3a2, sunI: 1.35, starO: 0.18, shaftO: 0.3, dark: 0.48 },
  { h: 9,    skyTop: 0x5f9fd0, skyBot: 0xcfe8f5, sea: 0x4d84b4, seaHi: 0xffffff, fog: 0xa9c6dd, hemiSky: 0xb9d7ee, hemiGround: 0x7d93aa, hemiI: 0.94, sun: 0xfff0d8, sunI: 1.85, starO: 0.03, shaftO: 0.22, dark: 0.18 },
  { h: 15.5, skyTop: 0x5792c6, skyBot: 0xc4ddef, sea: 0x477cae, seaHi: 0xfff0d4, fog: 0xa2bfd8, hemiSky: 0xaed0ea, hemiGround: 0x768ca4, hemiI: 0.9, sun: 0xffe9c8, sunI: 1.72, starO: 0.04, shaftO: 0.24, dark: 0.22 },
  { h: 17.75,skyTop: 0x42679e, skyBot: 0xe0b490, sea: 0x406a96, seaHi: 0xffcf9e, fog: 0x8b9bb8, hemiSky: 0x8fabd2, hemiGround: 0x5d6a84, hemiI: 0.76, sun: 0xffb87e, sunI: 1.45, starO: 0.16, shaftO: 0.34, dark: 0.55 },
  { h: 19.25,skyTop: 0x183158, skyBot: 0x476b96, sea: 0x27496e, seaHi: 0xbcd6f2, fog: 0x324c6c, hemiSky: 0x5d7fae, hemiGround: 0x2c3e58, hemiI: 0.82, sun: 0xc9dcf6, sunI: 0.7, starO: 0.8, shaftO: 0.1, dark: 0.92 },
  { h: 24,   skyTop: 0x0d1d38, skyBot: 0x2d4d78, sea: 0x17365c, seaHi: 0xa9cbe8, fog: 0x243d5e, hemiSky: 0x4d6f9c, hemiGround: 0x24334a, hemiI: 0.78, sun: 0xbdd4f2, sunI: 0.62, starO: 0.95, shaftO: 0.07, dark: 1 },
];

/**
 * Colour of the sky as it appears at the very top of the screen (behind
 * the host's back/title/menu buttons). App paints the root backdrop
 * behind the canvas with this, so the moment before the canvas first
 * paints already matches the top safe area's colour at any hour. It
 * reproduces what the top edge
 * actually renders: the sky shader mixes skyBot→skyTop in linear space
 * (THREE.Color converts the hex stops, and the shader outputs those
 * linear values directly), the top of the frame sits near the top of
 * that gradient, and Hero's CSS grade darkens it further.
 */
function topSkyColorAt(date: Date): string {
  const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  let a = STOPS[0] as LightStop;
  let b = STOPS[STOPS.length - 1] as LightStop;
  for (let i = 0; i < STOPS.length - 1; i++) {
    const s0 = STOPS[i] as LightStop;
    const s1 = STOPS[i + 1] as LightStop;
    if (hour >= s0.h && hour <= s1.h) {
      a = s0;
      b = s1;
      break;
    }
  }
  const tRaw = b.h === a.h ? 0 : (hour - a.h) / (b.h - a.h);
  const t = tRaw * tRaw * (3 - 2 * tRaw);
  const linear = (hexColor: number, shift: number) => {
    const v = ((hexColor >> shift) & 0xff) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const stop = (pick: (s: LightStop) => number, shift: number) =>
    linear(pick(a), shift) * (1 - t) + linear(pick(b), shift) * t;
  const channel = (shift: number) => {
    // sky gradient near the top of the frame, then Hero's grade:
    // linear top gradient, top legibility gradient, vignette
    let v = stop((s) => s.skyBot, shift) * 0.15 + stop((s) => s.skyTop, shift) * 0.85;
    const overlays: Array<[number, number]> = [
      [0.2, [30, 68, 112][shift === 16 ? 0 : shift === 8 ? 1 : 2] as number],
      [0.16, [29, 61, 95][shift === 16 ? 0 : shift === 8 ? 1 : 2] as number],
      [0.12, [24, 54, 92][shift === 16 ? 0 : shift === 8 ? 1 : 2] as number],
    ];
    for (const [alpha, overlay] of overlays) {
      v = v * (1 - alpha) + (overlay / 255) * alpha;
    }
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  const hex = (v: number) => v.toString(16).padStart(2, "0");
  return `#${hex(channel(16))}${hex(channel(8))}${hex(channel(0))}`;
}

type IdleState = "sway" | "wave" | "look" | "sleepy" | "hop" | "spin";
const IDLE_STATES: IdleState[] = ["sway", "wave", "look", "sleepy", "hop", "spin", "sway", "look"];


// ---------- colliders: every piece of furniture registers one ----------
interface BoxCollider { kind: "box"; x0: number; x1: number; z0: number; z1: number }
interface CircleCollider { kind: "circle"; x: number; z: number; r: number }
type Collider = BoxCollider | CircleCollider;

// Body core plus part of the drooping arms (the current model's hands
// reach ~0.54 from the centre, so fingertips may still graze furniture;
// a full arm-span radius would block the bed/table corridor entirely).
const CHAR_RADIUS = 0.42;
const BOUNDS = { x0: -3.1, x1: 3.1, z0: -2.05, z1: 2.72 };
const COLLIDERS: Collider[] = [
  { kind: "box", x0: -3.55, x1: -1.92, z0: -0.68, z1: 2.08 },  // bed (west)
  { kind: "circle", x: -2.95, z: -1.18, r: 0.3 },              // side table
  { kind: "circle", x: -2.85, z: -1.88, r: 0.34 },             // plant (NW)
  { kind: "box", x0: 2.08, x1: 3.55, z0: -1.08, z1: 1.5 },     // curved sofa (east)
  { kind: "box", x0: 2.7, x1: 3.55, z0: -2.5, z1: -1.2 },      // low TV shelf (NE)
  { kind: "circle", x: 2.38, z: -1.95, r: 0.26 },              // sphere lamp (NE)
  { kind: "circle", x: 2.2, z: -1.4, r: 0.24 },                // floor lamp, in front of the sphere lamp
  { kind: "box", x0: -0.88, x1: 0.68, z0: -0.28, z1: 0.78 },   // glass table (centre)
  { kind: "circle", x: 1.25, z: 1.18, r: 0.36 },               // floor cushion
  // invisible filler in the dead gap between chair, cushion and sofa:
  // the body cannot fit through there, but without it the concave
  // pocket between the three colliders trapped the character (push-outs from
  // two surfaces cancelled the steering and no replan could escape)
  { kind: "circle", x: 1.98, z: 1.78, r: 0.34 },
  { kind: "box", x0: 0.5, x1: 2.8, z0: 2.4, z1: 3.15 },       // desk (south)
  { kind: "circle", x: 1.68, z: 2.14, r: 0.38 },               // desk chair
  { kind: "box", x0: -1.6, x1: -0.3, z0: 2.68, z1: 3.15 },    // arch bookshelf (south)
];

// ---------- seats & daily rhythm ----------
// the character follows the real clock: desk chair for work blocks, sofa (or a
// wander, or the bed edge) on breaks, lying in bed at night. A seat is
// reached by walking to its approach point on the floor, then a short
// hop transition onto the seat surface; collisions and gravity are
// suspended while mounting/seated/dismounting so the body never clips
// through the furniture it sits on. rootY is the model origin height
// (soles for sitting, back plane for lying) including a plush sink.
type SeatKind = "desk" | "sofa" | "bedSit" | "bedLie" | "bedSleep" | "cushion";
type Activity = "work" | "break" | "sleep";
interface SeatDef {
  approach: [number, number];
  pos: [number, number];
  rootY: number;
  heading: number;
  // seated squash: the single mesh cannot bend at the waist, so a
  // shorter, slightly wider body sells "sitting" instead of standing
  // sunk into the furniture
  scaleXZ?: number;
  scaleY?: number;
}
const SEATS: Record<SeatKind, SeatDef> = {
  // PC chair facing the desk/screen (+z); seat top 0.55. The seat is
  // deep (front edge tucked under the desk) and the body sits well
  // back on it, squashed down and in (scaleXZ/scaleY), so the butt
  // rests against the backrest's front face instead of bulging out
  // past it toward the room, and the arms stay inside the seat and
  // backrest outline. (Effective XZ scale is ~0.75 after the squash
  // compensation in poseCharacter, so the body core reaches z≈1.83,
  // just behind the backrest face at z≈1.84.)
  // Approach from the south-west: the straight-on point north of the
  // chair sits inside the floor cushion's collider, so a path could
  // never actually end there and the mount never triggered.
  desk: { approach: [0.55, 1.9], pos: [1.68, 2.14], rootY: 0.52, heading: 0, scaleXZ: 0.66, scaleY: 0.82 },
  // sofa cushion top 0.69 facing west (-x), sink 0.20, feet at the edge
  sofa: { approach: [1.52, -0.18], pos: [2.58, -0.18], rootY: 0.49, heading: -Math.PI / 2 },
  // Sitting on the bed's east edge facing the room (+x): the seat of
  // the body rests on the duvet (top 0.67, only a plush sink) while
  // the feet dangle past the edge (x -1.98) instead of the whole
  // lower body sinking through the mattress.
  bedSit: { approach: [-1.42, 0.95], pos: [-2.3, 0.95], rootY: 0.6, heading: Math.PI / 2, scaleXZ: 1.02, scaleY: 0.85 },
  // Daytime flop: lying diagonally across the duvet/throw, face up,
  // head toward the pillows. Same lying pose as the night sleep but
  // a lazier angle, chosen on breaks and by tapping the bed again.
  bedLie: { approach: [-1.42, 1.05], pos: [-2.12, 1.5], rootY: 0.95, heading: 0.62 },
  // Night sleep: lying straight along the bed (head north on the
  // pillows, feet south, face up, body centred on the bed's width),
  // heading 0 so the lying body runs parallel to the bed instead of
  // diagonally across it. rootY puts the back plane on the duvet
  // with a soft sink. The sleep futon (buildRoom) is pulled over
  // the lower body in this pose; see poseCharacter.
  bedSleep: { approach: [-1.42, 1.05], pos: [-2.72, 1.32], rootY: 0.96, heading: 0 },
  // centre floor cushion (top ~0.31) facing the viewer (+z), sink 0.15.
  // Approach from the west: the old southern approach overlapped the
  // desk chair's collider, so the character could never reach it and the
  // cushion was effectively un-sittable.
  cushion: { approach: [0.45, 1.45], pos: [1.25, 1.18], rootY: 0.16, heading: 0 },
};

// Standing patrol spots: break-time stops that are not seats. the character
// walks to one of the spot's points (small jitter, validated against
// the colliders), turns to its heading — out of the window, toward
// the desk / bookshelf / plant, across the rug — and lingers there
// talking until the next ~20s patrol pick. Points keep the body
// radius clear of every collider; the rug's literal centre holds the
// glass table, so its points ring the table on the rug itself.
type SpotKind = "window" | "rug" | "deskFront" | "shelf" | "plant";
interface SpotPoint { pos: [number, number]; heading: number }
interface SpotDef {
  points: SpotPoint[];
  jitter: [number, number];
  line: string; // spoken on arrival
}
const SPOTS: Record<SpotKind, SpotDef> = {
  // north window (z=-2.52): stand close, face the sea (-z = heading π),
  // side points angled slightly toward the middle of the view
  window: {
    points: [
      { pos: [-1.55, -1.45], heading: Math.PI - 0.25 },
      { pos: [0, -1.45], heading: Math.PI },
      { pos: [1.55, -1.45], heading: Math.PI + 0.25 },
    ],
    jitter: [0.22, 0.07],
    line: INTERACTION_LINES.spotArrival.window,
  },
  rug: {
    points: [
      { pos: [-0.1, -1.0], heading: 0 }, // north of the table, facing the room
      { pos: [-0.1, 1.35], heading: Math.PI }, // south, facing table + window
      { pos: [-1.4, 0.25], heading: Math.PI / 2 }, // west corridor, facing the table
      { pos: [1.2, -0.25], heading: -Math.PI / 2 }, // east, facing the table
    ],
    jitter: [0.14, 0.12],
    line: INTERACTION_LINES.spotArrival.rug,
  },
  // in front of the desk's west end (the chair owns the middle),
  // facing the desk/screen (+z)
  deskFront: {
    points: [{ pos: [0.65, 1.9], heading: 0 }],
    jitter: [0.12, 0.06],
    line: INTERACTION_LINES.spotArrival.deskFront,
  },
  // in front of the arch bookshelf on the south wall, facing the books
  shelf: {
    points: [{ pos: [-0.95, 2.05], heading: 0 }],
    jitter: [0.28, 0.06],
    line: INTERACTION_LINES.spotArrival.shelf,
  },
  // beside the NW plant, facing it
  plant: {
    points: [{ pos: [-2.2, -1.35], heading: Math.atan2(-0.65, -0.53) }],
    jitter: [0.08, 0.08],
    line: INTERACTION_LINES.spotArrival.plant,
  },
};
type BreakChoice =
  | "wander" | "sofa" | "cushion" | "bedSit" | "bedLie" | SpotKind;
const isSpotChoice = (c: BreakChoice): c is SpotKind => c in SPOTS;

/** What a tap landed on; seat/floor taps become walk commands. */
interface TapResult {
  kind: "character" | "lamp" | "plant" | "seat" | "floor" | "room";
  circuit?: RoomLightCircuit; // for kind "lamp": which circuit the tapped lamp switches
  seat?: SeatKind;
  point?: THREE.Vector2; // floor-plane point for kind "floor"
  object?: THREE.Mesh; // the mesh the tap actually landed on
  hitY?: number; // height of the tap hit, to tell furniture from floor
  moved?: boolean; // commandTap: the character set off (or was already there)
}
type UserGoal =
  // mark: meshes of a tapped object (table, shelf…) to glow while
  // the character walks over; absent for a plain floor tap (ground ring)
  | { kind: "floor"; point: THREE.Vector2; mark?: THREE.Mesh[] }
  | { kind: "seat"; seat: SeatKind };

function activityForHour(hour: number): Activity {
  if (hour >= 23 || hour < 6.5) return "sleep";
  if ((hour >= 9 && hour < 12) || (hour >= 13 && hour < 18)) return "work";
  return "break";
}

// ---------- ground height: floor boards + the rug's real thickness ----------
// The rug mesh is an extrusion of this exact outline: shape point
// (cos a, sin a) * r(a) scaled by (1.12, 0.86), rotated flat so shape +y
// becomes world -z, sitting at RUG_Y with depth + bevel on top. Physics
// reuses the same outline, so the soles land on the visible rug surface
// instead of sinking through it, and the contact shadow rides the same
// height. The height eases across a band at the edge (about a foot's
// width), which reads as stepping up onto the rug rather than teleporting.
const RUG = {
  cx: -0.1,
  cz: 0.3,
  baseR: 1.62,
  scaleX: 1.12,
  scaleZ: 0.86,
  y: 0.032, // mesh origin height
  depth: 0.03,
  bevel: 0.012, // bevelThickness, added above the extrusion depth
  bevelSize: 0.03, // outline expansion from the bevel
};
const RUG_TOP = RUG.y + RUG.depth + RUG.bevel; // 0.074 above the floor
const RUG_EDGE_BAND = 0.13; // half-width of the step-up transition

function rugRadiusAt(a: number): number {
  return RUG.baseR * (1 + Math.sin(a * 3 + 0.7) * 0.1 + Math.sin(a * 5 + 2.1) * 0.055);
}

/** Signed distance to the rug edge (negative inside), in room units. */
function rugEdgeDistance(x: number, z: number): number {
  // invert the mesh transform: world -> unscaled shape space
  const px = (x - RUG.cx) / RUG.scaleX;
  const py = -(z - RUG.cz) / RUG.scaleZ;
  const r = Math.hypot(px, py);
  const edge = rugRadiusAt(Math.atan2(py, px)) + RUG.bevelSize;
  // shape space is near-isotropic (scales 1.12 / 0.86), so the radial
  // difference is already a close approximation of the true distance
  return (r - edge) * 0.99;
}

/** Height of the surface the character stands on at (x, z): rug top or floor. */
function groundHeightAt(x: number, z: number): number {
  const d = rugEdgeDistance(x, z);
  if (d <= -RUG_EDGE_BAND) return RUG_TOP;
  if (d >= RUG_EDGE_BAND) return 0;
  const t = clamp((RUG_EDGE_BAND - d) / (RUG_EDGE_BAND * 2), 0, 1);
  return RUG_TOP * (t * t * (3 - 2 * t)); // smoothstep across the edge
}

const FIXED_DT = 1 / 120; // physics substep; render interpolates between states

/** The room's four light circuits, switched from the light window. */
export type RoomLightCircuit = "bed" | "sofa" | "floor" | "main";
export type RoomLights = Record<RoomLightCircuit, boolean>;

export class RoomScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private raf = 0;
  private running = false;
  private visible = true;
  private lastT = 0;
  // last size actually applied to the renderer: re-applying the
  // same size reallocates and clears the drawing buffer (a
  // whole-room flicker that reads as a page reload), so resize()
  // is a no-op unless the size or pixel ratio really changed
  private appliedW = 0;
  private appliedH = 0;
  private appliedPixelRatio = 0;
  private contextLost = false;
  private elapsed = 0;
  private frameCount = 0;
  private qualityTier = 0;
  // performance governor (perfGovernor.ts): initial classification
  // from certain signals only, then measured one-tier step-downs.
  // The plan bounds fps / pixel ratio / decor update rate so a
  // software-WebGL or low-end environment stays operable (and an
  // audit capture can finish) without lowering a normal GPU.
  private governor: FrameGovernor | null = null;
  private perfPlan: PerfPlan | null = null;
  private decorAccum = 0;
  private lastPerfNoteAt = 0;
  // lightweight tier (perfGovernor tier 4): idle rendering drops
  // to the plan's idleFps; any interaction (tap, drag, grab,
  // poke/pet/dance, lamp switch, keyboard lift) raises the cap
  // back to targetFps for a few seconds. Starts idle so a
  // software-rendered open is still-image-like from the first
  // frame instead of bursting at the active cap.
  private lastInteractionAt = 0;
  private effectiveFps = 60;
  private destroyed = false;
  // quality-tier changes are held while a window is open or a
  // light job runs (setQualityHold from App), and briefly after
  // a light switch, so the drawing buffer is never reallocated
  // mid-interaction — that flicker reads as a page reload
  private qualityHeld = false;
  private qualityHoldUntil = 0;
  private accumulator = 0;
  private reduced = false;
  private sprite: THREE.Texture;
  private pmrem: THREE.PMREMGenerator | null = null;
  private envTex: THREE.Texture | null = null;

  // lights / sky
  private hemi = new THREE.HemisphereLight(0xd6e9f6, 0xa8b4c2, 1);
  private sun = new THREE.DirectionalLight(0xfff2dc, 2);
  private fill = new THREE.DirectionalLight(0xfff3e6, 0.5);
  private lampLight = new THREE.PointLight(0xffc98f, 0, 7, 1.9);
  private bedLight = new THREE.PointLight(0xffc98f, 0, 6, 1.9);
  private floorLight = new THREE.PointLight(0xffc98f, 0, 6.5, 1.9);
  private mainLight = new THREE.PointLight(0xffd9a8, 0, 10, 1.8);
  private skyMat: THREE.ShaderMaterial;
  private seaMat: THREE.ShaderMaterial;
  private shaftMat: THREE.MeshBasicMaterial;
  private starMat: THREE.PointsMaterial;
  private cloudMat: THREE.MeshStandardMaterial;
  private lampShadeMat: THREE.MeshStandardMaterial;
  private lampGlowMat: THREE.SpriteMaterial;
  // one glow-sprite material per light circuit, so each circuit's
  // halos switch together (bed: mushroom lamp + sconce; sofa: arc
  // lamp, plus the sphere lamp's own lampGlowMat; floor: the floor
  // lamp in front of the sphere lamp; main: pendant, cloud / star /
  // moon lamps, desk lamp)
  private circuitGlowMats: Record<RoomLightCircuit, THREE.SpriteMaterial>;
  // emissive lamp-shade meshes per circuit. Registered at build
  // time because the dollhouse fade clones materials per mesh, so
  // a shared material reference would stop reaching cloned shades.
  private circuitMeshes: Record<RoomLightCircuit, THREE.Mesh[]> = {
    bed: [],
    sofa: [],
    floor: [],
    main: [],
  };
  private fogPlaneMat: THREE.MeshBasicMaterial;
  private screenMat: THREE.MeshStandardMaterial | null = null;

  // character physics body (floor plane + vertical bounce)
  private charRoot = new THREE.Group(); // position + travel heading at the feet
  private charInner = new THREE.Group(); // squash / pitch / roll
  private bodyGroup = new THREE.Group(); // holds the loaded the character model
  private charMat: THREE.MeshStandardMaterial | null = null;
  private charLight: THREE.PointLight | null = null;
  // shell fur: decimated shells around the model (see buildFurShells)
  private furMeshes: THREE.Mesh[] = [];
  private furDarkUniform = { value: 0 };
  // cheek emissive uniforms, shared into the character material's shader
  private cheekUniforms = {
    uCheekGlow: { value: 0.03 },
    uCharMin: { value: new THREE.Vector3() },
    uCharSize: { value: new THREE.Vector3(1, 1, 1) },
  };
  private charDisposed = false;
  private shadowMesh = new THREE.Mesh();
  private shadowCore = new THREE.Mesh();
  private charH = 1.16; // the character's standing height in room units
  private pos = new THREE.Vector2(-0.2, 1.45);
  private prevPos = this.pos.clone();
  private vel = new THREE.Vector2();
  // soles start on whatever surface is under the spawn point (the rug)
  private y = groundHeightAt(this.pos.x, this.pos.y);
  private prevY = this.y;
  private vy = 0;
  private grounded = true;
  private squash = 1;
  private prevSquash = 1;
  private squashVel = 0;
  private tilt = 0;
  private prevTilt = 0;
  private heading = 0;
  private prevHeading = 0;
  private headingTarget = 0;
  private path: THREE.Vector2[] = [];
  private pathGoal: THREE.Vector2 | null = null;
  private mode: "idle" | "walk" | "slide" | "grabbed" | "mount" | "seated" | "dismount" = "idle";
  // daily rhythm / seating state
  private hourFloat = 12;
  private activity: Activity = "break";
  private activityReadyAt = 1.4; // first schedule move after opening
  private breakUntil = 0;
  private breakChoice: BreakChoice = "wander";
  private prevBreakChoice: BreakChoice | null = null; // patrol never repeats the last two stops
  // work blocks get short stretch breaks so the character never sits at the
  // desk for hours: nextWorkBreakAt starts one, workBreakUntil ends it
  private nextWorkBreakAt = Infinity;
  private workBreakUntil = 0;
  // tapping the bed alternates sitting on the edge / flopping down
  private lastBedChoice: "bedSit" | "bedLie" = "bedLie";
  private seatKind: SeatKind | null = null; // seated on / mounting toward
  private poseSeatKind: SeatKind | null = null; // retained while blend decays
  private pendingSeat: SeatKind | null = null; // walking to its approach
  private pendingSpot: SpotKind | null = null; // walking to a standing spot
  private pendingSpotHeading = 0;
  private atSpot: SpotKind | null = null; // standing at a patrol spot
  private atSpotPos = new THREE.Vector2();
  private atSpotHeading = 0;
  private userGoal: UserGoal | null = null; // tap command queued behind a seat transition
  private pickMeshes: THREE.Mesh[] = []; // room meshes a tap can land on
  private marker = new THREE.Group(); // destination ring shown while walking to a floor tap
  private markerMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide,
  });
  private markerUntil = 0;
  // Object mark: when a tap lands on furniture (cushion, sofa, bed,
  // chair, table…), the object itself glows instead of a ring on the
  // ground beside it — the ring only marks plain floor taps. The
  // glow is additive shells cloned from the object's own meshes,
  // slightly inflated, living at the scene root so the dollhouse
  // fade (which rewrites furniture materials) never touches them;
  // their opacity follows the furniture's fade instead. Removed on
  // arrival (every arrival/cancel path already calls hideMarker).
  private objectMark = new THREE.Group();
  private objectMarkMat = new THREE.MeshBasicMaterial({
    color: 0xffc46b, transparent: true, opacity: 0.38,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  private objectMarkActive = false;
  private objectMarkSources: THREE.Object3D[] = [];
  // the meshes that make up each tappable seat's furniture, registered
  // while the room is built (the desk seat marks the chair, not the
  // whole desk; the bed/sofa marks exclude their side furniture)
  private seatMarkMeshes: Record<"bed" | "sofa" | "desk" | "cushion", THREE.Mesh[]> = {
    bed: [], sofa: [], desk: [], cushion: [],
  };
  // The sleep futon: folded flat at the foot of the bed while the character
  // is up, pulled up over the lower body (face left clear) while
  // sleeping straight in bed at night. Built with the bed in
  // buildRoom; poseCharacter drives its slide/flatten from the
  // bedSleep seat blend, so mounting pulls it over and getting up
  // (or being pulled out) folds it back to the foot.
  private sleepFuton = new THREE.Group();
  private seatBlend = 0;
  private prevSeatBlend = 0;
  private mountT = 0;
  private mountFromPos = new THREE.Vector2();
  private mountFromY = 0;
  private userHoldUntil = 0; // after a drag, stay put before resuming rhythm
  private ghost = false; // lifted out of furniture: skip collisions until clear
  private preGrabSeat: SeatKind | null = null;
  private pendingDance = false;
  private lastLineAt = 0; // greeting covers the first seconds
  /** Spoken line when the character settles into an activity (work/rest/sleep). */
  onActivityLine: ((line: string) => void) | null = null;
  private modeT = 0;
  private idleDur = 1.6;
  private walkPhase = 0;
  private bob = 0;
  private prevBob = 0;
  private stuckT = 0;
  private stuckCount = 0; // consecutive no-progress checks while walking
  private escaping = false; // ghosting out of a furniture pocket
  private resumeGoal: THREE.Vector2 | null = null; // goal to retry after escaping
  private stoppedSince: number | null = null; // when the character last came to rest
  private lastIdleLine = "";
  private lastProgressPos = this.pos.clone();
  private grabTarget = new THREE.Vector2();
  private grabOffset = new THREE.Vector2(); // pointer-to-body offset, so the character does not jump to the finger
  private ghostFloorY = 0; // seat height held while ghosting out of furniture
  private grabLift = 0;
  /** Screen position (percent) above the character's head, for the bubble. */
  onCharScreen: ((xPct: number, yPct: number) => void) | null = null;
  /** Called when assets/character.glb is missing or unreadable, so the
   *  page can show placement guidance instead of a silent shadow. */
  onModelMissing: (() => void) | null = null;
  private charMeshes: THREE.Object3D[] = [];
  private lampMeshes: THREE.Object3D[] = []; // sphere lamp (sofa circuit)
  private floorLampMeshes: THREE.Object3D[] = []; // floor lamp (floor circuit)
  private plantMeshes: THREE.Object3D[] = [];
  private plantGroup = new THREE.Group();
  private curtains: Array<{ pivot: THREE.Group; mesh: THREE.Mesh; base: Float32Array }> = [];
  private wallGroups: Array<{
    group: THREE.Group; nx: number; nz: number; lastOpacity?: number;
    seats?: SeatKind[]; // furniture the character may occupy: never fade it away under them
  }> = [];
  private rainGlassMat = new THREE.MeshBasicMaterial({
    map: rainGlassTexture(), transparent: true, opacity: 0, depthWrite: false,
  });
  private currentParent: THREE.Object3D | null = null;
  private dragBaseAz = 0;
  private dragBaseEl = 0;
  private clouds: THREE.Group[] = [];
  private outsideGroup = new THREE.Group();
  
  // particles
  private motes: THREE.Points;
  private motePos: Float32Array;
  private burst: THREE.Points;
  private burstPos: Float32Array;
  private burstCol: Float32Array;
  private burstVel: Float32Array;
  private burstLife: Float32Array;
  private burstMax: Float32Array;
  private burstHead = 0;
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private snow: THREE.Points;
  private snowPos: Float32Array;

  // state
  private weather: WeatherKind = null;
  private lights: RoomLights = { bed: true, sofa: true, floor: true, main: true };
  // eased 0..1 level per circuit: setLights only moves the
  // target, frame() damps the level toward it over ~300-600ms,
  // so a switch fades like a real lamp instead of flipping the
  // whole room's lighting in a single frame
  private lampLevels: Record<RoomLightCircuit, number> = {
    bed: 1,
    sofa: 1,
    floor: 1,
    main: 1,
  };
  private dark = 0;
  private thunderFlash = 0;
  private nextThunder = 0;
  private idle: IdleState = "sway";
  private action: "none" | "poke" | "pet" | "dance" = "none";
  private actionT = 0;
  private danceHopT = 0;
  private plantWiggle = 0;
  private camAz = 0;
  private camEl = 0;
  private camAzTarget = 0;
  private camElTarget = 0;
  // framing follows the room area's aspect: the camera sits far enough
  // back (and high enough) that the whole room — bed, rug, sofa, window —
  // is in view on a tall phone as well as a wide desktop
  private camRadius = 11;
  private camElBase = 0.28;
  private camTargetY = 0.95;
  private camTargetX = 0; // slight pan toward the occupied seat on narrow screens
  // keyboard lift: while the talk keyboard is open the room slides
  // up (view offset, fraction of screen height) just enough that
  // the desk legs' bottom edge — the anchor below — sits at the
  // talk bar's top edge, so the character and the lower room stay visible
  // above the keyboard without the whole room being hauled up by
  // a share of the keyboard's height. Closing eases it back.
  private liftTarget = 0;
  private liftCurrent = 0;
  private liftApplied = -1;
  // lift value at the moment the chat closed (0 = not returning):
  // the pill hides immediately, but the room eases back down at
  // the same damped pace it rose, and the desk fade / floor
  // stretch follow that return instead of popping at close
  private liftReturnFrom = 0;
  // the pill's bottom edge captured at close, so the floor
  // stretch retracts with the returning lift (see placeCamera)
  private floorReturnScreenY: number | null = null;
  // screen-Y fraction (from the top) the desk anchor should sit at
  // while the talk bar is up; null = resting framing
  private anchorScreenY: number | null = null;
  // screen-Y fraction of the talk bar's bottom edge while it is up:
  // the stretched floor's front edge is kept at this line, not past
  // it, so the floor never tongues over the accessory bar
  private floorScreenY: number | null = null;
  // desk legs (box(0.06, 0.76, 0.06, …, lx, 0.38, 3.04) for
  // lx in [0.66, 2.64]): the bottom of the near legs, the line
  // the user asked to keep just above the chat bar so the character at
  // the desk stays in view while typing. Anchoring here lifts
  // less than the old bed-front anchor, which hauled the room up
  // until the desk sat near the top of the screen over bare floor.
  private static readonly DESK_ANCHOR = new THREE.Vector3(1.65, 0, 3.04);
  private viewW = 360;
  private viewH = 450;
  private baseUpShift = 0.08; // resting downward nudge from resize()
  // floor + plinth-deck extensions stretched toward the viewer in the
  // front view (see buildRoom); length follows the camera azimuth in
  // placeCamera, and the wood texture's repeat tracks the length so
  // the grain keeps its scale instead of stretching with the mesh
  private frontStretch: Array<{
    mesh: THREE.Mesh;
    tex: THREE.CanvasTexture;
    maxLen: number;
    repeatYPerLen: number;
    zStart: number;
    y: number;
    // cached stretch length + the lift it was computed for: the
    // binary search in placeCamera only reruns when the lift has
    // moved >=0.004, so per-frame lift wobble cannot make the
    // floor edge tremble (azimuth easing still scales the cache)
    cachedLen: number;
    cachedLift: number;
  }> = [];
  private dragging = false;
  private raycaster = new THREE.Raycaster();
  private resizeObs: ResizeObserver | null = null;
  private interObs: IntersectionObserver | null = null;

  constructor(private container: HTMLElement) {
    const initStartedAt = performance.now();
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Software WebGL (headless capture, very low-end devices) cannot
    // shade this scene at full quality (~1fps, captures time out), so
    // probe first and let the performance governor classify the
    // initial tier from certain signals only (software rasteriser,
    // reported low memory / low CPU). The raw renderer string is
    // used for this test alone and never recorded or shown; only
    // the governor's fixed reason code reaches the diagnostic sink.
    // The probe context is explicitly released: browsers cap live
    // WebGL contexts, and a leaked probe per mount would eventually
    // force the real canvas's context out.
    const probeCanvas = document.createElement("canvas");
    const probe = probeCanvas.getContext("webgl2");
    const dbg = probe?.getExtension("WEBGL_debug_renderer_info");
    const rendererName = probe && dbg ? String(probe.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
    const softwareGL = /swiftshader|llvmpipe|software/i.test(rendererName);
    probe?.getExtension("WEBGL_lose_context")?.loseContext();
    const nav = navigator as Navigator & { deviceMemory?: number };
    const plan = classifyInitialQuality({
      softwareGL,
      deviceMemoryGb:
        typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
      hardwareConcurrency:
        typeof navigator.hardwareConcurrency === "number"
          ? navigator.hardwareConcurrency
          : null,
    });
    this.perfPlan = plan;
    this.qualityTier = plan.tier;
    this.governor = new FrameGovernor(plan.tier);
    diagNoteQuality(this.qualityTier);
    this.renderer = new THREE.WebGLRenderer({ antialias: plan.antialias, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, plan.pixelRatioCap),
    );
    this.renderer.shadowMap.enabled = plan.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.03;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // the canvas is the only background (every page layer behind it
    // is transparent), so its clear colour is the sky colour at the
    // top of the room, kept in step with the clock in applyTime
    this.renderer.setClearColor(topSkyColorAt(new Date()), 1);
    this.renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    container.appendChild(this.renderer.domElement);
    // A lost WebGL context (GPU reset / memory pressure) must not
    // take the page with it: preventDefault opts into restoration,
    // the loop pauses while lost, and on restore the size is
    // re-applied and rendering resumes in place — no reload, so
    // conversation state and any playing voice survive.
    this.renderer.domElement.addEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    this.renderer.domElement.addEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );

    // Soft studio reflections so glass/metal/wood read as real
    // materials. Skipped at tier >= 2: PMREM generation is a burst
    // of render-target work during init, and on software/low-end
    // rendering startup and operability outrank the reflection
    // (glass/metal simply get no env map there).
    if (plan.tier < 2) {
      this.pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new RoomEnvironment();
      this.envTex = this.pmrem.fromScene(envScene, 0.04).texture;
      envScene.dispose();
    }
    // Not scene.environment: that makes every standard material sample
    // the PMREM cubemap per fragment. Only glass/metal get the env map.
    this.scene.environmentIntensity = 0.24;

    this.camera = new THREE.PerspectiveCamera(54, 0.8, 0.1, 80);
    // fog sits beyond the pulled-back camera so the far wall stays clear
    this.scene.fog = new THREE.Fog(0x9dbbd6, 15, 36);
    this.sprite = softSprite();

    // sky backdrop: gradient + a soft sun/moon glow that tracks the clock
    this.skyMat = new THREE.ShaderMaterial({
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color(0x84b8e0) },
        bottom: { value: new THREE.Color(0xe6f1f8) },
        glowColor: { value: new THREE.Color(0xfff0d8) },
        glowPos: { value: new THREE.Vector2(0.5, 0.62) },
        glowI: { value: 0.5 },
      },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: [
        "uniform vec3 top; uniform vec3 bottom; uniform vec3 glowColor;",
        "uniform vec2 glowPos; uniform float glowI; varying vec2 vUv;",
        "void main(){",
        "  float t = smoothstep(0.05, 0.85, vUv.y);",
        "  vec3 col = mix(bottom, top, t);",
        "  float d = distance(vUv * vec2(1.9, 1.0), glowPos * vec2(1.9, 1.0));",
        "  col += glowColor * glowI * (exp(-d * 5.5) * 0.4 + smoothstep(0.055, 0.04, d) * 0.45);",
        "  gl_FragColor = vec4(col, 1.0);",
        "}",
      ].join("\n"),
    });
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(38, 18), this.skyMat);
    sky.position.set(0, 5, -12.5);
    this.outsideGroup.add(sky);
    this.scene.add(this.outsideGroup);

    // sea: animated gradient with a glitter path under the sun/moon
    this.seaMat = new THREE.ShaderMaterial({
      fog: false,
      uniforms: {
        deep: { value: new THREE.Color(0x7cadd0) },
        hi: { value: new THREE.Color(0xffffff) },
        time: { value: 0 },
        glitterX: { value: 0.5 },
        glitterI: { value: 0.7 },
      },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: [
        "uniform vec3 deep; uniform vec3 hi; uniform float time;",
        "uniform float glitterX; uniform float glitterI; varying vec2 vUv;",
        "float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }",
        "void main(){",
        "  vec3 col = mix(deep * 0.82, deep * 1.12, vUv.y);",
        "  float wave = sin(vUv.x * 220.0 + sin(vUv.y * 90.0 - time * 0.7) * 2.0 + time * 0.9);",
        "  col += hi * 0.05 * smoothstep(0.75, 1.0, wave);",
        "  vec2 cell = vec2(floor(vUv.x * 260.0), floor(vUv.y * 120.0 + time * 1.6));",
        "  float spark = step(0.984, hash(cell)) * glitterI;",
        "  float path = exp(-abs(vUv.x - glitterX) * 7.0);",
        "  col += hi * spark * (0.25 + path * 1.1);",
        "  col = mix(col, hi, smoothstep(0.965, 1.0, vUv.y) * 0.35);",
        "  gl_FragColor = vec4(col, 1.0);",
        "}",
      ].join("\n"),
    });
    this.shaftMat = new THREE.MeshBasicMaterial({
      color: 0xfff3d8, transparent: true, opacity: 0.14, alphaMap: shaftTexture(),
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    this.starMat = new THREE.PointsMaterial({
      color: 0xfffbe8, size: 0.06, map: this.sprite, transparent: true, opacity: 0,
      depthWrite: false, fog: false,
    });
    this.cloudMat = mat(0xffffff, 1, { transparent: true, opacity: 0.34, depthWrite: false });
    this.lampShadeMat = mat(0xfff3dc, 0.8, { emissive: 0xffc98a, emissiveIntensity: 0.5 });
    this.lampGlowMat = new THREE.SpriteMaterial({
      map: this.sprite, color: 0xffd9a0, transparent: true, opacity: 0.4,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.circuitGlowMats = {
      bed: this.lampGlowMat.clone(),
      sofa: this.lampGlowMat.clone(),
      floor: this.lampGlowMat.clone(),
      main: this.lampGlowMat.clone(),
    };
    this.fogPlaneMat = new THREE.MeshBasicMaterial({
      color: 0xeef4f8, transparent: true, opacity: 0, depthWrite: false, fog: false,
      alphaMap: shaftTexture(),
    });

    this.buildOutside();
    this.buildRoom();
    this.buildCharacter();
    this.buildMarker();

    // lights: window key light, soft fill, hemisphere ambience, warm lamps
    this.scene.add(this.hemi);
    this.sun.castShadow = plan.shadows;
    const shadowSize = plan.tier >= 2 ? 512 : 1024;
    this.sun.shadow.mapSize.set(shadowSize, shadowSize);
    this.sun.shadow.camera.left = -6;
    this.sun.shadow.camera.right = 6;
    this.sun.shadow.camera.top = 6.5;
    this.sun.shadow.camera.bottom = -3.5;
    this.sun.shadow.camera.near = 0.5;
    this.sun.shadow.camera.far = 26;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.radius = 5;
    this.scene.add(this.sun);
    this.sun.target.position.set(0.3, 0.5, 1.4);
    this.scene.add(this.sun.target);
    this.fill.position.set(4, 5.5, 8);
    this.scene.add(this.fill);
    this.lampLight.position.set(2.38, 1.05, -1.95);
    this.scene.add(this.lampLight);
    this.bedLight.position.set(-2.95, 0.85, -1.18);
    this.scene.add(this.bedLight);
    this.floorLight.position.set(2.2, 1.45, -1.4);
    this.scene.add(this.floorLight);
    this.mainLight.position.set(1.2, 2.9, 0.8);
    this.scene.add(this.mainLight);

    // ---- particles ----
    const moteCount = 130;
    this.motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      this.motePos[i * 3] = rand(-3, 3);
      this.motePos[i * 3 + 1] = rand(0.2, 3.4);
      this.motePos[i * 3 + 2] = rand(-2.1, 2.3);
    }
    this.motes = this.makePoints(this.motePos, 0xeaf6ff, 0.052, 0.58);
    this.scene.add(this.motes);

    const burstCount = 280;
    this.burstPos = new Float32Array(burstCount * 3);
    this.burstCol = new Float32Array(burstCount * 3);
    this.burstVel = new Float32Array(burstCount * 3);
    this.burstLife = new Float32Array(burstCount).fill(1e9);
    this.burstMax = new Float32Array(burstCount).fill(1);
    for (let i = 0; i < burstCount; i++) this.burstPos[i * 3 + 1] = -50;
    const burstGeo = new THREE.BufferGeometry();
    burstGeo.setAttribute("position", new THREE.BufferAttribute(this.burstPos, 3));
    burstGeo.setAttribute("color", new THREE.BufferAttribute(this.burstCol, 3));
    this.burst = new THREE.Points(
      burstGeo,
      new THREE.PointsMaterial({
        size: 0.08, map: this.sprite, vertexColors: true, transparent: true,
        opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending,
      }),
    );
    this.burst.frustumCulled = false;
    // lightweight tier freezes decor, burst included: hide the
    // points instead of leaving a static spray after a poke
    this.burst.visible = plan.decorAnimation;
    this.scene.add(this.burst);

    const rainCount = 170;
    this.rainPos = new Float32Array(rainCount * 6);
    for (let i = 0; i < rainCount; i++) {
      const x = rand(-2.8, 2.4), y = rand(0, 4.4), z = rand(-4.6, -2.7);
      this.rainPos.set([x, y, z, x - 0.035, y - 0.24, z], i * 6);
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute("position", new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(
      rainGeo,
      new THREE.LineBasicMaterial({ color: 0xcfe4f8, transparent: true, opacity: 0.55 }),
    );
    this.rain.visible = false;
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);

    const snowCount = 190;
    this.snowPos = new Float32Array(snowCount * 3);
    for (let i = 0; i < snowCount; i++) {
      this.snowPos.set([rand(-3, 2.6), rand(0, 4.6), rand(-4.8, -2.6)], i * 3);
    }
    this.snow = this.makePoints(this.snowPos, 0xffffff, 0.065, 0.95);
    this.snow.visible = false;
    this.scene.add(this.snow);

    this.resize();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.interObs = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? true;
      this.syncRunning();
    });
    this.interObs.observe(container);
    document.addEventListener("visibilitychange", this.onVis);
    this.applyTime(new Date());
    this.placeInitialActivity();
    this.renderOnce();
    // governor record for the measurement window: fixed reason
    // code, initial tier, target fps, and how long init took, so
    // the next audit timeout can be split into init cost vs
    // sustained frame cost instead of guessed at
    diagNotePerfInit({
      reason: plan.reason,
      initialTier: plan.tier,
      targetFps: plan.targetFps,
      initMs: performance.now() - initStartedAt,
    });
  }

  /**
   * Open already living the current hour: asleep in bed at night, at
   * the PC chair in work blocks, resting on the sofa on breaks. The
   * rhythm then moves the character as the clock crosses each boundary.
   */
  private placeInitialActivity() {
    this.activity = activityForHour(this.hourFloat);
    const kind: SeatKind =
      this.activity === "sleep" ? "bedSleep"
      : this.activity === "work" ? "desk"
      : "sofa";
    if (this.activity === "break") {
      this.breakChoice = "sofa";
      this.breakUntil = rand(16, 20); // ~20s patrol: soon up and moving again
    }
    if (this.activity === "work") {
      this.nextWorkBreakAt = rand(18, 22); // ~20s at the desk, then a stretch
    }
    const seat = SEATS[kind];
    this.mode = "seated";
    this.seatKind = kind;
    this.poseSeatKind = kind;
    this.seatBlend = 1;
    this.prevSeatBlend = 1;
    this.pos.set(seat.pos[0], seat.pos[1]);
    this.prevPos.copy(this.pos);
    this.y = seat.rootY;
    this.prevY = seat.rootY;
    this.heading = seat.heading;
    this.prevHeading = seat.heading;
    this.headingTarget = seat.heading;
    this.activityReadyAt = 0;
    // first frame already framed on the seat (phone crops the edges)
    const narrow = clamp((1.05 - this.camera.aspect) / 0.6, 0, 1);
    this.camTargetX =
      (kind === "bedSleep" ? -1.6
      : kind === "sofa" ? 1.6
      : 0.8) * narrow;
  }

  private onVis = () => this.syncRunning();

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    diagNoteContextLost();
    this.stop();
  };

  private onContextRestored = () => {
    if (this.destroyed) return;
    this.contextLost = false;
    diagNoteContextRestored();
    // force the renderer size to be re-applied on the new context
    this.appliedW = 0;
    this.appliedH = 0;
    this.resize();
    this.syncRunning();
  };

  private makePoints(pos: Float32Array, color: number, size: number, opacity: number) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        color, size, map: this.sprite, transparent: true, opacity, depthWrite: false,
      }),
    );
    pts.frustumCulled = false;
    return pts;
  }

  // ---------- outside: sea, headlands, stars, clouds, fog sheet ----------
  private buildOutside() {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(34, 10), this.seaMat);
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(0, 0.92, -7.2);
    this.outsideGroup.add(sea);

    const hillMat = mat(0x2c4d70, 1, { flatShading: true });
    const hillMat2 = mat(0x3a5f86, 1, { flatShading: true });
    for (const [x, z, s, m] of [[-6.2, -9.4, 3.1, hillMat], [5.4, -10, 3.8, hillMat2], [-2.5, -10.6, 2.2, hillMat2]] as const) {
      const hill = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), m);
      hill.scale.set(s, s * 0.17, s * 0.48);
      hill.position.set(x, 0.72, z);
      this.outsideGroup.add(hill);
    }

    const starCount = 260;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      starPos.set([rand(-9, 9), rand(2.4, 8), -11.8], i * 3);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(starGeo, this.starMat);
    stars.frustumCulled = false;
    this.outsideGroup.add(stars);

    for (let i = 0; i < 6; i++) {
      const cloud = new THREE.Group();
      const puffs = 4 + Math.floor(Math.random() * 3);
      for (let j = 0; j < puffs; j++) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(rand(0.4, 0.8), 20, 14), this.cloudMat);
        puff.scale.y = 0.38;
        puff.position.set(j * rand(0.45, 0.65) - puffs * 0.27, rand(-0.07, 0.12), rand(-0.12, 0.12));
        cloud.add(puff);
      }
      cloud.position.set(rand(-7, 6), rand(4.1, 5.6), rand(-9.4, -7.8));
      this.clouds.push(cloud);
      this.outsideGroup.add(cloud);
    }

    const fogSheet = new THREE.Mesh(new THREE.PlaneGeometry(16, 5.5), this.fogPlaneMat);
    fogSheet.position.set(0, 2.2, -4.9);
    this.outsideGroup.add(fogSheet);
  }

  // ---------- room & furniture ----------
  private box(
    w: number, h: number, d: number,
    material: THREE.Material,
    x: number, y: number, z: number,
    opts: { radius?: number; cast?: boolean; receive?: boolean; ry?: number; rx?: number; rz?: number; parent?: THREE.Object3D } = {},
  ) {
    const geo = opts.radius
      ? new RoundedBoxGeometry(w, h, d, 4, Math.min(opts.radius, Math.min(w, h, d) / 2 - 0.001))
      : new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    if (opts.ry) mesh.rotation.y = opts.ry;
    if (opts.rx) mesh.rotation.x = opts.rx;
    if (opts.rz) mesh.rotation.z = opts.rz;
    mesh.castShadow = opts.cast ?? false;
    mesh.receiveShadow = opts.receive ?? true;
    (opts.parent ?? this.currentParent ?? this.scene).add(mesh);
    return mesh;
  }

  /** Soft ambient-occlusion disc that grounds a piece of furniture. */
  private contactShadow(x: number, z: number, sx: number, sz: number, opacity = 0.22) {
    const m = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 30),
      new THREE.MeshBasicMaterial({
        map: this.sprite, color: 0x24384c, transparent: true, opacity, depthWrite: false,
      }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.012, z);
    m.scale.set(sx * 2, sz * 2, 1);
    m.renderOrder = 1;
    (this.currentParent ?? this.scene).add(m);
    return m;
  }

  private buildRoom() {
    // Layout is fixed by the design sheet p.11: north = window/sea,
    // west = bed, east = curved sofa, south = desk + deep-blue wall,
    // centre = organic rug + glass table with a walking loop around it.
    // Palette p.12: deep blue #16324F, blue #7FB3D5, pale #CFE3EF,
    // white #F4F7F8, warm #F2D8AE (warm only as lamp glow points).
    const wallTex = wallTexture();
    const paleWall = () => mat(0xf3f7fa, 0.96, { map: wallTex, bumpMap: wallTex, bumpScale: 0.012 });
    const deepWall = () => mat(0x1d3d5c, 0.96, { map: wallTex, bumpMap: wallTex, bumpScale: 0.012 });
    const trimMat = mat(0xf4f7f8, 0.7);
    const woodTex = woodTexture();
    const floorMat = mat(0xf8f5ef, 0.58, { map: woodTex, bumpMap: woodTex, bumpScale: 0.015, envMapIntensity: 0.5 });
    const paleWood = mat(0xe3e8ec, 0.62, { map: woodTex, envMapIntensity: 0.4 });
    const sofaTex = fabricTexture("#f8f4ed", "rgba(205,198,188,0.8)", 51);
    const sofaMat = mat(0xffffff, 0.98, { map: sofaTex, bumpMap: sofaTex, bumpScale: 0.025 });
    const sofaPaleTex = fabricTexture("#eef3f6", "rgba(180,198,212,0.8)", 52);
    const sofaPaleMat = mat(0xf8fbfc, 0.98, { map: sofaPaleTex, bumpMap: sofaPaleTex, bumpScale: 0.025 });
    const linenTex = fabricTexture("#f2f6f9", "rgba(185,205,220,0.8)", 61);
    const linenMat = mat(0xffffff, 0.97, { map: linenTex, bumpMap: linenTex, bumpScale: 0.025 });
    const paleBlueMat = mat(0xcfe3ef, 0.98, { map: linenTex, bumpMap: linenTex, bumpScale: 0.025 });
    const blueMat = mat(0x7fb3d5, 0.98, { map: linenTex, bumpMap: linenTex, bumpScale: 0.025 });
    const deepBlueMat = mat(0x24507e, 0.98, { map: linenTex, bumpMap: linenTex, bumpScale: 0.025 });
    const blanketTex = blanketTexture();
    const blanketMat = mat(0x2c5a8c, 0.98, { map: blanketTex, bumpMap: blanketTex, bumpScale: 0.025 });
    const metalMat = mat(0xc3cfd9, 0.32, { metalness: 0.85, envMapIntensity: 1.1, envMap: this.envTex ?? undefined });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xd8eefc, transparent: true, opacity: 0.34, roughness: 0.08,
      metalness: 0, envMapIntensity: 1.5, envMap: this.envTex ?? undefined, depthWrite: false,
    });
    const warmGlowMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d8, emissive: 0xffc98a, emissiveIntensity: 1.15, roughness: 0.7,
    });

    const north = new THREE.Group();
    const south = new THREE.Group();
    const west = new THREE.Group();
    const east = new THREE.Group();
    const ceiling = new THREE.Group();
    this.wallGroups = [
      { group: north, nx: 0, nz: -1 },
      { group: south, nx: 0, nz: 1 },
      { group: west, nx: -1, nz: 0 },
      { group: east, nx: 1, nz: 0 },
    ];
    this.scene.add(north, south, west, east, ceiling);
    // Furniture zones fade with their wall when the camera orbits to that
    // side (dollhouse cutaway), so the desk never blocks the first view
    // and the sofa/bed never block theirs.
    const bedGroup = new THREE.Group();
    const sofaGroup = new THREE.Group();
    const deskGroup = new THREE.Group();
    // The arch bookshelf and the door get their own south-facing fade
    // groups with no seat exemption: from the front view they must
    // never show (the bookshelf's dark back panel reads as a door
    // blocking the room, and it used to stay solid whenever the character was
    // working at the desk because it shared the desk's seat group).
    // From the side or behind they appear as usual.
    const shelfGroup = new THREE.Group();
    const doorGroup = new THREE.Group();
    this.scene.add(bedGroup, sofaGroup, deskGroup, shelfGroup, doorGroup);
    // tapping a piece of furniture sends the character to sit/lie on it
    bedGroup.userData.tapSeat = "bed";
    sofaGroup.userData.tapSeat = "sofa";
    deskGroup.userData.tapSeat = "desk";
    this.wallGroups.push(
      { group: bedGroup, nx: -1, nz: 0, seats: ["bedSit", "bedLie", "bedSleep"] },
      { group: sofaGroup, nx: 1, nz: 0, seats: ["sofa"] },
      { group: deskGroup, nx: 0, nz: 1, seats: ["desk"] },
      { group: shelfGroup, nx: 0, nz: 1 },
      { group: doorGroup, nx: 0, nz: 1 },
    );

    // floor + skirting, on a shallow dollhouse plinth: with the camera
    // pulled back the plinth reads as the room's base, keeping the
    // foreground filled with pale deck below the floor edge. The deck
    // reaches further toward the front camera so the foot of the room
    // area (behind the talk input) stays deck, not background, now that
    // the framing sits higher to fill the top edge.
    const plinthMat = mat(0xd9e6f0, 0.72, { map: woodTex, envMapIntensity: 0.35 });
    // floor surfaces keep the ground-ring marker; only objects glow
    this.box(9.3, 0.24, 8.9, plinthMat, 0, -0.14, 0.95, { radius: 0.1 })
      .userData.floorSurface = true;
    this.box(7.3, 0.18, 6.1, floorMat, 0, -0.09, 0.35, { radius: 0.04 })
      .userData.floorSurface = true;
    // Front-view floor stretch: the room area now runs behind the
    // host's bottom navigation bar to the screen's bottom edge, so in
    // the front view the floor (and the plinth deck under it) stretch
    // toward the viewer and the room continues naturally to the
    // bottom edge instead of ending at the floor's front edge with
    // background below. The extensions are anchored at the existing
    // front edges, sit a hair below the original top faces so the
    // overlap never z-fights, and share the floor's width and plank
    // repeat across x so the plank seams line up. Their length
    // follows the camera azimuth in placeCamera: full from the front,
    // retracted to nothing from the side or behind, where a long
    // floor tongue would look wrong. Taps on the stretched floor are
    // ordinary floor taps (walk targets clamp to the room bounds).
    const stretch = (
      w: number, h: number, y: number, zStart: number,
      baseMat: THREE.MeshStandardMaterial, maxLen: number, depthForRepeat: number,
    ) => {
      const tex = woodTex.clone();
      tex.needsUpdate = true;
      tex.repeat.set(2.2, 0);
      const m = baseMat.clone();
      m.map = tex;
      m.bumpMap = tex;
      const geo = new THREE.BoxGeometry(w, h, 1);
      geo.translate(0, 0, 0.5); // origin at the back edge, scale.z = length
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(0, y, zStart);
      mesh.receiveShadow = true;
      mesh.userData.floorSurface = true;
      this.scene.add(mesh);
      this.frontStretch.push({ mesh, tex, maxLen, repeatYPerLen: 1.8 / depthForRepeat, zStart, y, cachedLen: maxLen, cachedLift: -1 });
    };
    // floor: front edge z=3.4, stretched to z≈7.9; grain scale from
    // the floor's own 6.1 depth
    stretch(7.3, 0.18, -0.092, 3.32, floorMat, 4.6, 6.1);
    // plinth deck: front edge z=5.4, stretched to z≈8.3 under the
    // floor extension; grain scale from the plinth's 8.9 depth
    stretch(9.3, 0.24, -0.142, 5.32, plinthMat, 3.0, 8.9);
    this.box(7.3, 0.13, 0.05, trimMat, 0, 0.065, -2.42, { parent: north });
    this.box(7.3, 0.13, 0.05, trimMat, 0, 0.065, 3.12, { parent: south });
    this.box(0.05, 0.13, 6.1, trimMat, -3.52, 0.065, 0.35, { parent: west });
    this.box(0.05, 0.13, 6.1, trimMat, 3.52, 0.065, 0.35, { parent: east });

    // ---- north wall: tall near-full-width window (x -2.3..2.3);
    // the walls, window and ceiling run well past the top of the
    // frame at every aspect, so sky/window fill the top edge and
    // no wall/ceiling line crosses the upper background (at the
    // old 7.1 height that line sat ~12% down the phone screen,
    // with a flat sky band above it) ----
    const wz = -2.52, wt = 0.18;
    const wallH = 10.6, wallCY = wallH / 2;
    this.box(1.0, wallH, wt, paleWall(), -3.15, wallCY, wz, { parent: north });
    this.box(1.0, wallH, wt, paleWall(), 3.15, wallCY, wz, { parent: north });
    this.box(5.3, 0.45, wt, paleWall(), 0, 0.225, wz, { parent: north });
    this.box(5.3, 0.12, wt, paleWall(), 0, wallH - 0.06, wz, { parent: north });
    // window frame, slim mullions, sill, glass
    this.box(5.42, 0.09, 0.26, trimMat, 0, wallH - 0.08, wz, { cast: true, parent: north });
    this.box(5.55, 0.08, 0.42, trimMat, 0, 0.43, wz + 0.06, { cast: true, parent: north });
    this.box(0.09, 10.12, 0.26, trimMat, -2.67, 5.47, wz, { cast: true, parent: north });
    this.box(0.09, 10.12, 0.26, trimMat, 2.67, 5.47, wz, { cast: true, parent: north });
    this.box(0.055, 10.05, 0.1, trimMat, 0, 5.47, wz, { parent: north });
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(5.3, 10.05),
      new THREE.MeshStandardMaterial({
        color: 0xcfeaff, transparent: true, opacity: 0.13, roughness: 0.06,
        metalness: 0, envMapIntensity: 1.4, depthWrite: false,
      }),
    );
    glass.position.set(0, 5.47, wz - 0.03);
    glass.renderOrder = 3;
    north.add(glass);
    // rain streaks on the glass (visible only in rain)
    const rainGlass = new THREE.Mesh(new THREE.PlaneGeometry(5.3, 10.05), this.rainGlassMat);
    rainGlass.position.set(0, 5.47, wz + 0.02);
    rainGlass.renderOrder = 4;
    north.add(rainGlass);

    // sheer curtains + heavier blue drapes at both sides
    const curtainTex = fabricTexture("#ffffff", "rgba(190,210,228,0.7)", 71);
    for (const side of [-1, 1] as const) {
      const geo = new THREE.PlaneGeometry(1.05, 10.1, 12, 18);
      const base = new Float32Array((geo.attributes.position as THREE.BufferAttribute).array);
      const curtain = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({
          color: 0xf2f8ff, map: curtainTex, transparent: true, opacity: 0.55,
          roughness: 1, side: THREE.DoubleSide, depthWrite: false,
        }),
      );
      curtain.renderOrder = 4;
      const pivot = new THREE.Group();
      curtain.position.y = -5.05;
      pivot.add(curtain);
      pivot.position.set(side * 2.36, 10.58, wz + 0.32);
      this.curtains.push({ pivot, mesh: curtain, base });
      north.add(pivot);
      // blue drape, gathered: three soft vertical lobes
      for (let i = 0; i < 3; i++) {
        const lobe = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 9.7, 6, 14), mat(0x9fc6e2, 0.98, { map: linenTex }));
        lobe.scale.set(1.45, 1, 0.5);
        lobe.position.set(side * (2.86 + i * 0.13), 5.45, wz + 0.3 + (i % 2) * 0.06);
        lobe.castShadow = true;
        north.add(lobe);
      }
    }

    // ---- south wall: deep blue, door, posters, shelves ----
    this.box(7.3, wallH, wt, deepWall(), 0, wallCY, 3.22, { parent: south });
    // door (west end of the south wall) — in doorGroup so the front
    // view never shows it, whatever the character is doing
    this.box(0.92, 2.25, 0.07, mat(0xdce9f2, 0.8, { map: linenTex }), -2.75, 1.13, 3.11, { radius: 0.03, parent: doorGroup });
    this.box(0.72, 1.9, 0.03, mat(0xc9dcee, 0.85), -2.75, 1.12, 3.07, { radius: 0.02, parent: doorGroup });
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), metalMat);
    knob.position.set(-2.42, 1.05, 3.04);
    doorGroup.add(knob);
    // posters: sea/moon prints
    for (const [px, py, pw, ph] of [[-1.15, 2.75, 0.78, 1.05], [-0.15, 2.95, 0.62, 0.82], [2.55, 2.8, 0.7, 0.92]] as const) {
      this.box(pw + 0.06, ph + 0.06, 0.04, trimMat, px, py, 3.12, { radius: 0.015, parent: south });
      const art = new THREE.Mesh(
        new THREE.PlaneGeometry(pw, ph),
        new THREE.MeshStandardMaterial({ map: screenTexture(), roughness: 0.85 }),
      );
      art.rotation.y = Math.PI;
      art.position.set(px, py, 3.09);
      south.add(art);
    }
    // wall shelves with books + a cloud lamp
    const bookColors = [0x7fb3d5, 0xcfe3ef, 0xf4f7f8, 0x24507e, 0xd9c9e8, 0xf2d8ae];
    for (const [sx, sy] of [[-1.0, 1.95], [2.5, 2.0]] as const) {
      this.box(1.5, 0.055, 0.3, trimMat, sx, sy, 2.98, { radius: 0.02, cast: true, parent: south });
      bookColors.forEach((c, i) => {
        this.box(0.075, 0.3 + (i % 3) * 0.04, 0.2, mat(c, 0.85),
          sx - 0.55 + i * 0.095, sy + 0.18 + (i % 3) * 0.02, 2.98, { radius: 0.01, cast: true, parent: south });
      });
    }
    const cloudLamp = new THREE.Group();
    for (const [cx, cy, cr] of [[0, 0, 0.15], [-0.14, -0.03, 0.11], [0.15, -0.03, 0.12], [0.02, 0.09, 0.11]] as const) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(cr, 20, 14), warmGlowMat);
      puff.scale.y = 0.78;
      puff.position.set(cx, cy, 0);
      cloudLamp.add(puff);
      this.circuitMeshes.main.push(puff);
    }
    cloudLamp.position.set(2.95, 2.18, 2.98);
    south.add(cloudLamp);
    const cloudGlow = new THREE.Sprite(this.circuitGlowMats.main);
    cloudGlow.scale.set(1.1, 1.1, 1);
    cloudGlow.position.copy(cloudLamp.position);
    cloudGlow.renderOrder = 6;
    south.add(cloudGlow);
    // hanging star lamp near the desk
    const starLamp = new THREE.Mesh(
      new THREE.ExtrudeGeometry(starShape(0.17, 0.075), { depth: 0.07, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 }),
      warmGlowMat,
    );
    this.circuitMeshes.main.push(starLamp);
    starLamp.position.set(0.55, 2.55, 2.95);
    starLamp.rotation.y = Math.PI;
    south.add(starLamp);
    const starGlow = new THREE.Sprite(this.circuitGlowMats.main);
    starGlow.scale.set(1.25, 1.25, 1);
    starGlow.position.set(0.55, 2.55, 2.9);
    starGlow.renderOrder = 6;
    south.add(starGlow);

    // ---- west wall: pale, round mirror, warm sconce ----
    this.box(wt, wallH, 6.1, paleWall(), -3.62, wallCY, 0.35, { parent: west });
    const mirrorRing = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.045, 12, 44), metalMat);
    mirrorRing.rotation.y = Math.PI / 2;
    mirrorRing.position.set(-3.5, 2.45, 0.1);
    west.add(mirrorRing);
    const mirror = new THREE.Mesh(
      new THREE.CircleGeometry(0.52, 44),
      new THREE.MeshStandardMaterial({ color: 0xbfe0f4, roughness: 0.05, metalness: 0.1, envMapIntensity: 1.8 }),
    );
    mirror.rotation.y = Math.PI / 2;
    mirror.position.set(-3.51, 2.45, 0.1);
    west.add(mirror);
    const sconce = new THREE.Mesh(new THREE.SphereGeometry(0.095, 18, 14), warmGlowMat);
    this.circuitMeshes.bed.push(sconce);
    sconce.position.set(-3.44, 2.5, -1.35);
    west.add(sconce);
    const sconceGlow = new THREE.Sprite(this.circuitGlowMats.bed);
    sconceGlow.scale.set(1.2, 1.2, 1);
    sconceGlow.position.copy(sconce.position);
    sconceGlow.renderOrder = 6;
    west.add(sconceGlow);
    // wavy wall ornament (Y2K chrome squiggle)
    const squigglePts: THREE.Vector3[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      squigglePts.push(new THREE.Vector3(-3.48, 1.75 + t * 0.85, -1.95 + Math.sin(t * Math.PI * 3.2) * 0.09));
    }
    const squiggle = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(squigglePts), 48, 0.022, 8),
      mat(0xd8e6f2, 0.18, { metalness: 0.9, envMapIntensity: 1.4 }),
    );
    west.add(squiggle);

    // ---- east wall: pale, TV with blue reflection, moon/star shelf ----
    this.box(wt, wallH, 6.1, paleWall(), 3.62, wallCY, 0.35, { parent: east });
    this.box(0.06, 1.05, 1.7, mat(0x2c4258, 0.4, { metalness: 0.4 }), 3.5, 2.25, -1.55, { radius: 0.02, cast: true, parent: east });
    const tvScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(1.58, 0.94),
      new THREE.MeshStandardMaterial({ map: screenTexture(), emissive: 0x9fc8e8, emissiveMap: screenTexture(), emissiveIntensity: 0.5, roughness: 0.25 }),
    );
    tvScreen.rotation.y = -Math.PI / 2;
    tvScreen.position.set(3.46, 2.25, -1.55);
    east.add(tvScreen);
    this.box(0.34, 0.055, 1.5, trimMat, 3.38, 1.5, 0.55, { radius: 0.02, cast: true, parent: east });
    const moonLamp = new THREE.Mesh(
      new THREE.ExtrudeGeometry(moonShape(0.17), { depth: 0.06, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2 }),
      warmGlowMat,
    );
    this.circuitMeshes.main.push(moonLamp);
    moonLamp.rotation.y = -Math.PI / 2;
    moonLamp.position.set(3.4, 1.78, 0.95);
    east.add(moonLamp);
    const moonGlow = new THREE.Sprite(this.circuitGlowMats.main);
    moonGlow.scale.set(1.1, 1.1, 1);
    moonGlow.position.set(3.32, 1.78, 0.95);
    moonGlow.renderOrder = 6;
    east.add(moonGlow);
    const shelfStar = new THREE.Mesh(
      new THREE.ExtrudeGeometry(starShape(0.11, 0.05), { depth: 0.05, bevelEnabled: true, bevelSize: 0.014, bevelThickness: 0.014, bevelSegments: 2 }),
      warmGlowMat,
    );
    this.circuitMeshes.main.push(shelfStar);
    shelfStar.rotation.y = -Math.PI / 2;
    shelfStar.position.set(3.4, 1.68, 0.25);
    east.add(shelfStar);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 14), glassMat);
    orb.position.set(3.38, 1.63, 0.6);
    east.add(orb);

    // ---- ceiling ring + bubble pendant ----
    // Each ceiling strip fades with its own wall (dollhouse cutaway):
    // from the front, the south strip used to fill the top of the
    // frame — up to the top edge of the room area — with a flat slab,
    // so the room looked like plain background there. Fading it lets
    // the window, sky and side walls show right to the top edge.
    const ceilMat = mat(0xeaf2f8, 0.95, { map: wallTex });
    const ceilNorth = new THREE.Group();
    const ceilSouth = new THREE.Group();
    const ceilWest = new THREE.Group();
    const ceilEast = new THREE.Group();
    this.scene.add(ceilNorth, ceilSouth, ceilWest, ceilEast);
    this.wallGroups.push(
      { group: ceilNorth, nx: 0, nz: -1 },
      { group: ceilSouth, nx: 0, nz: 1 },
      { group: ceilWest, nx: -1, nz: 0 },
      { group: ceilEast, nx: 1, nz: 0 },
    );
    this.box(7.3, 0.14, 0.85, ceilMat, 0, wallH + 0.06, -2.25, { parent: ceilNorth });
    this.box(7.3, 0.14, 0.85, ceilMat, 0, wallH + 0.06, 2.95, { parent: ceilSouth });
    this.box(0.85, 0.14, 4.4, ceilMat, -3.25, wallH + 0.06, 0.35, { parent: ceilWest });
    this.box(0.85, 0.14, 4.4, ceilMat, 3.25, wallH + 0.06, 0.35, { parent: ceilEast });
    // bubble pendant cluster (east of centre, clear of the walking loop)
    const pendant = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 5.65, 8), metalMat);
    stem.position.y = 2.82;
    pendant.add(stem);
    for (const [bx, by, bz, br] of [[0, 0, 0, 0.3], [-0.3, 0.22, 0.08, 0.21], [0.28, 0.3, -0.06, 0.18], [0.05, -0.3, 0.12, 0.17]] as const) {
      const bubble = new THREE.Mesh(new THREE.SphereGeometry(br, 26, 18), glassMat);
      bubble.position.set(bx, by, bz);
      bubble.renderOrder = 5;
      pendant.add(bubble);
    }
    const pendantBulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 14), warmGlowMat);
    this.circuitMeshes.main.push(pendantBulb);
    pendant.add(pendantBulb);
    const pendantGlow = new THREE.Sprite(this.circuitGlowMats.main);
    pendantGlow.scale.set(1.7, 1.7, 1);
    pendantGlow.renderOrder = 6;
    pendant.add(pendantGlow);
    pendant.position.set(2.15, 3.32, 1.15);
    pendant.scale.setScalar(1.3);
    ceiling.add(pendant);

    // light shafts + window bloom + interior haze (soft layers, no post FX)
    for (const [x, ry, wdt] of [[-0.55, 0, 3.4], [0.35, 0.5, 2.4]] as const) {
      const shaft = new THREE.Mesh(new THREE.PlaneGeometry(wdt, 4.1), this.shaftMat);
      shaft.position.set(x, 1.55, -0.85);
      shaft.rotation.set(-1.02, ry, 0);
      shaft.renderOrder = 5;
      (this.currentParent ?? this.scene).add(shaft);
    }
    const windowGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.sprite, color: 0xbfe2ff, transparent: true, opacity: 0.28,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    windowGlow.scale.set(5.4, 3.4, 1);
    windowGlow.position.set(0, 2.13, wz + 0.24);
    windowGlow.renderOrder = 4;
    north.add(windowGlow);
    const hazeMat = new THREE.MeshBasicMaterial({
      color: 0xcfe6f7, transparent: true, opacity: 0.07, alphaMap: shaftTexture(),
      depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    for (const [hx, hy, hz, hrx] of [[-0.4, 1.5, -0.6, -1.05], [0.5, 1.2, 0.9, -1.18], [-0.8, 1.85, 1.6, -0.92]] as const) {
      const haze = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 3.5), hazeMat);
      haze.position.set(hx, hy, hz);
      haze.rotation.x = hrx;
      haze.renderOrder = 5;
      (this.currentParent ?? this.scene).add(haze);
    }

    // ---- centre: organic rug + oval glass table ----
    // Outline and thickness come from the RUG constants that the ground
    // physics uses, so the visible surface and the standing height match.
    const rugShape = new THREE.Shape();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const r = rugRadiusAt(a);
      const px = Math.cos(a) * r * RUG.scaleX, py = Math.sin(a) * r * RUG.scaleZ;
      if (i === 0) rugShape.moveTo(px, py); else rugShape.lineTo(px, py);
    }
    const rugTex = rugTexture();
    const rug = new THREE.Mesh(
      new THREE.ExtrudeGeometry(rugShape, { depth: RUG.depth, bevelEnabled: true, bevelSize: RUG.bevelSize, bevelThickness: RUG.bevel, bevelSegments: 2 }),
      mat(0xe8f1f8, 1, { map: rugTex, bumpMap: rugTex, bumpScale: 0.02 }),
    );
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(RUG.cx, RUG.y, RUG.cz);
    rug.receiveShadow = true;
    rug.userData.floorSurface = true;
    (this.currentParent ?? this.scene).add(rug);

    this.contactShadow(-0.1, 0.25, 0.85, 0.55, 0.2);
    const tableTop = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 0.035, 44), glassMat);
    tableTop.scale.set(1.12, 1, 0.72);
    tableTop.position.set(-0.1, 0.42, 0.25);
    tableTop.renderOrder = 4;
    tableTop.castShadow = true;
    (this.currentParent ?? this.scene).add(tableTop);
    // wavy translucent leg
    const legPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      legPts.push(new THREE.Vector3(-0.1 + Math.sin(t * Math.PI * 2.2) * 0.16, 0.03 + t * 0.38, 0.25 + Math.cos(t * Math.PI * 1.7) * 0.08));
    }
    const tableLeg = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(legPts), 40, 0.11, 14),
      new THREE.MeshStandardMaterial({ color: 0xaed6f2, transparent: true, opacity: 0.55, roughness: 0.15, envMapIntensity: 1.3, depthWrite: false }),
    );
    tableLeg.renderOrder = 3;
    (this.currentParent ?? this.scene).add(tableLeg);
    // book, CD, mug, tiny vase on the table
    this.box(0.34, 0.035, 0.25, mat(0x7fb3d5, 0.85), -0.42, 0.46, 0.12, { radius: 0.012, cast: true, ry: 0.4 });
    this.box(0.31, 0.014, 0.22, mat(0xffffff, 0.9), -0.42, 0.482, 0.12, { ry: 0.4 });
    const cd = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.008, 32),
      mat(0xd8e8f4, 0.15, { metalness: 0.7, envMapIntensity: 1.6 }),
    );
    cd.position.set(0.18, 0.445, 0.42);
    (this.currentParent ?? this.scene).add(cd);
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.047, 0.1, 20), mat(0xf4f7f8, 0.35, { envMapIntensity: 0.8 }));
    mug.position.set(0.32, 0.49, 0.05);
    mug.castShadow = true;
    (this.currentParent ?? this.scene).add(mug);
    const vase = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 14), glassMat);
    vase.scale.y = 1.25;
    vase.position.set(-0.08, 0.52, 0.3);
    vase.renderOrder = 4;
    (this.currentParent ?? this.scene).add(vase);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 10), mat(0xffffff, 0.95));
      bloom.position.set(-0.08 + Math.cos(a) * 0.07, 0.68 + (i % 3) * 0.03, 0.3 + Math.sin(a) * 0.07);
      bloom.castShadow = true;
      (this.currentParent ?? this.scene).add(bloom);
    }
    // floor cushion (tappable seat). The glass stool that used to sit
    // beside the bed was removed at the user's request — it read as a
    // mysterious transparent object, and its collider also blocked
    // the bed's approach point.
    this.contactShadow(1.25, 1.18, 0.5, 0.5, 0.2);
    const cushion = new THREE.Mesh(new THREE.CylinderGeometry(0.37, 0.42, 0.2, 28), paleBlueMat);
    cushion.position.set(1.25, 0.1, 1.18);
    cushion.castShadow = cushion.receiveShadow = true;
    cushion.userData.tapSeat = "cushion";
    (this.currentParent ?? this.scene).add(cushion);
    const cushionTop = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 14), paleBlueMat);
    cushionTop.scale.set(1, 0.3, 1);
    cushionTop.position.set(1.25, 0.2, 1.18);
    cushionTop.castShadow = true;
    cushionTop.userData.tapSeat = "cushion";
    (this.currentParent ?? this.scene).add(cushionTop);
    this.seatMarkMeshes.cushion.push(cushion, cushionTop);

    // ---- west: low round-edged bed, side table ----
    this.currentParent = bedGroup;
    this.contactShadow(-2.72, 0.75, 0.95, 1.45, 0.26);
    // the bed itself (not the side table) glows when tapped
    const bedMark = this.seatMarkMeshes.bed;
    bedMark.push(this.box(1.55, 0.3, 2.6, sofaMat, -2.72, 0.2, 0.75, { radius: 0.1, cast: true }));
    const headboard = this.box(1.55, 0.95, 0.16, sofaMat, -2.72, 0.72, -0.58, { radius: 0.08, cast: true });
    headboard.rotation.x = -0.08;
    bedMark.push(headboard);
    bedMark.push(this.box(1.45, 0.26, 2.45, linenMat, -2.72, 0.46, 0.78, { radius: 0.11, cast: true }));
    // duvet with a soft fold + deep-blue throw across the foot
    bedMark.push(this.box(1.48, 0.18, 1.75, linenMat, -2.72, 0.58, 1.12, { radius: 0.09, cast: true }));
    const duvetFold = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 1.2, 6, 14), linenMat);
    duvetFold.rotation.z = Math.PI / 2;
    duvetFold.position.set(-2.72, 0.66, 0.32);
    duvetFold.castShadow = true;
    (this.currentParent ?? this.scene).add(duvetFold);
    bedMark.push(duvetFold);
    const throwBlanket = this.box(1.52, 0.1, 0.9, blanketMat, -2.72, 0.68, 1.58, { radius: 0.045, cast: true, ry: 0.06 });
    throwBlanket.rotation.x = 0.04;
    bedMark.push(throwBlanket);
    // Sleep futon, in bed-local terms: the group origin sits on the
    // duvet top at the bed's centre width, z=1.28 is where it rests
    // pulled over the sleeping body. A flattened ellipsoid dome on
    // a same-cloth skirt (one futon, no stacked layers): the top
    // y≈1.44 clears the lying body's front over the belly, the
    // north slope falls away toward the chest (tip z≈0.70), and
    // with the head propped on the pillows the face stays visible
    // above it from the front camera; the pale cuff roll marks
    // that sloped edge below the face. poseCharacter slides it
    // south and flattens it into a folded stack at the foot
    // whenever the character is not sleeping. It is deliberately not a tap
    // target (noPick) and not part of the bed's glow mark: taps on
    // it land on the character or the bed beneath.
    this.sleepFuton.position.set(-2.72, 0.66, 1.28);
    bedGroup.add(this.sleepFuton);
    const futonSkirt = this.box(1.24, 0.46, 1.04, blueMat, 0, 0.23, 0, { radius: 0.2, cast: true, parent: this.sleepFuton });
    const futonDome = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), blueMat);
    futonDome.scale.set(0.62, 0.36, 0.58);
    futonDome.position.set(0, 0.42, 0);
    futonDome.castShadow = true;
    futonDome.receiveShadow = true;
    this.sleepFuton.add(futonDome);
    const futonCuff = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.85, 6, 14), paleBlueMat);
    futonCuff.rotation.z = Math.PI / 2;
    futonCuff.position.set(0, 0.64, -0.33);
    futonCuff.castShadow = true;
    this.sleepFuton.add(futonCuff);
    for (const m of [futonSkirt, futonDome, futonCuff]) m.userData.noPick = true;
    for (const [px, pz, ry, m] of [
      [-3.02, -0.22, 0.1, linenMat], [-2.44, -0.2, -0.08, linenMat],
      [-2.95, 0.14, 0.22, deepBlueMat], [-2.5, 0.18, -0.18, paleBlueMat],
    ] as const) {
      const pillow = this.box(0.52, 0.16, 0.38, m, px, 0.68, pz, { radius: 0.08, cast: true, ry });
      pillow.rotation.x = -0.3;
      bedMark.push(pillow);
    }
    const starPillow = new THREE.Mesh(
      new THREE.ExtrudeGeometry(starShape(0.24, 0.11), { depth: 0.13, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 2 }),
      paleBlueMat,
    );
    starPillow.position.set(-2.72, 0.78, 0.42);
    starPillow.rotation.set(-0.5, 0.2, 0.15);
    starPillow.castShadow = true;
    (this.currentParent ?? this.scene).add(starPillow);
    bedMark.push(starPillow);
    // side table + mushroom lamp + book
    this.contactShadow(-2.95, -1.18, 0.36, 0.36, 0.22);
    const sideTable = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.3, 0.46, 24), paleWood);
    sideTable.position.set(-2.95, 0.23, -1.18);
    sideTable.castShadow = sideTable.receiveShadow = true;
    (this.currentParent ?? this.scene).add(sideTable);
    const mushStem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.2, 12), trimMat);
    mushStem.position.set(-2.95, 0.56, -1.18);
    (this.currentParent ?? this.scene).add(mushStem);
    const mushCap = new THREE.Mesh(new THREE.SphereGeometry(0.16, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), warmGlowMat);
    this.circuitMeshes.bed.push(mushCap);
    mushCap.scale.y = 0.72;
    mushCap.position.set(-2.95, 0.66, -1.18);
    mushCap.castShadow = true;
    (this.currentParent ?? this.scene).add(mushCap);
    const mushGlow = new THREE.Sprite(this.circuitGlowMats.bed);
    mushGlow.scale.set(1.05, 1.05, 1);
    mushGlow.position.set(-2.95, 0.66, -1.18);
    mushGlow.renderOrder = 6;
    (this.currentParent ?? this.scene).add(mushGlow);
    this.box(0.26, 0.04, 0.19, mat(0x7fb3d5, 0.85), -2.78, 0.48, -1.02, { radius: 0.01, cast: true, ry: 0.5 });

    // ---- east: curved sofa facing west + low TV shelf ----
    this.currentParent = sofaGroup;
    this.contactShadow(2.8, 0.2, 0.85, 1.35, 0.26);
    // the sofa itself (not the TV shelf) glows when tapped
    const sofaMark = this.seatMarkMeshes.sofa;
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const z = -0.78 + t * 1.96;
      const bulge = Math.sin(t * Math.PI) * 0.16;
      const seat = this.box(0.95, 0.42, 0.52, sofaMat, 2.78 - bulge, 0.34, z, { radius: 0.14, cast: true });
      seat.rotation.y = (t - 0.5) * -0.34;
      const back = this.box(0.3, 0.82, 0.54, sofaPaleMat, 3.22 - bulge, 0.78, z, { radius: 0.14, cast: true });
      back.rotation.y = (t - 0.5) * -0.34;
      const seatCushion = this.box(0.8, 0.18, 0.46, sofaMat, 2.72 - bulge, 0.6, z, { radius: 0.09, cast: true });
      seatCushion.rotation.y = (t - 0.5) * -0.34;
      sofaMark.push(seat, back, seatCushion);
    }
    for (const az of [-1.02, 1.42]) {
      const arm = new THREE.Mesh(new THREE.SphereGeometry(0.27, 24, 18), sofaMat);
      arm.scale.set(1.15, 0.85, 0.75);
      arm.position.set(2.78, 0.55, az);
      arm.castShadow = true;
      (this.currentParent ?? this.scene).add(arm);
      sofaMark.push(arm);
    }
    for (const [pz, ry, m] of [[-0.55, 0.25, deepBlueMat], [0.05, -0.12, paleBlueMat], [0.62, 0.18, linenMat], [1.08, -0.2, blueMat]] as const) {
      const pillow = this.box(0.16, 0.46, 0.46, m, 3.02, 0.88, pz, { radius: 0.08, cast: true, ry });
      pillow.rotation.z = 0.16;
      sofaMark.push(pillow);
    }
    const sofaStar = new THREE.Mesh(
      new THREE.ExtrudeGeometry(starShape(0.23, 0.105), { depth: 0.12, bevelEnabled: true, bevelSize: 0.032, bevelThickness: 0.032, bevelSegments: 2 }),
      linenMat,
    );
    sofaStar.rotation.y = -Math.PI / 2 + 0.25;
    sofaStar.position.set(2.82, 0.85, 0.34);
    sofaStar.castShadow = true;
    (this.currentParent ?? this.scene).add(sofaStar);
    sofaMark.push(sofaStar);
    // knitted throw over the sofa seat
    sofaMark.push(this.box(0.7, 0.07, 0.55, paleBlueMat, 2.62, 0.72, -0.35, { radius: 0.035, cast: true, ry: 0.15 }));
    // low shelf under the TV
    this.contactShadow(3.12, -1.85, 0.45, 0.62, 0.22);
    this.box(0.72, 0.52, 1.25, paleWood, 3.12, 0.28, -1.85, { radius: 0.04, cast: true });
    this.box(0.6, 0.04, 1.1, trimMat, 3.1, 0.3, -1.85);
    bookColors.forEach((c, i) => {
      this.box(0.2, 0.3, 0.07, mat(c, 0.85), 3.1, 0.7, -2.28 + i * 0.09, { radius: 0.01, cast: true });
    });
    const consoleBox = this.box(0.4, 0.1, 0.55, mat(0xeef3f8, 0.5), 3.12, 0.6, -1.45, { radius: 0.03, cast: true });
    consoleBox.rotation.y = 0.04;

    // ---- south: desk, chair, arch bookshelf ----
    this.currentParent = deskGroup;
    this.contactShadow(1.65, 2.78, 1.2, 0.45, 0.24);
    this.box(2.2, 0.06, 0.72, trimMat, 1.65, 0.78, 2.78, { radius: 0.025, cast: true });
    for (const lx of [0.66, 2.64]) {
      this.box(0.06, 0.76, 0.06, paleWood, lx, 0.38, 2.52, { cast: true });
      this.box(0.06, 0.76, 0.06, paleWood, lx, 0.38, 3.04, { cast: true });
    }
    this.screenMat = new THREE.MeshStandardMaterial({
      map: screenTexture(), emissive: 0xffffff, emissiveMap: screenTexture(),
      emissiveIntensity: 0.55, roughness: 0.4,
    });
    this.box(0.78, 0.5, 0.04, mat(0x3d546c, 0.45, { metalness: 0.4 }), 1.75, 1.24, 2.98, { radius: 0.015, cast: true });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.44), this.screenMat);
    screen.rotation.y = Math.PI;
    screen.position.set(1.75, 1.24, 2.955);
    (this.currentParent ?? this.scene).add(screen);
    this.box(0.07, 0.26, 0.05, metalMat, 1.75, 0.94, 2.98);
    this.box(0.32, 0.03, 0.2, metalMat, 1.75, 0.83, 2.94);
    this.box(0.56, 0.025, 0.2, mat(0xeef3f8, 0.7), 1.72, 0.83, 2.66, { radius: 0.01, cast: true, ry: -0.03 });
    // desk lamp (warm point) + mug + notebook
    const deskLampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.04, 18), metalMat);
    deskLampBase.position.set(0.95, 0.83, 2.9);
    (this.currentParent ?? this.scene).add(deskLampBase);
    const deskLampArm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.5, 10), metalMat);
    deskLampArm.position.set(1.02, 1.08, 2.88);
    deskLampArm.rotation.z = -0.35;
    (this.currentParent ?? this.scene).add(deskLampArm);
    const deskShade = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.18, 24, 1, true), warmGlowMat);
    this.circuitMeshes.main.push(deskShade);
    deskShade.position.set(1.12, 1.3, 2.86);
    deskShade.rotation.z = 0.5;
    deskShade.castShadow = true;
    (this.currentParent ?? this.scene).add(deskShade);
    const deskGlow = new THREE.Sprite(this.circuitGlowMats.main);
    deskGlow.scale.set(1.35, 1.35, 1);
    deskGlow.position.set(1.12, 1.28, 2.82);
    deskGlow.renderOrder = 6;
    (this.currentParent ?? this.scene).add(deskGlow);
    this.box(0.3, 0.03, 0.22, mat(0xcfe3ef, 0.85), 2.35, 0.83, 2.7, { radius: 0.01, cast: true, ry: 0.3 });
    // chair facing the desk (back toward the room). Seat and back are
    // sized to the seated body (see SEATS.desk): a deep seat whose
    // front edge tucks under the desk, and a back wide and tall
    // enough that the character's butt and arms stay inside its outline.
    this.contactShadow(1.68, 2.14, 0.54, 0.46, 0.22);
    // the chair itself (not the whole desk) glows when tapped
    const chairMark = this.seatMarkMeshes.desk;
    chairMark.push(this.box(1.0, 0.1, 0.72, sofaPaleMat, 1.68, 0.5, 2.16, { radius: 0.05, cast: true }));
    const chairBack = this.box(1.04, 0.92, 0.12, sofaPaleMat, 1.68, 1.02, 1.78, { radius: 0.07, cast: true });
    chairBack.rotation.x = -0.06;
    chairMark.push(chairBack);
    const chairPole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.44, 10), metalMat);
    chairPole.position.set(1.68, 0.25, 2.14);
    chairPole.castShadow = true;
    (this.currentParent ?? this.scene).add(chairPole);
    chairMark.push(chairPole);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      chairMark.push(this.box(0.3, 0.035, 0.06, metalMat, 1.68 + Math.cos(a) * 0.17, 0.045, 2.14 + Math.sin(a) * 0.17, { ry: -a }));
    }
    // arch bookshelf on the south wall — shelfGroup, not deskGroup,
    // so it fades out of the front view even while the character works
    this.currentParent = shelfGroup;
    this.contactShadow(-0.95, 2.92, 0.68, 0.3, 0.22);
    // open arch frame: two pillars + curved top + thin back panel
    this.box(0.09, 1.6, 0.36, paleWood, -1.52, 0.8, 2.92, { radius: 0.03, cast: true });
    this.box(0.09, 1.6, 0.36, paleWood, -0.38, 0.8, 2.92, { radius: 0.03, cast: true });
    const archTop = new THREE.Mesh(
      new THREE.TorusGeometry(0.57, 0.055, 12, 32, Math.PI),
      paleWood,
    );
    archTop.position.set(-0.95, 1.6, 2.92);
    archTop.castShadow = true;
    (this.currentParent ?? this.scene).add(archTop);
    this.box(1.14, 2.05, 0.04, mat(0x2c5a8c, 0.95, { map: linenTex }), -0.95, 1.02, 3.1, { radius: 0.02 });
    for (const sy of [0.45, 0.95, 1.45]) {
      this.box(1.02, 0.045, 0.3, trimMat, -0.95, sy, 2.72, { cast: true });
      bookColors.forEach((c, i) => {
        if (sy > 1.4 && i > 3) return;
        this.box(0.075, 0.32 + (i % 3) * 0.035, 0.2, mat(c, 0.85),
          -1.32 + i * 0.095, sy + 0.19 + (i % 3) * 0.017, 2.72, { radius: 0.01, cast: true });
      });
    }
    const shelfOrb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 14), blueMat);
    shelfOrb.position.set(-0.62, 1.62, 2.72);
    shelfOrb.castShadow = true;
    (this.currentParent ?? this.scene).add(shelfOrb);

    this.currentParent = null;
    // ---- north corners: leafy plant (NW, tappable) + sphere lamp (NE, tappable) ----
    this.contactShadow(-2.85, -1.88, 0.42, 0.42, 0.24);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.18, 0.36, 22), mat(0xe8f1f8, 0.9, { map: linenTex }));
    pot.position.y = 0.18;
    pot.castShadow = pot.receiveShadow = true;
    this.plantGroup.add(pot);
    this.plantMeshes.push(pot);
    const leafMats = [mat(0x5f8a7d, 0.95), mat(0x74a08d, 0.95), mat(0x4f7d74, 0.95)];
    const leafRnd = seeded(2026);
    for (let s = 0; s < 7; s++) {
      const a = (s / 7) * Math.PI * 2 + leafRnd() * 0.5;
      const lean = 0.16 + leafRnd() * 0.3;
      const stemH = 0.75 + leafRnd() * 0.65;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.022, stemH, 8), mat(0x5d7a68, 1));
      stem.position.set(Math.cos(a) * lean * 0.4, 0.36 + stemH / 2, Math.sin(a) * lean * 0.4);
      stem.rotation.set(Math.sin(a) * lean, 0, -Math.cos(a) * lean);
      stem.castShadow = true;
      this.plantGroup.add(stem);
      for (let l = 0; l < 4; l++) {
        const t = 0.45 + l * 0.18;
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), leafMats[(s + l) % 3] as THREE.Material);
        leaf.scale.set(0.16, 0.035, 0.085);
        leaf.position.set(
          Math.cos(a) * lean * t * 1.5 + (leafRnd() - 0.5) * 0.12,
          0.36 + stemH * t,
          Math.sin(a) * lean * t * 1.5 + (leafRnd() - 0.5) * 0.12,
        );
        leaf.rotation.set(leafRnd() * 0.9 - 0.45, a + leafRnd(), leafRnd() * 0.7 - 0.35);
        leaf.castShadow = true;
        this.plantGroup.add(leaf);
        if (l === 3) this.plantMeshes.push(leaf);
      }
    }
    this.plantGroup.position.set(-2.85, 0, -1.88);
    (this.currentParent ?? this.scene).add(this.plantGroup);

    this.contactShadow(2.38, -1.95, 0.32, 0.32, 0.24);
    const lampGroup = new THREE.Group();
    const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 0.05, 24), metalMat);
    lampBase.position.y = 0.025;
    const lampPole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.72, 12), metalMat);
    lampPole.position.y = 0.4;
    const lampSphere = new THREE.Mesh(new THREE.SphereGeometry(0.21, 28, 20), this.lampShadeMat);
    lampSphere.position.y = 0.95;
    const lampGlow = new THREE.Sprite(this.lampGlowMat);
    lampGlow.scale.set(1.9, 1.9, 1);
    lampGlow.position.y = 0.95;
    lampGlow.renderOrder = 6;
    for (const m of [lampBase, lampPole, lampSphere]) {
      m.castShadow = true;
      lampGroup.add(m);
      this.lampMeshes.push(m);
    }
    lampGroup.add(lampGlow);
    lampGroup.position.set(2.38, 0, -1.95);
    // arc floor lamp with a paper sphere over the sofa's north end,
    // as in the room-front reference
    const arcPts = [
      new THREE.Vector3(3.28, 0.03, -1.28),
      new THREE.Vector3(3.28, 1.55, -1.28),
      new THREE.Vector3(3.05, 2.02, -1.28),
      new THREE.Vector3(2.62, 2.12, -1.28),
    ];
    const arcTube = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arcPts), 32, 0.02, 10),
      metalMat,
    );
    arcTube.castShadow = true;
    this.scene.add(arcTube);
    const arcBase = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.05, 24), metalMat);
    arcBase.position.set(3.28, 0.025, -1.28);
    this.scene.add(arcBase);
    const arcShade = new THREE.Mesh(new THREE.SphereGeometry(0.24, 28, 20), warmGlowMat);
    this.circuitMeshes.sofa.push(arcShade);
    arcShade.position.set(2.56, 1.92, -1.28);
    arcShade.castShadow = true;
    this.scene.add(arcShade);
    const arcGlow = new THREE.Sprite(this.circuitGlowMats.sofa);
    arcGlow.scale.set(1.8, 1.8, 1);
    arcGlow.position.copy(arcShade.position);
    arcGlow.renderOrder = 6;
    this.scene.add(arcGlow);
    // floor lamp standing in front of (south-west of) the sphere
    // lamp, beside the sofa's north end: a tall drum-shade lamp on
    // its own circuit, tappable like the sphere lamp. The shade
    // gets its own material clone so this circuit's emissive switch
    // never leaks into the other circuits' shared warmGlowMat.
    this.contactShadow(2.2, -1.4, 0.3, 0.3, 0.24);
    const floorLampGroup = new THREE.Group();
    const floorLampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 0.05, 24), metalMat);
    floorLampBase.position.y = 0.025;
    const floorLampPole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.28, 12), metalMat);
    floorLampPole.position.y = 0.69;
    const floorLampShade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.24, 0.36, 28),
      warmGlowMat.clone(),
    );
    this.circuitMeshes.floor.push(floorLampShade);
    floorLampShade.position.y = 1.45;
    const floorLampFinial = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), metalMat);
    floorLampFinial.position.y = 1.66;
    const floorLampGlow = new THREE.Sprite(this.circuitGlowMats.floor);
    floorLampGlow.scale.set(1.7, 1.7, 1);
    floorLampGlow.position.y = 1.45;
    floorLampGlow.renderOrder = 6;
    for (const m of [floorLampBase, floorLampPole, floorLampShade, floorLampFinial]) {
      m.castShadow = true;
      floorLampGroup.add(m);
      this.floorLampMeshes.push(m);
    }
    floorLampGroup.add(floorLampGlow);
    floorLampGroup.position.set(2.2, 0, -1.4);
    (this.currentParent ?? this.scene).add(floorLampGroup);
    (this.currentParent ?? this.scene).add(lampGroup);
    // small plant on the sill
    const sillPot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.07, 0.14, 16), paleBlueMat);
    sillPot.position.set(-1.7, 0.54, -2.4);
    sillPot.castShadow = true;
    north.add(sillPot);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), leafMats[i % 3] as THREE.Material);
      leaf.scale.set(0.09, 0.025, 0.05);
      leaf.position.set(-1.7 + Math.cos(a) * 0.07, 0.68 + (i % 2) * 0.04, -2.4 + Math.sin(a) * 0.07);
      leaf.rotation.set(0.4, a, 0.3);
      north.add(leaf);
    }

    // Everything solid in the room is tappable: floor/rug taps become
    // walk targets, seat-tagged furniture becomes a sit/lie command.
    // Basic/shader materials are glows, contact shadows and light
    // shafts — never tap targets. Collected before the character is
    // built, so the character's own meshes are handled separately.
    this.pickMeshes = [];
    this.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.userData.noPick) return; // e.g. the sleep futon: taps land beneath it
      let node: THREE.Object3D | null = obj;
      while (node) {
        if (node === this.outsideGroup) return;
        node = node.parent;
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (mats.every((m) => m instanceof THREE.MeshBasicMaterial || m instanceof THREE.ShaderMaterial)) return;
      this.pickMeshes.push(obj);
    });
  }

  /** Destination ring + dot, shown where a floor tap sent the character. */
  private buildMarker() {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.315, 40), this.markerMat);
    ring.rotation.x = -Math.PI / 2;
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.055, 20), this.markerMat);
    dot.rotation.x = -Math.PI / 2;
    dot.position.y = 0.004;
    this.marker.add(ring, dot);
    this.marker.renderOrder = 8;
    ring.renderOrder = 8;
    dot.renderOrder = 8;
    this.marker.visible = false;
    this.scene.add(this.marker);
    this.objectMark.visible = false;
    this.scene.add(this.objectMark);
  }

  /** Ground ring for a plain floor tap; clears any object mark. */
  private showMarker(x: number, z: number) {
    this.clearObjectMark();
    this.marker.position.set(x, groundHeightAt(x, z) + 0.025, z);
    this.marker.visible = true;
    this.markerUntil = this.elapsed + 30;
  }

  /**
   * Glow the tapped object itself while the character walks to it: additive
   * shells cloned from the object's meshes, inflated a touch so the
   * glow wraps the silhouette instead of z-fighting its surface.
   */
  private showObjectMark(meshes: THREE.Mesh[]) {
    this.marker.visible = false;
    this.clearObjectMark();
    for (const mesh of meshes) {
      const shell = new THREE.Mesh(mesh.geometry, this.objectMarkMat);
      mesh.updateWorldMatrix(true, false);
      mesh.matrixWorld.decompose(shell.position, shell.quaternion, shell.scale);
      shell.scale.multiplyScalar(1.03);
      shell.renderOrder = 8;
      this.objectMark.add(shell);
    }
    this.objectMarkSources = meshes;
    this.objectMarkActive = meshes.length > 0;
    this.objectMark.visible = this.objectMarkActive;
    this.markerUntil = this.elapsed + 30;
  }

  private clearObjectMark() {
    // shells share the source geometry and the mark material, so
    // dropping the clones is enough — nothing to dispose
    this.objectMark.clear();
    this.objectMarkSources = [];
    this.objectMarkActive = false;
    this.objectMark.visible = false;
  }

  /** Arrival / cancellation: both the ring and the object mark go. */
  private hideMarker() {
    this.marker.visible = false;
    this.clearObjectMark();
  }

  /**
   * How visible the marked furniture currently is under the dollhouse
   * cutaway (its fade group's opacity), so the glow fades with the
   * object instead of floating where furniture was hidden.
   */
  private objectMarkFade(): number {
    let fade = 1;
    for (const source of this.objectMarkSources) {
      let node: THREE.Object3D | null = source;
      while (node) {
        const entry = this.wallGroups.find((e) => e.group === node);
        if (entry) fade = Math.min(fade, entry.lastOpacity ?? 1);
        node = node.parent;
      }
    }
    return fade;
  }

  // ---------- the character: the original Muse avatar as a real 3D model ----------
  // Loaded from assets/character.glb (vertex colours, no textures). The model
  // is a single mesh, so every idle/action beat is whole-body motion:
  // squash-and-stretch, waddle roll, pitch, yaw spins, hops, and dance.
  private buildCharacter() {
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.sprite, color: 0x22384e, transparent: true, opacity: 0.32, depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(new THREE.CircleGeometry(0.5, 32), shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.renderOrder = 2;
    this.scene.add(this.shadowMesh);
    const coreMat = new THREE.MeshBasicMaterial({
      map: this.sprite, color: 0x1a2c3e, transparent: true, opacity: 0.3, depthWrite: false,
    });
    this.shadowCore = new THREE.Mesh(new THREE.CircleGeometry(0.5, 32), coreMat);
    this.shadowCore.rotation.x = -Math.PI / 2;
    this.shadowCore.renderOrder = 2;
    this.scene.add(this.shadowCore);

    this.charInner.rotation.order = "YXZ";
    this.charRoot.add(this.charInner);
    this.charInner.add(this.bodyGroup);
    this.charRoot.position.set(this.pos.x, this.y, this.pos.y);
    this.scene.add(this.charRoot);
    // A soft neutral key that travels with the character, so the cream fluff
    // stays warm and readable even when the room is deep blue at night.
    // It brightens after dark (see applyCharTint) so the face and pink
    // cheeks stay legible without washing out in daylight.
    this.charLight = new THREE.PointLight(0xfff6ea, 0.85, 3.4, 1.8);
    this.charLight.position.set(0, 1.55, 1.3);
    this.charRoot.add(this.charLight);

    // Vertex colours carry the face, cheeks, and cream shading, so the
    // material stays plain white and matte. A shader patch adds a
    // cheek-only pink emissive (region + pinkness mask, strength driven
    // by darkness) so the cheeks survive blue night lighting while
    // staying soft by day.
    this.charMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.35,
      emissive: 0x2e2a24,
    });
    this.charMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.cheekUniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCharPos;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCharPos = position;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec3 vCharPos;
           uniform float uCheekGlow;
           uniform vec3 uCharMin;
           uniform vec3 uCharSize;`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
           {
             vec3 np = (vCharPos - uCharMin) / uCharSize;
             float nx = np.x * 2.0 - 1.0;
             float cheekD = min(
               length(vec2((nx + 0.36) / 0.22, (np.y - 0.625) / 0.085)),
               length(vec2((nx - 0.36) / 0.22, (np.y - 0.625) / 0.085)));
             float region = 1.0 - smoothstep(0.5, 1.0, cheekD);
             float front = smoothstep(0.55, 0.78, np.z);
             float pink = smoothstep(0.07, 0.12, vColor.r - vColor.g)
                        * smoothstep(0.14, 0.22, vColor.r - vColor.b);
             totalEmissiveRadiance += vec3(1.0, 0.40, 0.38)
               * (region * front * pink * uCheekGlow);
           }`,
        );
    };
    this.charMat.customProgramCacheKey = () => "character-char";
    this.applyCharTint();

    new GLTFLoader().load(
      characterUrl,
      (gltf) => {
        if (this.charDisposed) return;
        const model = gltf.scene;
        // An empty scene is the placeholder build.mjs writes when
        // assets/character.glb is absent (e.g. a fresh clone): treat it
        // like a missing model and let the page show guidance.
        let hasMesh = false;
        model.traverse((obj) => {
          if (obj instanceof THREE.Mesh) hasMesh = true;
        });
        if (!hasMesh) {
          this.onModelMissing?.();
          return;
        }
        // Model axes: +x = face/front, +y = screen-right seen from the
        // front, +z = up. Room character space: +z = front, +x = right,
        // +y = up. That cyclic remap is a proper rotation (no mirror),
        // so the face ends up looking along the travel heading.
        const reorient = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(0, 0, 1), // model +x -> room +z (front)
          new THREE.Vector3(1, 0, 0), // model +y -> room +x (right)
          new THREE.Vector3(0, 1, 0), // model +z -> room +y (up)
        );
        const sourceMeshes: THREE.Mesh[] = [];
        model.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const geo = obj.geometry as THREE.BufferGeometry;
          geo.applyMatrix4(reorient);
          if (!geo.attributes.normal) geo.computeVertexNormals();
          obj.material = this.charMat as THREE.Material;
          obj.castShadow = true;
          obj.receiveShadow = true;
          sourceMeshes.push(obj);
        });
        // Centre on the feet and scale to the room: soles on local y=0, so
        // the ground physics (floor or rug top) and the contact shadow
        // line up exactly wherever the character stands.
        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const centre = bounds.getCenter(new THREE.Vector3());
        const scale = size.y > 0 ? this.charH / size.y : 1;
        model.scale.setScalar(scale);
        model.position.set(-centre.x * scale, -bounds.min.y * scale, -centre.z * scale);
        this.bodyGroup.add(model);
        // Tap/grab raycasts use the solid model only; fur shells are
        // strand-patterned and would both cost and mis-hit.
        this.charMeshes = [...sourceMeshes];
        // Cheek shader works in model-local normalised coordinates.
        this.cheekUniforms.uCharMin.value.copy(bounds.min);
        this.cheekUniforms.uCharSize.value.copy(size);
        for (const mesh of sourceMeshes) {
          this.smoothBack(mesh.geometry as THREE.BufferGeometry, bounds);
          // lightweight tier: no fur shells at all — building them
          // (decimation + 12 shader programs) is init main-thread
          // work a software renderer cannot spare, and the solid
          // model alone keeps the silhouette readable
          if ((this.perfPlan?.furShells ?? 12) > 0) {
            this.buildFurShells(mesh, bounds, scale);
          }
        }
        this.applyFurVisibility();
        this.renderOnce();
      },
      undefined,
      () => {
        // No stand-in character: if the model cannot load, the room
        // still runs and the shadow marks where the character would be; the
        // page shows placement guidance (see README) on top.
        if (!this.charDisposed) this.onModelMissing?.();
      },
    );
  }

  /**
   * Keep the character's cream and pink cheeks readable at night: a whisper of
   * room tint, a stronger travelling key light, more base emissive, and
   * the cheek-only pink glow, all scaled by darkness so daylight stays
   * soft and unwashed.
   */
  private applyCharTint() {
    if (!this.charMat) return;
    const tint = new THREE.Color(0xffffff).lerp(new THREE.Color(0xe9e4da), this.dark * 0.3);
    this.charMat.color.copy(tint);
    if (this.weather === "rain" || this.weather === "thunder") {
      this.charMat.color.multiplyScalar(0.985);
    }
    this.charMat.emissiveIntensity = 0.65 + this.dark * 0.85;
    if (this.charLight) this.charLight.intensity = 0.85 + this.dark * 0.55;
    this.cheekUniforms.uCheekGlow.value = 0.03 + this.dark * 0.42;
    this.furDarkUniform.value = this.dark;
  }

  /**
   * The converted model's back is lumpy where the single reference photo
   * gave no information. Taubin-smooth only back-facing vertices (weight
   * by position and normal, soles pinned) so the rear reads as one smooth
   * plush curve like the reference, without touching the face, arms, or
   * grounding. Runs once at load on ~38k vertices.
   */
  private smoothBack(geo: THREE.BufferGeometry, bounds: THREE.Box3) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nor = geo.attributes.normal as THREE.BufferAttribute | undefined;
    const index = geo.index;
    if (!pos || !index) return;
    const size = bounds.getSize(new THREE.Vector3());
    const count = pos.count;
    const weight = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const ny = (pos.getY(i) - bounds.min.y) / size.y;
      const nz = ((pos.getZ(i) - bounds.min.z) / size.z) * 2 - 1;
      const facing = nor ? nor.getZ(i) : nz;
      weight[i] =
        smoothstep(0.05, -0.55, nz) *
        smoothstep(0.1, -0.5, facing) *
        smoothstep(0.02, 0.09, ny);
    }
    // adjacency from the index buffer
    const neighbours: number[][] = Array.from({ length: count }, () => []);
    const idx = index.array;
    for (let f = 0; f + 2 < idx.length; f += 3) {
      const a = idx[f] as number, b = idx[f + 1] as number, c = idx[f + 2] as number;
      neighbours[a]?.push(b, c);
      neighbours[b]?.push(a, c);
      neighbours[c]?.push(a, b);
    }
    const p = pos.array as Float32Array;
    const delta = new Float32Array(count * 3);
    const pass = (lambda: number) => {
      delta.fill(0);
      for (let i = 0; i < count; i++) {
        const w = weight[i] as number;
        if (w <= 0.001) continue;
        const ns = neighbours[i] as number[];
        if (ns.length === 0) continue;
        let ax = 0, ay = 0, az = 0;
        for (const j of ns) {
          ax += p[j * 3] as number;
          ay += p[j * 3 + 1] as number;
          az += p[j * 3 + 2] as number;
        }
        const inv = 1 / ns.length;
        delta[i * 3] = (ax * inv - (p[i * 3] as number)) * lambda * w;
        delta[i * 3 + 1] = (ay * inv - (p[i * 3 + 1] as number)) * lambda * w;
        delta[i * 3 + 2] = (az * inv - (p[i * 3 + 2] as number)) * lambda * w;
      }
      for (let i = 0; i < count * 3; i++) p[i] = (p[i] as number) + (delta[i] as number);
    };
    // Taubin lambda/mu pair smooths without shrinking the silhouette
    for (let iter = 0; iter < 14; iter++) {
      pass(0.5);
      pass(-0.53);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  /**
   * Shell fur: 12 copies of a vertex-cluster-decimated mesh (~11k tris
   * each, so ~130k extra tris at full quality and ~88k on the stepped-
   * down tiers), each pushed a little further along its normals in the
   * vertex shader and strand-patterned by a 3D hash in the fragment
   * shader. Outer shells keep fewer strands, so tips taper; a baked
   * per-vertex mask keeps fur off the face (eyes, mouth, cheeks) and
   * soles, and a fresnel rim softens the silhouette.
   */
  private buildFurShells(source: THREE.Mesh, bounds: THREE.Box3, scale: number) {
    const geo = source.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nor = geo.attributes.normal as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute | undefined;
    const index = geo.index;
    if (!pos || !nor || !index) return;
    const size = bounds.getSize(new THREE.Vector3());

    // per-vertex fur mask: 1 = full fur, 0 = bare (face / soles)
    const furMask = (i: number): number => {
      const nx = ((pos.getX(i) - bounds.min.x) / size.x) * 2 - 1;
      const ny = (pos.getY(i) - bounds.min.y) / size.y;
      const nz = ((pos.getZ(i) - bounds.min.z) / size.z) * 2 - 1;
      const r = col ? col.getX(i) : 0.9;
      const g = col ? col.getY(i) : 0.83;
      const b = col ? col.getZ(i) : 0.72;
      const ellipse = Math.hypot(nx / 0.48, (ny - 0.7) / 0.155);
      const faceEllipse =
        (1 - smoothstep(0.78, 1.12, ellipse)) * smoothstep(0.05, 0.45, nz);
      const faceCream =
        smoothstep(0.925, 0.955, r) *
        (1 - smoothstep(0.085, 0.115, r - g)) *
        smoothstep(0.35, 0.65, nz) *
        smoothstep(0.52, 0.62, ny);
      const darkFeature = 1 - smoothstep(0.18, 0.34, Math.max(r, g, b));
      const pinkCheek =
        smoothstep(0.1, 0.14, r - g) * smoothstep(0.17, 0.24, r - b);
      const bare = Math.max(faceEllipse, faceCream, darkFeature, pinkCheek);
      return (1 - bare) * smoothstep(0.005, 0.055, ny);
    };

    // vertex-clustering decimation: average position/normal/colour per
    // grid cell, take the minimum fur mask so the face stays clear
    const cell = size.y * 0.033;
    interface Cluster {
      x: number; y: number; z: number;
      nx: number; ny: number; nz: number;
      r: number; g: number; b: number;
      fur: number; n: number; id: number;
    }
    const clusters = new Map<number, Cluster>();
    const remap = new Uint32Array(pos.count);
    const clusterList: Cluster[] = [];
    for (let i = 0; i < pos.count; i++) {
      const ix = Math.floor((pos.getX(i) - bounds.min.x) / cell);
      const iy = Math.floor((pos.getY(i) - bounds.min.y) / cell);
      const iz = Math.floor((pos.getZ(i) - bounds.min.z) / cell);
      const key = ix + iy * 128 + iz * 16384;
      let c = clusters.get(key);
      if (!c) {
        c = {
          x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0,
          r: 0, g: 0, b: 0, fur: 1, n: 0, id: clusterList.length,
        };
        clusters.set(key, c);
        clusterList.push(c);
      }
      remap[i] = c.id;
      c.x += pos.getX(i); c.y += pos.getY(i); c.z += pos.getZ(i);
      c.nx += nor.getX(i); c.ny += nor.getY(i); c.nz += nor.getZ(i);
      c.r += col ? col.getX(i) : 0.9;
      c.g += col ? col.getY(i) : 0.83;
      c.b += col ? col.getZ(i) : 0.72;
      c.fur = Math.min(c.fur, furMask(i));
      c.n++;
    }
    const vCount = clusterList.length;
    const positions = new Float32Array(vCount * 3);
    const normals = new Float32Array(vCount * 3);
    const colors = new Float32Array(vCount * 3);
    const furs = new Float32Array(vCount);
    clusterList.forEach((c, i) => {
      const inv = 1 / c.n;
      positions.set([c.x * inv, c.y * inv, c.z * inv], i * 3);
      const nl = Math.hypot(c.nx, c.ny, c.nz) || 1;
      normals.set([c.nx / nl, c.ny / nl, c.nz / nl], i * 3);
      colors.set([c.r * inv, c.g * inv, c.b * inv], i * 3);
      furs[i] = c.fur;
    });
    const seen = new Set<number>();
    const tris: number[] = [];
    const idx = index.array;
    for (let f = 0; f + 2 < idx.length; f += 3) {
      const a = remap[idx[f] as number] as number;
      const b = remap[idx[f + 1] as number] as number;
      const c = remap[idx[f + 2] as number] as number;
      if (a === b || b === c || a === c) continue;
      const s = [a, b, c].sort((x, y) => x - y);
      const key = ((s[0] as number) * 16384 + (s[1] as number)) * 16384 + (s[2] as number);
      if (seen.has(key)) continue;
      seen.add(key);
      tris.push(a, b, c);
    }
    const shellGeo = new THREE.BufferGeometry();
    shellGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    shellGeo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    shellGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    shellGeo.setAttribute("aFur", new THREE.BufferAttribute(furs, 1));
    shellGeo.setIndex(tris);
    shellGeo.computeBoundingSphere();
    if (shellGeo.boundingSphere) shellGeo.boundingSphere.radius += 0.06;

    const SHELLS = 12;
    const furLength = 0.03 / scale; // ~3cm of plush in room units
    const density = 135 * (size.y / 1.007); // strand cells per model unit
    for (let s = 0; s < SHELLS; s++) {
      const t = (s + 1) / SHELLS;
      const uniforms = {
        uOffset: { value: furLength * Math.pow(t, 0.9) },
        uT: { value: t },
        uDensity: { value: density },
        uFurDark: this.furDarkUniform,
      };
      // Lambert (not Standard) keeps 12 shells cheap on mobile GPUs and
      // software rendering; the strand pattern does the visual work.
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
             attribute float aFur;
             uniform float uOffset;
             uniform float uT;
             varying float vFur;
             varying vec3 vFurPos;`,
          )
          .replace(
            "#include <begin_vertex>",
            `vec3 transformed = vec3(position);
             vFur = aFur;
             vFurPos = position;
             transformed += objectNormal * (uOffset * aFur);
             transformed.y -= uOffset * 0.42 * uT * uT * aFur;`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
             uniform float uT;
             uniform float uDensity;
             uniform float uFurDark;
             varying float vFur;
             varying vec3 vFurPos;
             float furHash(vec3 p) {
               p = fract(p * 0.3183099 + vec3(0.1, 0.17, 0.13));
               p *= 17.0;
               return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
             }`,
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
             diffuseColor.rgb *= mix(0.80, 1.07, uT);
             diffuseColor.rgb += vec3(0.030, 0.025, 0.015) * uT * uT;`,
          )
          .replace(
            "#include <alphatest_fragment>",
            `{
               float strand = furHash(floor(vFurPos * uDensity));
               float keep = pow(uT, 1.25) * 0.94 + (1.0 - vFur) * 0.85;
               if (vFur < 0.03 || strand < keep) discard;
             }
             #include <alphatest_fragment>`,
          )
          .replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
             {
               vec3 viewDir = normalize(vViewPosition);
               float fres = pow(1.0 - saturate(dot(normalize(normal), viewDir)), 3.0);
               totalEmissiveRadiance += vec3(1.0, 0.93, 0.82)
                 * fres * (0.10 + uFurDark * 0.10) * vFur;
             }`,
          );
      };
      mat.customProgramCacheKey = () => "character-fur-shell";
      const shell = new THREE.Mesh(shellGeo, mat);
      shell.position.copy(source.position);
      shell.quaternion.copy(source.quaternion);
      shell.scale.copy(source.scale);
      shell.castShadow = false;
      shell.receiveShadow = false;
      shell.frustumCulled = false;
      shell.userData.furShell = s;
      source.parent?.add(shell);
      this.furMeshes.push(shell);
    }
  }

  /**
   * Adaptive quality sheds fur shells first (evenly spaced, outermost
   * kept so the silhouette length survives): the count comes from
   * the governor plan — 12 on a real GPU down to none at the
   * lightweight tier.
   */
  private applyFurVisibility() {
    const want = this.perfPlan?.furShells ?? 12;
    const total = this.furMeshes.length;
    if (total === 0) return;
    if (want <= 0) {
      this.furMeshes.forEach((shell) => {
        shell.visible = false;
      });
      return;
    }
    const chosen = new Set<number>();
    for (let i = 0; i < want; i++) {
      chosen.add(Math.round((i * (total - 1)) / Math.max(want - 1, 1)));
    }
    this.furMeshes.forEach((shell, i) => {
      shell.visible = chosen.has(i);
    });
  }

  // ---------- collision: circle body vs AABB / circle furniture ----------
  private resolveCollisions() {
    let impact = 0;
    for (let iter = 0; iter < 3; iter++) {
      // room walls
      const walls: Array<[number, number, number]> = [
        [BOUNDS.x0 + CHAR_RADIUS - this.pos.x, 1, 0],
        [this.pos.x - (BOUNDS.x1 - CHAR_RADIUS), -1, 0],
        [BOUNDS.z0 + CHAR_RADIUS - this.pos.y, 0, 1],
        [this.pos.y - (BOUNDS.z1 - CHAR_RADIUS), 0, -1],
      ];
      for (const [pen, nx, nz] of walls) {
        if (pen > 0) {
          this.pos.x += nx * pen;
          this.pos.y += nz * pen;
          impact = Math.max(impact, this.slideVelocity(nx, nz));
        }
      }
      for (const c of COLLIDERS) {
        if (c.kind === "circle") {
          const dx = this.pos.x - c.x;
          const dz = this.pos.y - c.z;
          const rr = c.r + CHAR_RADIUS;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr) {
            const d = Math.sqrt(d2) || 0.0001;
            const nx = d2 > 1e-8 ? dx / d : 1;
            const nz = d2 > 1e-8 ? dz / d : 0;
            this.pos.x = c.x + nx * rr;
            this.pos.y = c.z + nz * rr;
            impact = Math.max(impact, this.slideVelocity(nx, nz));
          }
        } else {
          const cx = clamp(this.pos.x, c.x0, c.x1);
          const cz = clamp(this.pos.y, c.z0, c.z1);
          const dx = this.pos.x - cx;
          const dz = this.pos.y - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 > 1e-10) {
            if (d2 < CHAR_RADIUS * CHAR_RADIUS) {
              const d = Math.sqrt(d2);
              const nx = dx / d, nz = dz / d;
              this.pos.x = cx + nx * CHAR_RADIUS;
              this.pos.y = cz + nz * CHAR_RADIUS;
              impact = Math.max(impact, this.slideVelocity(nx, nz));
            }
          } else {
            // centre inside the box: leave through the nearest face
            const exits: Array<[number, number, number]> = [
              [this.pos.x - c.x0, -1, 0],
              [c.x1 - this.pos.x, 1, 0],
              [this.pos.y - c.z0, 0, -1],
              [c.z1 - this.pos.y, 0, 1],
            ];
            exits.sort((a, b) => a[0] - b[0]);
            const [depth, nx, nz] = exits[0] as [number, number, number];
            this.pos.x += nx * (depth + CHAR_RADIUS);
            this.pos.y += nz * (depth + CHAR_RADIUS);
            impact = Math.max(impact, this.slideVelocity(nx, nz));
          }
        }
      }
    }
    return impact;
  }

  /** Remove the into-surface velocity component; keep the tangential slide. */
  private slideVelocity(nx: number, nz: number): number {
    const vn = this.vel.x * nx + this.vel.y * nz;
    if (vn < 0) {
      this.vel.x -= vn * nx;
      this.vel.y -= vn * nz;
      // a whisper of friction along the surface
      this.vel.multiplyScalar(0.985);
      return -vn;
    }
    return 0;
  }

  private blockedAt(x: number, z: number, clearance = 0.035): boolean {
    const r = CHAR_RADIUS + clearance;
    if (x < BOUNDS.x0 + r || x > BOUNDS.x1 - r || z < BOUNDS.z0 + r || z > BOUNDS.z1 - r) return true;
    for (const c of COLLIDERS) {
      if (c.kind === "circle") {
        if (Math.hypot(x - c.x, z - c.z) < c.r + r) return true;
      } else if (x > c.x0 - r && x < c.x1 + r && z > c.z0 - r && z < c.z1 + r) {
        // rounded corners: distance to the box, not the inflated square
        const cx = clamp(x, c.x0, c.x1);
        const cz = clamp(z, c.z0, c.z1);
        if (Math.hypot(x - cx, z - cz) < r) return true;
      }
    }
    return false;
  }

  /** Swept check: the whole segment must keep the body clear of furniture. */
  private segmentClear(a: THREE.Vector2, b: THREE.Vector2, clearance = 0.035): boolean {
    const steps = Math.max(2, Math.ceil(a.distanceTo(b) / 0.045));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (this.blockedAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, clearance)) return false;
    }
    return true;
  }

  private findPath(to: THREE.Vector2, clearance = 0.035): THREE.Vector2[] {
    const cell = 0.15;
    const cols = Math.floor((BOUNDS.x1 - BOUNDS.x0) / cell) + 1;
    const rows = Math.floor((BOUNDS.z1 - BOUNDS.z0) / cell) + 1;
    const nodeX = (c: number) => BOUNDS.x0 + c * cell;
    const nodeZ = (r: number) => BOUNDS.z0 + r * cell;
    const nearestFree = (p: THREE.Vector2) => {
      let best = -1, bestD = Infinity;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (this.blockedAt(nodeX(c), nodeZ(r), clearance)) continue;
          const d = Math.hypot(nodeX(c) - p.x, nodeZ(r) - p.y);
          if (d < bestD) { bestD = d; best = r * cols + c; }
        }
      }
      return best;
    };
    const start = nearestFree(this.pos);
    const goal = nearestFree(to);
    if (start < 0 || goal < 0 || start === goal) return [];
    const open = new Set<number>([start]);
    const came = new Map<number, number>();
    const gScore = new Map<number, number>([[start, 0]]);
    const hOf = (n: number) =>
      Math.hypot(nodeX(n % cols) - nodeX(goal % cols), nodeZ((n / cols) | 0) - nodeZ((goal / cols) | 0));
    let found = false;
    while (open.size > 0) {
      let cur = -1, curF = Infinity;
      for (const n of open) {
        const f = (gScore.get(n) ?? Infinity) + hOf(n);
        if (f < curF) { curF = f; cur = n; }
      }
      if (cur === goal) { found = true; break; }
      open.delete(cur);
      const cc = cur % cols, cr = (cur / cols) | 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dc === 0 && dr === 0) continue;
          const nc = cc + dc, nr = cr + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          if (this.blockedAt(nodeX(nc), nodeZ(nr), clearance)) continue;
          if (dc !== 0 && dr !== 0 &&
            (this.blockedAt(nodeX(cc + dc), nodeZ(cr), clearance) || this.blockedAt(nodeX(cc), nodeZ(cr + dr), clearance))) continue;
          const n = nr * cols + nc;
          const g = (gScore.get(cur) ?? Infinity) + cell * Math.hypot(dc, dr);
          if (g < (gScore.get(n) ?? Infinity)) {
            gScore.set(n, g);
            came.set(n, cur);
            open.add(n);
          }
        }
      }
    }
    if (!found) return [];
    const nodes: THREE.Vector2[] = [];
    let n: number | undefined = goal;
    while (n !== undefined) {
      nodes.push(new THREE.Vector2(nodeX(n % cols), nodeZ((n / cols) | 0)));
      n = came.get(n);
    }
    nodes.reverse();
    if (!this.blockedAt(to.x, to.y, 0)) nodes.push(to.clone());
    // string-pulling with swept-circle clearance keeps corners smooth
    const smoothed: THREE.Vector2[] = [];
    let anchor = this.pos.clone();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as THREE.Vector2;
      const next = nodes[i + 1];
      if (next && this.segmentClear(anchor, next, clearance)) continue;
      smoothed.push(node);
      anchor = node;
    }
    return smoothed;
  }

  /**
   * Last-resort unstuck: if the character ends up wedged between furniture
   * (chair / cushion / sofa), ghost out along a soft-cost grid path to
   * the nearest open floor, then resume the original goal. Blocked
   * cells cost extra instead of being forbidden, so a way out always
   * exists even from inside a pocket the A* grid cannot represent.
   */
  private startEscape(): boolean {
    const cell = 0.15;
    const cols = Math.floor((BOUNDS.x1 - BOUNDS.x0) / cell) + 1;
    const rows = Math.floor((BOUNDS.z1 - BOUNDS.z0) / cell) + 1;
    const nodeX = (c: number) => BOUNDS.x0 + c * cell;
    const nodeZ = (r: number) => BOUNDS.z0 + r * cell;
    let start = 0, startD = Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const d = Math.hypot(nodeX(c) - this.pos.x, nodeZ(r) - this.pos.y);
        if (d < startD) { startD = d; start = r * cols + c; }
      }
    }
    const dist = new Map<number, number>([[start, 0]]);
    const came = new Map<number, number>();
    const open = new Set<number>([start]);
    let goal = -1;
    while (open.size > 0) {
      let cur = -1, curD = Infinity;
      for (const n of open) {
        const d = dist.get(n) ?? Infinity;
        if (d < curD) { curD = d; cur = n; }
      }
      open.delete(cur);
      const cx = nodeX(cur % cols), cz = nodeZ((cur / cols) | 0);
      // open floor, far enough from the wedge to be a real exit
      if (cur !== start && !this.blockedAt(cx, cz, 0.1) &&
          Math.hypot(cx - this.pos.x, cz - this.pos.y) > 0.45) {
        goal = cur;
        break;
      }
      const cc = cur % cols, cr = (cur / cols) | 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dc === 0 && dr === 0) continue;
          const nc = cc + dc, nr = cr + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const n = nr * cols + nc;
          const stepCost = cell * Math.hypot(dc, dr) *
            (this.blockedAt(nodeX(nc), nodeZ(nr), 0) ? 7 : 1);
          const d = curD + stepCost;
          if (d < (dist.get(n) ?? Infinity)) {
            dist.set(n, d);
            came.set(n, cur);
            open.add(n);
          }
        }
      }
    }
    if (goal < 0) return false;
    const nodes: THREE.Vector2[] = [];
    let n: number | undefined = goal;
    while (n !== undefined && n !== start) {
      nodes.push(new THREE.Vector2(nodeX(n % cols), nodeZ((n / cols) | 0)));
      n = came.get(n);
    }
    nodes.reverse();
    if (nodes.length === 0) return false;
    if (!this.escaping) this.resumeGoal = this.pathGoal;
    this.path = nodes;
    this.pathGoal = nodes[nodes.length - 1] ?? null;
    this.mode = "walk";
    this.modeT = 0;
    this.escaping = true;
    this.ghost = true; // squeeze past the furniture edge, lifted a little
    this.ghostFloorY = Math.max(this.y, 0.16);
    this.stuckT = 0;
    this.stuckCount = 0;
    this.lastProgressPos.copy(this.pos);
    this.vel.multiplyScalar(0.3);
    return true;
  }

  private pickDestination(): THREE.Vector2 | null {
    const spots: Array<[number, number]> = [
      [0.95, -1.25], [-0.15, -1.4], [-1.3, -1.25], [-1.45, 0.25],
      [-0.15, 1.5], [1.35, 0.35], [1.5, -0.65], [0.35, 2.05],
      [-1.55, 2.0], [1.45, -1.35], [-0.6, -1.5], [0.85, 1.3],
    ];
    for (let tries = 0; tries < 16; tries++) {
      let x: number, z: number;
      if (Math.random() < 0.72) {
        const [sx, sz] = pick(spots);
        x = sx + rand(-0.3, 0.3);
        z = sz + rand(-0.26, 0.26);
      } else {
        x = rand(BOUNDS.x0 + 0.5, BOUNDS.x1 - 0.5);
        z = rand(BOUNDS.z0 + 0.5, BOUNDS.z1 - 0.4);
      }
      if (this.blockedAt(x, z)) continue;
      if (Math.hypot(x - this.pos.x, z - this.pos.y) < 1.05) continue;
      return new THREE.Vector2(x, z);
    }
    return null;
  }

  // ---------- public API ----------
  /**
   * While the talk bar is up, keep the desk legs' bottom edge at
   * `screenY` (fraction of screen height from the top — the bar's
   * top edge): frame() projects the anchor and derives the lift
   * from where it would sit at rest, so the room rises only by
   * the overlap, not by a share of the keyboard's height. Pass
   * null for the resting framing. Both directions are damped in
   * frame() at the same pace: clearing the anchor (chat closed)
   * only retargets the lift to 0, so the pill disappears at once
   * while the room itself settles back down slowly, as it did
   * before. The desk fade and floor stretch follow the returning
   * lift (liftReturnFrom / floorReturnScreenY) so nothing pops
   * at the moment of closing; reopening mid-return just retargets
   * the lift back up from wherever it had eased to.
   */
  setAnchorScreenY(screenY: number | null) {
    if (screenY !== null) this.noteInteraction();
    if (screenY === null) {
      if (this.anchorScreenY !== null && this.liftCurrent > 0.002) {
        this.liftReturnFrom = this.liftCurrent;
      }
      this.anchorScreenY = null;
    } else {
      this.anchorScreenY = clamp(screenY, 0, 1);
      this.liftReturnFrom = 0;
      this.floorReturnScreenY = null;
    }
  }

  /**
   * While the talk bar is up, the floor stretch in placeCamera()
   * targets `screenY` (fraction from the top — the bar's bottom
   * edge) instead of the canvas foot. Pass null for resting
   * framing; on close the last value is kept while the lift
   * returns, so the stretch retracts with the room's motion.
   */
  setFloorScreenY(screenY: number | null) {
    if (screenY === null) {
      if (this.floorScreenY !== null && this.liftCurrent > 0.002) {
        this.floorReturnScreenY = this.floorScreenY;
      }
      this.floorScreenY = null;
    } else {
      this.floorScreenY = clamp(screenY, 0, 1);
      this.floorReturnScreenY = null;
    }
  }

  /** True while the room is easing back down after a close. */
  private liftReturning(): boolean {
    return this.liftReturnFrom > 0 && this.liftCurrent > 0.002;
  }

  /** Current camera lift (diagnostics only; calculation unchanged). */
  getLiftCurrent(): number {
    return this.liftCurrent;
  }

  private applyViewOffset() {
    // negative offsetY nudges the room down (resting framing); the
    // keyboard lift adds positive offset to raise it back up
    this.camera.setViewOffset(
      this.viewW,
      this.viewH,
      0,
      (-this.baseUpShift + this.liftCurrent) * this.viewH,
      this.viewW,
      this.viewH,
    );
    this.camera.updateProjectionMatrix();
    this.liftApplied = this.liftCurrent;
  }

  setWeather(w: WeatherKind) {
    this.weather = w;
    this.rain.visible = w === "rain" || w === "thunder";
    this.snow.visible = w === "snow";
    this.fogPlaneMat.opacity = w === "fog" ? 0.58 : w === "cloudy" ? 0.3 : 0.16;
    this.rainGlassMat.opacity = w === "rain" || w === "thunder" ? 0.85 : 0;
    this.cloudMat.opacity = w === "cloudy" || w === "rain" || w === "thunder" ? 0.86 : 0.62;
    this.cloudMat.color.set(w === "rain" || w === "thunder" ? 0x9fb4c8 : 0xffffff);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = w === "fog" ? 9 : 15;
      this.scene.fog.far = w === "fog" ? 22 : 36;
    }
    this.applyTime(new Date());
  }

  applyTime(date: Date) {
    const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
    this.hourFloat = hour; // drives the work / break / sleep rhythm
    let a = STOPS[0] as LightStop, b = STOPS[STOPS.length - 1] as LightStop;
    for (let i = 0; i < STOPS.length - 1; i++) {
      const s0 = STOPS[i] as LightStop, s1 = STOPS[i + 1] as LightStop;
      if (hour >= s0.h && hour <= s1.h) { a = s0; b = s1; break; }
    }
    const tRaw = b.h === a.h ? 0 : (hour - a.h) / (b.h - a.h);
    const t = tRaw * tRaw * (3 - 2 * tRaw);
    const mixC = (x: number, y: number) => new THREE.Color(x).lerp(new THREE.Color(y), t);
    const mixN = (x: number, y: number) => x + (y - x) * t;

    const overcast = this.weather === "cloudy" || this.weather === "fog" ? 0.55
      : this.weather === "rain" || this.weather === "thunder" ? 0.45
      : this.weather === "snow" ? 0.75 : 1;

    (this.skyMat.uniforms.top as { value: THREE.Color }).value.copy(mixC(a.skyTop, b.skyTop));
    (this.skyMat.uniforms.bottom as { value: THREE.Color }).value.copy(mixC(a.skyBot, b.skyBot));
    (this.skyMat.uniforms.glowColor as { value: THREE.Color }).value.copy(mixC(a.sun, b.sun));
    (this.seaMat.uniforms.deep as { value: THREE.Color }).value.copy(mixC(a.sea, b.sea));
    (this.seaMat.uniforms.hi as { value: THREE.Color }).value.copy(mixC(a.seaHi, b.seaHi));
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.color.copy(mixC(a.fog, b.fog));
    this.scene.background = mixC(a.fog, b.fog);
    this.renderer.setClearColor(topSkyColorAt(date), 1);
    this.hemi.color.copy(mixC(a.hemiSky, b.hemiSky));
    this.hemi.groundColor.copy(mixC(a.hemiGround, b.hemiGround));
    this.hemi.intensity = mixN(a.hemiI, b.hemiI) * (0.75 + overcast * 0.25);
    this.sun.color.copy(mixC(a.sun, b.sun));
    this.sun.intensity = mixN(a.sunI, b.sunI) * overcast;
    this.fill.intensity = 0.34 + mixN(a.dark, b.dark) * 0.2;
    this.starMat.opacity = mixN(a.starO, b.starO) *
      (this.weather === "rain" || this.weather === "cloudy" || this.weather === "thunder" ? 0.12 : 1);
    this.shaftMat.opacity = mixN(a.shaftO, b.shaftO) * overcast * 0.55;
    this.dark = mixN(a.dark, b.dark);
    this.scene.environmentIntensity = 0.27 - this.dark * 0.13;
    if (this.screenMat) this.screenMat.emissiveIntensity = 0.35 + this.dark * 0.55;
    this.applyCharTint();

    // sun/moon travels across the window with the hour
    const isDay = hour >= 5.5 && hour <= 19;
    const tt = isDay
      ? clamp((hour - 5.5) / 13.5, 0, 1)
      : hour < 5.5 ? (hour + 5) / 10.5 : clamp((hour - 19) / 10.5, 0, 1);
    this.sun.position.set(-5 + tt * 9.5, 2.4 + Math.sin(tt * Math.PI) * 5, -7);
    (this.skyMat.uniforms.glowPos as { value: THREE.Vector2 }).value.set(
      0.28 + tt * 0.44, 0.42 + Math.sin(tt * Math.PI) * 0.34,
    );
    (this.skyMat.uniforms.glowI as { value: number }).value =
      (isDay ? 0.5 : 0.42) * overcast;
    (this.seaMat.uniforms.glitterX as { value: number }).value = 0.3 + tt * 0.4;
    (this.seaMat.uniforms.glitterI as { value: number }).value = overcast;
    this.updateLamp(0);
  }

  private updateLamp(time: number) {
    const flicker = 1 + Math.sin(time * 13.7) * 0.018 + Math.sin(time * 5.3) * 0.022;
    const { bed, sofa, floor, main } = this.lampLevels;
    // sofa circuit: the tappable sphere lamp (shade + point light)
    // and the arc lamp over the sofa
    this.lampLight.intensity = (0.8 + this.dark * 3.0) * flicker * sofa;
    this.lampShadeMat.emissiveIntensity =
      0.02 + (0.55 + this.dark * 1.45 - 0.02) * sofa;
    this.lampGlowMat.opacity = (0.24 + this.dark * 0.5) * sofa;
    // bed circuit: mushroom lamp by the bed + west sconce
    this.bedLight.intensity = (0.5 + this.dark * 2.2) * flicker * bed;
    // floor circuit: the drum-shade floor lamp by the sofa
    this.floorLight.intensity = (0.65 + this.dark * 2.6) * flicker * floor;
    // main circuit: pendant and the decorative warm lamps
    this.mainLight.intensity = (0.7 + this.dark * 2.6) * flicker * main;
    for (const circuit of ["bed", "sofa", "floor", "main"] as const) {
      const level = this.lampLevels[circuit];
      this.circuitGlowMats[circuit].opacity =
        (0.18 + this.dark * 0.38) * level;
      for (const mesh of this.circuitMeshes[circuit]) {
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.emissiveIntensity = 0.02 + (0.75 + this.dark * 0.9 - 0.02) * level;
          }
        }
      }
    }
  }

  /** Ease lamp levels toward their targets (called per frame). */
  private easeLampLevels(frameDt: number) {
    for (const circuit of ["bed", "sofa", "floor", "main"] as const) {
      const target = this.lights[circuit] ? 1 : 0;
      const current = this.lampLevels[circuit];
      if (current === target) continue;
      // lambda 6: ~63% in 170ms, ~95% in 500ms — a lamp fade,
      // not a one-frame flip; reduced motion snaps instead
      const next = this.reduced
        ? target
        : damp(current, target, 6, frameDt);
      this.lampLevels[circuit] =
        Math.abs(next - target) < 0.001 ? target : next;
    }
  }

  /**
   * Hold adaptive-quality tier changes while a window is open
   * or a light job runs (App drives this imperatively).
   */
  setQualityHold(held: boolean) {
    this.qualityHeld = held;
    this.governor?.resetSlowEvidence();
    if (!held) {
      // Releasing the hold (light job finished / window closed)
      // must not let a tier step land right at that moment:
      // the buffer realloc flash then reads as the whole
      // screen reloading after the operation. Require a fresh
      // sustained slow stretch well after the release.
      this.qualityHoldUntil = Math.max(
        this.qualityHoldUntil,
        performance.now() + 4000,
      );
    }
  }

  /** Switch the room's four light circuits (light window / sync). */
  setLights(lights: RoomLights) {
    if (
      this.lights.bed === lights.bed &&
      this.lights.sofa === lights.sofa &&
      this.lights.floor === lights.floor &&
      this.lights.main === lights.main
    ) {
      return;
    }
    this.lights = { ...lights };
    this.noteInteraction();
    // only the target moves here; frame() eases the levels.
    // Hold quality changes through the fade as well.
    this.qualityHoldUntil = performance.now() + 900;
    this.governor?.resetSlowEvidence();
    this.renderOnce();
  }

  poke() {
    this.noteInteraction();
    this.action = "poke";
    this.actionT = 0;
    if (this.mode === "seated" || this.mode === "mount") {
      // seated wiggle instead of a hop; sleeping the character just mumbles
      this.squashVel -= 1.2;
      if (this.seatKind === "bedSleep") this.say(INTERACTION_LINES.pokeSleep);
      else if (this.seatKind === "bedLie") this.say(INTERACTION_LINES.pokeLie);
    } else if (this.grounded) {
      this.vy = Math.max(this.vy, this.reduced ? 1.5 : 2.35);
      this.squashVel -= 1.6;
    }
    this.burstAt(this.headPoint(), 0xfff0c0, 14, 1);
  }
  pet() {
    this.noteInteraction();
    this.action = "pet";
    this.actionT = 0;
    this.squashVel -= 2.2;
    this.burstAt(this.headPoint(), 0xf4b8c8, 12, 0.8);
  }
  dance() {
    this.noteInteraction();
    if (this.mode === "seated" || this.mode === "mount") {
      // hop down first, then dance on the floor
      this.pendingDance = true;
      this.startDismount();
      return;
    }
    this.action = "dance";
    this.actionT = 0;
    this.danceHopT = 0;
    if (this.grounded) this.vy = Math.max(this.vy, 2.1);
    this.burstAt(this.headPoint(), 0xd8ecff, 22, 1.2);
  }
  wigglePlant() {
    this.noteInteraction();
    this.plantWiggle = 1;
    this.burstAt(new THREE.Vector3(-2.85, 1.25, -1.88), 0xb5d2ba, 10, 0.7);
  }

  private headPoint() {
    const sleep =
      this.poseSeatKind === "bedSleep" || this.poseSeatKind === "bedLie"
        ? this.seatBlend
        : 0;
    const back = sleep * 0.82;
    return new THREE.Vector3(
      this.pos.x - Math.sin(this.heading) * back,
      this.y + this.charH * (1 - this.seatBlend * 0.16 - sleep * 0.42) + 0.1,
      this.pos.y - Math.cos(this.heading) * back,
    );
  }

  burstAt(point: THREE.Vector3, color: number, count: number, power = 1) {
    const c = new THREE.Color(color);
    const n = this.reduced ? Math.ceil(count / 2) : count;
    for (let k = 0; k < n; k++) {
      const i = this.burstHead;
      this.burstHead = (this.burstHead + 1) % this.burstLife.length;
      this.burstPos.set(
        [point.x + rand(-0.06, 0.06), point.y + rand(-0.06, 0.06), point.z + rand(-0.06, 0.06)],
        i * 3,
      );
      const a = rand(0, Math.PI * 2), sp = rand(0.25, 0.95) * power;
      this.burstVel.set([Math.cos(a) * sp, rand(0.5, 1.25) * power, Math.sin(a) * sp * 0.6], i * 3);
      const tint = rand(0.75, 1.15);
      this.burstCol.set([c.r * tint, c.g * tint, c.b * tint], i * 3);
      this.burstLife[i] = 0;
      this.burstMax[i] = rand(0.8, 1.5);
    }
  }

  /** True when the object is actually on screen (not faded out by the
   *  dollhouse cutaway), so taps never hit invisible furniture. */
  private pickableVisible(obj: THREE.Object3D): boolean {
    let node: THREE.Object3D | null = obj;
    while (node) {
      if (!node.visible) return false;
      const entry = this.wallGroups.find((e) => e.group === node);
      if (entry && (entry.lastOpacity ?? 1) < 0.35) return false;
      node = node.parent;
    }
    return true;
  }

  /** Raycast a tap (NDC coords). Returns what was hit. Pure picking:
   *  no side effects, so pointer-down grab checks can reuse it. */
  tapAt(ndcX: number, ndcY: number): TapResult {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = this.raycaster
      .intersectObjects(
        [...this.charMeshes, ...this.lampMeshes, ...this.floorLampMeshes, ...this.plantMeshes, ...this.pickMeshes],
        false,
      )
      .filter((h) => this.pickableVisible(h.object));
    const first = hits[0];
    // generous screen-space grab radius around the character (fur shells are
    // not raycast), but never steal a tap that clearly landed on a
    // seat/lamp/plant or on floor well in front of them
    const hp = this.headPoint();
    const headCentre = new THREE.Vector3(hp.x, hp.y - 0.45, hp.z);
    const p = headCentre.clone().project(this.camera);
    const screenDist = Math.hypot(p.x - ndcX, (p.y - ndcY) * 1.2);
    const firstIsSpecial =
      first !== undefined &&
      (this.lampMeshes.includes(first.object) ||
        this.floorLampMeshes.includes(first.object) ||
        this.plantMeshes.includes(first.object) ||
        this.seatTagOf(first.object) !== null);
    if (
      screenDist < 0.3 &&
      !firstIsSpecial &&
      this.raycaster.ray.distanceToPoint(headCentre) <= (first?.distance ?? Infinity) + 0.35
    ) {
      return { kind: "character" };
    }
    if (first) {
      if (this.charMeshes.includes(first.object)) return { kind: "character" };
      if (this.lampMeshes.includes(first.object)) return { kind: "lamp", circuit: "sofa" };
      if (this.floorLampMeshes.includes(first.object)) return { kind: "lamp", circuit: "floor" };
      if (this.plantMeshes.includes(first.object)) return { kind: "plant" };
      const tag = this.seatTagOf(first.object);
      if (tag) {
        const seat: SeatKind =
          tag === "bed"
            ? activityForHour(this.hourFloat) === "sleep"
              ? "bedSleep"
              : this.seatKind === "bedSit"
                ? "bedLie" // already on the bed: tap again to flop down
                : this.seatKind === "bedLie"
                  ? "bedSit" // …and again to sit back up
                  : this.lastBedChoice === "bedSit"
                    ? "bedLie"
                    : "bedSit"
            : tag;
        return {
          kind: "seat", seat,
          object: first.object as THREE.Mesh, hitY: first.point.y,
        };
      }
      // floor, rug, table top, low furniture: walk to that spot
      // (pathfinding stops at the nearest standable point)
      if (first.point.y <= 0.85) {
        return {
          kind: "floor",
          point: new THREE.Vector2(first.point.x, first.point.z),
          object: first.object as THREE.Mesh, hitY: first.point.y,
        };
      }
      return { kind: "room" };
    }
    const lp = new THREE.Vector3(2.38, 0.95, -1.95).project(this.camera);
    if (Math.hypot(lp.x - ndcX, (lp.y - ndcY) * 1.2) < 0.2) return { kind: "lamp", circuit: "sofa" };
    // missed every mesh (foreground deck / plinth edge): a floor-plane
    // point inside the room footprint still counts as a walk target;
    // sky/window taps land far beyond the north wall and do not
    const fp = this.floorHit(ndcX, ndcY);
    if (fp && fp.x >= -3.7 && fp.x <= 3.7 && fp.y >= -2.7 && fp.y <= 3.4) {
      return { kind: "floor", point: fp };
    }
    return { kind: "room" };
  }

  private seatTagOf(obj: THREE.Object3D): SeatKind | "bed" | null {
    let node: THREE.Object3D | null = obj;
    while (node) {
      const tag = node.userData.tapSeat as SeatKind | "bed" | undefined;
      if (tag) return tag;
      node = node.parent;
    }
    return null;
  }

  /**
   * True when a "floor" tap actually landed on an object (glass
   * table, bookshelf, things on the table…): that object gets the
   * glow mark. Plain floor/rug/plinth taps, skirting-height hits and
   * architecture-scale meshes (walls, window sill) keep the ground
   * ring at the walk target instead.
   */
  private isMarkableObject(result: TapResult): boolean {
    const obj = result.object;
    if (!obj || obj.userData.floorSurface) return false;
    if ((result.hitY ?? 0) <= 0.12) return false;
    const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
    return size.x <= 2.2 && size.y <= 2.2 && size.z <= 2.2;
  }

  /**
   * The primary move: tap a floor spot and the character walks there along an
   * A* path around the furniture; tap a chair/sofa/bed/cushion and
   * they walk over and sit (or lie down, on the bed at night).
   * Tapped furniture/objects glow themselves until arrival; only a
   * plain floor tap shows the ring on the ground. Character/lamp/
   * plant taps keep their own interactions and are reported back
   * for the UI to handle.
   */
  commandTap(ndcX: number, ndcY: number): TapResult {
    this.noteInteraction();
    const result = this.tapAt(ndcX, ndcY);
    if (result.kind === "seat" && result.seat) {
      if (result.seat === "bedSit" || result.seat === "bedLie") {
        this.lastBedChoice = result.seat;
      }
      const seat = SEATS[result.seat];
      this.burstAt(new THREE.Vector3(seat.pos[0], seat.rootY + 0.55, seat.pos[1]), 0xfff0c0, 10, 0.8);
      result.moved = this.executeUserGoal({ kind: "seat", seat: result.seat });
    } else if (result.kind === "floor" && result.point) {
      result.moved = this.executeUserGoal({
        kind: "floor",
        point: result.point,
        mark:
          this.isMarkableObject(result) && result.object
            ? [result.object]
            : undefined,
      });
    } else if (result.kind === "room") {
      const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.4);
      const hitP = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(plane, hitP)) {
        hitP.x = clamp(hitP.x, -3, 3);
        hitP.y = clamp(hitP.y, 0.2, 3.4);
        this.burstAt(hitP, 0xfff0c0, 8, 0.7);
      }
    }
    return result;
  }

  /** Run a tap command now, or queue it behind a seat transition. */
  private executeUserGoal(goal: UserGoal): boolean {
    this.action = "none";
    this.pendingSpot = null; // the user's command replaces the patrol stop
    this.atSpot = null;
    this.escaping = false;
    this.resumeGoal = null;
    this.stuckCount = 0;
    this.pendingDance = false;
    // the user's chosen spot/seat wins over the daily rhythm for a
    // while — but not for long: the character keeps roaming on their own
    this.userHoldUntil = this.elapsed + 40;
    if (this.mode === "seated") {
      if (goal.kind === "seat" && goal.seat === this.seatKind) {
        this.hideMarker();
        return true; // already there
      }
      // sit <-> flop on the bed happens in place, no trip to the floor
      const onBed = this.seatKind === "bedSit" || this.seatKind === "bedLie";
      if (
        onBed && goal.kind === "seat" &&
        (goal.seat === "bedSit" || goal.seat === "bedLie")
      ) {
        this.hideMarker();
        this.startMount(goal.seat);
        return true;
      }
      this.userGoal = goal;
      this.showGoalMarker(goal);
      this.startDismount();
      return true;
    }
    if (this.mode === "mount" || this.mode === "dismount") {
      this.userGoal = goal;
      this.showGoalMarker(goal);
      return true;
    }
    if (this.mode === "grabbed") this.cancelGrab();
    if (this.mode === "slide") this.vel.multiplyScalar(0.15);
    this.userGoal = null;
    if (goal.kind === "seat") {
      const ok = this.goSeat(goal.seat);
      // goSeat mounts immediately when already at the approach point:
      // that is arrival, so no mark (it would otherwise glow on
      // under the seated the character until the timeout)
      if (ok && this.mode === "walk") this.showGoalMarker(goal);
      else if (ok) this.hideMarker();
      else {
        this.hideMarker();
        this.userHoldUntil = this.elapsed + 15;
      }
      return ok;
    }
    const point = new THREE.Vector2(
      clamp(goal.point.x, BOUNDS.x0 + CHAR_RADIUS, BOUNDS.x1 - CHAR_RADIUS),
      clamp(goal.point.y, BOUNDS.z0 + CHAR_RADIUS, BOUNDS.z1 - CHAR_RADIUS),
    );
    this.pendingSeat = null;
    const path = this.findPath(point);
    if (path.length > 0) {
      this.path = path;
      this.pathGoal = point;
      this.mode = "walk";
      this.modeT = 0;
      this.stuckT = 0;
      this.stuckCount = 0;
      this.lastProgressPos.copy(this.pos);
      // tapped object glows; plain floor tap gets the ground ring
      if (goal.mark?.length) this.showObjectMark(goal.mark);
      else this.showMarker(point.x, point.y);
      this.burstAt(new THREE.Vector3(point.x, groundHeightAt(point.x, point.y) + 0.12, point.y), 0xd8ecff, 8, 0.6);
      return true;
    }
    if (this.pos.distanceTo(point) < 0.4) {
      this.mode = "idle";
      this.modeT = 0;
      this.idleDur = rand(3, 5);
      if (goal.mark?.length) this.showObjectMark(goal.mark);
      else this.showMarker(point.x, point.y);
      this.markerUntil = this.elapsed + 1.2;
      return true; // already standing there
    }
    this.hideMarker();
    this.userHoldUntil = this.elapsed + 15;
    return false;
  }

  /**
   * Show where a tap command is headed: the tapped furniture/object
   * itself glows (cushion, sofa, bed, chair, table…), and only a
   * plain floor tap puts the ring on the ground. The mark stays
   * until arrival — hideMarker on arrival/cancel removes it.
   */
  private showGoalMarker(goal: UserGoal) {
    if (goal.kind === "floor") {
      if (goal.mark?.length) {
        this.showObjectMark(goal.mark);
      } else {
        this.showMarker(
          clamp(goal.point.x, BOUNDS.x0 + CHAR_RADIUS, BOUNDS.x1 - CHAR_RADIUS),
          clamp(goal.point.y, BOUNDS.z0 + CHAR_RADIUS, BOUNDS.z1 - CHAR_RADIUS),
        );
      }
      return;
    }
    const meshes =
      goal.seat === "sofa" ? this.seatMarkMeshes.sofa
      : goal.seat === "desk" ? this.seatMarkMeshes.desk
      : goal.seat === "cushion" ? this.seatMarkMeshes.cushion
      : this.seatMarkMeshes.bed; // bedSit / bedLie / bedSleep
    if (meshes.length > 0) {
      this.showObjectMark(meshes);
    } else {
      const seat = SEATS[goal.seat];
      this.showMarker(seat.approach[0], seat.approach[1]);
    }
  }

  /** After a mount/dismount finishes, run any queued tap command. */
  private runQueuedUserGoal() {
    const goal = this.userGoal;
    if (!goal) return;
    this.userGoal = null;
    this.executeUserGoal(goal);
  }

  // ---------- push-drag, grab & throw ----------
  /**
   * Returns true when the pointer landed on the character. Slow dragging pushes
   * them along the floor to wherever the user wants; a fast release
   * throws. Grabbing a seated the character keeps them seated until pulled.
   */
  beginGrab(ndcX: number, ndcY: number): boolean {
    this.noteInteraction();
    if (this.mode === "mount" || this.mode === "dismount") return false;
    if (this.tapAt(ndcX, ndcY).kind !== "character") return false;
    this.preGrabSeat = this.mode === "seated" ? this.seatKind : null;
    this.escaping = false;
    this.resumeGoal = null;
    this.stuckCount = 0;
    this.mode = "grabbed";
    this.path = [];
    this.pathGoal = null;
    this.pendingSeat = null;
    this.pendingSpot = null; // atSpot survives a pet; endGrab clears it if moved
    this.userGoal = null;
    this.hideMarker();
    this.grabTarget.copy(this.pos);
    this.grabOffset.set(0, 0);
    const hit = this.floorHit(ndcX, ndcY);
    if (hit) this.grabOffset.copy(this.pos).sub(hit);
    return true;
  }

  private floorHit(ndcX: number, ndcY: number): THREE.Vector2 | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(floor, hit)) return null;
    return new THREE.Vector2(hit.x, hit.z);
  }

  dragCharacter(ndcX: number, ndcY: number) {
    this.noteInteraction();
    if (this.mode !== "grabbed") return;
    const hit = this.floorHit(ndcX, ndcY);
    if (hit) {
      const target = hit.add(this.grabOffset);
      this.grabTarget.set(
        clamp(target.x, BOUNDS.x0 + CHAR_RADIUS, BOUNDS.x1 - CHAR_RADIUS),
        clamp(target.y, BOUNDS.z0 + CHAR_RADIUS, BOUNDS.z1 - CHAR_RADIUS),
      );
    }
  }

  /**
   * Release the push/grab; returns release speed so the UI can react.
   * Fast release throws (slide); gentle release leaves the character where the
   * user put them — including onto a chair/sofa/bed if dropped there —
   * and the daily rhythm waits a while before moving them again.
   */
  endGrab(): number {
    this.noteInteraction();
    if (this.mode !== "grabbed") return 0;
    if (this.atSpot && this.pos.distanceTo(this.atSpotPos) > 0.45) {
      this.atSpot = null; // pulled away from the patrol spot
    }
    const speed = this.vel.length();
    const wasSeated = this.preGrabSeat !== null && this.seatKind === this.preGrabSeat;
    this.preGrabSeat = null;
    this.modeT = 0;
    if (wasSeated && speed <= 2.0) {
      this.mode = "seated";
      this.userHoldUntil = this.elapsed + 30;
      return speed;
    }
    if (speed > 2.0) {
      this.mode = "slide";
      this.userHoldUntil = this.elapsed + 25;
      this.burstAt(this.headPoint(), 0xd8ecff, 12, 0.9);
      return speed;
    }
    // dropped on furniture? sit/lie there
    const dropSeats: SeatKind[] =
      activityForHour(this.hourFloat) === "sleep"
        ? ["desk", "sofa", "bedSleep", "cushion"]
        : ["desk", "sofa", "bedSit", "bedLie", "cushion"];
    let nearest: SeatKind | null = null;
    let nearestDist = 0.85;
    for (const kind of dropSeats) {
      const seat = SEATS[kind];
      const d = this.grabTarget.distanceTo(new THREE.Vector2(seat.pos[0], seat.pos[1]));
      if (d < nearestDist) { nearestDist = d; nearest = kind; }
    }
    if (nearest) {
      this.userHoldUntil = this.elapsed + 40;
      this.startMount(nearest);
      return speed;
    }
    this.mode = "idle";
    this.idle = pick(IDLE_STATES);
    this.idleDur = rand(2.4, 4.2);
    this.userHoldUntil = this.elapsed + 25;
    return speed;
  }

  cancelGrab() {
    if (this.mode !== "grabbed") return;
    if (this.atSpot && this.pos.distanceTo(this.atSpotPos) > 0.45) {
      this.atSpot = null;
    }
    // long-press pet / tap: a seated the character stays seated
    if (this.preGrabSeat && this.seatKind === this.preGrabSeat) {
      this.mode = "seated";
    } else {
      this.mode = "idle";
    }
    this.preGrabSeat = null;
    this.modeT = 0;
    this.vel.multiplyScalar(0.25);
  }

  /** Mark user interaction: raises the lightweight tier's fps
   *  cap from idleFps to targetFps for a few seconds. */
  private noteInteraction() {
    this.lastInteractionAt = performance.now();
  }

  setDrag(dxPx: number, dyPx: number, active: boolean) {
    if (active) this.noteInteraction();
    if (active && !this.dragging) {
      this.dragBaseAz = this.camAzTarget;
      this.dragBaseEl = this.camElTarget;
    }
    this.dragging = active;
    if (active) {
      // full 360° orbit; the azimuth stays where the drag leaves it so
      // every side of the room (and of the character) can be inspected
      this.camAzTarget = this.dragBaseAz + dxPx * 0.0052;
      this.camElTarget = clamp(this.dragBaseEl - dyPx * 0.0022, -0.06, 0.42);
    }
  }

  /**
   * Render cap for this tick. Only the lightweight tier splits
   * idle/active: no recent interaction, no drag/grab/action, and
   * no keyboard lift in flight means the idle cap (~5fps,
   * still-image-like); anything else gets the active cap so
   * input stays responsive. Every other tier always uses its
   * targetFps (idleFps equals it there).
   */
  private effectiveTargetFps(now: number): number {
    const plan = this.perfPlan;
    if (!plan) return 60;
    if (plan.idleFps >= plan.targetFps) return plan.targetFps;
    const active =
      this.dragging ||
      this.mode === "grabbed" ||
      this.mode === "slide" ||
      this.mode === "mount" ||
      this.mode === "dismount" ||
      this.action !== "none" ||
      this.anchorScreenY !== null ||
      this.liftReturning() ||
      now - this.lastInteractionAt < 3000;
    return active ? plan.targetFps : plan.idleFps;
  }

  // ---------- loop: fixed-step physics + interpolated render ----------
  start() {
    if (this.running || this.contextLost || this.destroyed) return;
    this.running = true;
    this.lastT = performance.now();
    const loop = (t: number) => {
      if (!this.running) return;
      // Cap rendering at the governor plan's target fps (60 on a
      // normal GPU, less when stepped down): on 120Hz displays rAF
      // otherwise renders this full-screen scene twice as often as
      // it can be seen, doubling GPU/memory pressure for no visible
      // gain — the kind of sustained load that gets a webview
      // reloaded under memory pressure. At low tiers the cap also
      // leaves main-thread gaps between frames for input and audit
      // probes. The 1ms epsilon keeps a 60Hz display at 60fps
      // instead of halving it. Physics interpolation already
      // handles the variable frame dt.
      const targetFps = this.effectiveTargetFps(t);
      this.effectiveFps = targetFps;
      if (t - this.lastT < 1000 / targetFps - 1) {
        this.raf = requestAnimationFrame(loop);
        return;
      }
      // clamp long frames (tab switch, GC) so physics never
      // lurches; the lightweight tier's idle frames are ~200ms
      // apart by design, so its clamp keeps simulation time real
      // (the character patrols at normal speed, repainted rarely)
      const rawDt = (t - this.lastT) / 1000;
      const frameDt = clamp(
        rawDt,
        0,
        (this.perfPlan?.decorAnimation ?? true) ? 0.1 : 0.25,
      );
      this.lastT = t;
      this.noteFrameInterval(rawDt * 1000);
      try {
        this.frame(frameDt);
        this.renderer.render(this.scene, this.camera);
        diagNotePerfFirstFrame(performance.now());
      } catch {
        // keep the loop alive; a single bad frame must not freeze the room
      } finally {
        this.raf = requestAnimationFrame(loop);
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private syncRunning() {
    if (this.visible && !document.hidden && !this.contextLost) this.start();
    else this.stop();
  }

  renderOnce() {
    if (!this.running && !this.contextLost && !this.destroyed) {
      this.frame(FIXED_DT);
      this.renderer.render(this.scene, this.camera);
      diagNotePerfFirstFrame(performance.now());
    }
  }

  /**
   * Release everything this scene owns, exactly once: observers,
   * listeners, the render loop, and every geometry / material /
   * texture reachable from the scene graph (shared resources are
   * collected into sets first, so a texture or material used by
   * many meshes is disposed once, not per mesh), shadow render
   * targets, the PMREM generator and its env texture, and the
   * renderer itself including its GL context — browsers cap live
   * contexts, so destroy/recreate cycles (remount, audit reload)
   * must not accumulate contexts or leave a second loop running.
   * Idempotent: a second destroy, or start/renderOnce after
   * destroy, is a no-op.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.charDisposed = true;
    this.stop();
    document.removeEventListener("visibilitychange", this.onVis);
    this.renderer.domElement.removeEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    this.renderer.domElement.removeEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.interObs?.disconnect();
    this.interObs = null;
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const textureKeys = [
      "map",
      "alphaMap",
      "aoMap",
      "bumpMap",
      "displacementMap",
      "emissiveMap",
      "envMap",
      "lightMap",
      "metalnessMap",
      "normalMap",
      "roughnessMap",
    ] as const;
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const m = mesh.material as
        | THREE.Material
        | THREE.Material[]
        | undefined;
      const list = Array.isArray(m) ? m : m ? [m] : [];
      for (const material of list) {
        if (materials.has(material)) continue;
        materials.add(material);
        const record = material as unknown as Record<string, unknown>;
        for (const key of textureKeys) {
          const tex = record[key];
          if (tex instanceof THREE.Texture) textures.add(tex);
        }
        const uniforms = (
          material as THREE.ShaderMaterial
        ).uniforms as Record<string, { value?: unknown }> | undefined;
        if (uniforms) {
          for (const uniform of Object.values(uniforms)) {
            if (uniform?.value instanceof THREE.Texture)
              textures.add(uniform.value);
          }
        }
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    this.sprite.dispose();
    if (this.envTex && !textures.has(this.envTex)) this.envTex.dispose();
    this.envTex = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    if (this.sun.shadow.map) {
      this.sun.shadow.map.dispose();
      this.sun.shadow.map = null;
    }
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  private resize() {
    const w = this.container.clientWidth || 360;
    const h = this.container.clientHeight || 450;
    // ResizeObserver also fires for sub-pixel / no-op changes;
    // re-applying the same size reallocates and clears the
    // drawing buffer, flickering the whole room like a reload
    // and churning GPU memory. Only a real size or pixel-ratio
    // change (adaptive quality, rotation, context restore)
    // re-applies.
    const pixelRatio = this.renderer.getPixelRatio();
    if (
      w === this.appliedW &&
      h === this.appliedH &&
      pixelRatio === this.appliedPixelRatio
    ) {
      return;
    }
    this.appliedW = w;
    this.appliedH = h;
    this.appliedPixelRatio = pixelRatio;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Framing is interpolated by the room area's aspect. The camera is
    // pulled well back and raised so the whole room is in view — bed on
    // the west, sofa on the east, rug and window between — instead of
    // the close-up that cropped the furniture at the edges. A tall phone
    // needs the widest lens and the longest distance; a wide desktop
    // comes in a little so the room still fills the width. The room area
    // runs the whole screen — from the top (behind the host's navigation
    // buttons where the webview underlaps them) to the bottom edge
    // (behind the host's bottom navigation bar). On a tall phone the
    // view offset does not nudge the room down at all, so walls,
    // window and sky reach the top edge with no empty background
    // band, while the front-stretched floor and plinth deck fill
    // the foot behind the chat button and the bottom bar.
    const stops: Array<[number, number, number, number, number, number]> = [
      // aspect, fov, radius, elevation, targetY, upShift (fraction of height)
      // tall phone: no downward nudge — the old 0.1 shift left a
      // flat background band across the top of the screen, above
      // the window and walls; at 0 the room reaches the top edge
      [0.45, 64, 11.0, 0.31, 0.9, 0.0],
      [0.65, 62, 10.3, 0.3, 0.92, 0.08],
      [0.9, 58, 9.8, 0.28, 0.95, 0.05],
      [1.3, 54, 9.5, 0.25, 0.98, 0.03],
      [1.9, 50, 9.0, 0.22, 1.0, 0.02],
    ];
    const a = this.camera.aspect;
    let lo = stops[0] as [number, number, number, number, number, number];
    let hi = stops[stops.length - 1] as [number, number, number, number, number, number];
    for (let i = 0; i < stops.length - 1; i++) {
      const s0 = stops[i] as [number, number, number, number, number, number];
      const s1 = stops[i + 1] as [number, number, number, number, number, number];
      if (a >= s0[0] && a <= s1[0]) { lo = s0; hi = s1; break; }
    }
    const t = hi[0] === lo[0] ? 0 : clamp((a - lo[0]) / (hi[0] - lo[0]), 0, 1);
    const mix = (i: number) => (lo[i] as number) + ((hi[i] as number) - (lo[i] as number)) * t;
    this.camera.fov = mix(1);
    this.camRadius = mix(2);
    this.camElBase = mix(3);
    this.camTargetY = mix(4);
    this.viewW = w;
    this.viewH = h;
    this.baseUpShift = mix(5);
    this.applyViewOffset();
    this.placeCamera();
    this.renderOnce();
  }

  private placeCamera() {
    const radius = this.camRadius;
    const el = this.camElBase + this.camEl;
    const target = new THREE.Vector3(this.camTargetX, this.camTargetY, 0.05);
    this.camera.position.set(
      target.x + Math.sin(this.camAz) * Math.cos(el) * radius,
      target.y + Math.sin(el) * radius,
      target.z + Math.cos(this.camAz) * Math.cos(el) * radius,
    );
    this.camera.lookAt(target);
    // Front-view floor stretch: full length while the camera faces
    // the room from the front (|azimuth| ≲ 35°), easing to nothing
    // by the side view (≳ 75°) so orbiting never shows a floor
    // tongue sticking out of the dollhouse. The texture repeat tracks
    // the length so the wood grain keeps its scale.
    const front = clamp((Math.cos(this.camAz) - 0.26) / 0.56, 0, 1);
    const frontEased = front * front * (3 - 2 * front);
    // While the talk bar is up (anchorScreenY set) the room lifts
    // so the desk legs sit above the pill. The floor/plinth stretch
    // then only needs to reach the pill's bottom edge
    // (floorScreenY): with the corrected total lift the resting
    // front edge already projects below that line, so the stretch
    // stays at maxLen, the pill rests over the existing floor, and
    // no floor tongue covers the accessory bar. (The old target —
    // the canvas foot, screenY 1.01 — stretched a tongue of bare
    // floor across the accessory band.) Retracts with the azimuth
    // as before, and eases back to maxLen with the returning lift
    // after a close instead of snapping there.
    this.camera.updateMatrixWorld();
    const frontEdgeScreenY = (y: number, z: number) => {
      const v = new THREE.Vector3(0, y, z).project(this.camera);
      return (1 - v.y) / 2; // fraction from the top; >=1 is below the foot
    };
    for (const s of this.frontStretch) {
      // reuse the cached length until the lift has genuinely
      // moved; recomputing the search every frame turned lift
      // wobble into a trembling floor edge
      if (
        s.cachedLift >= 0 &&
        Math.abs(this.liftCurrent - s.cachedLift) < 0.004 &&
        (this.anchorScreenY !== null) === (s.cachedLift > 0.001)
      ) {
        const len = s.cachedLen * frontEased;
        s.mesh.visible = len > 0.01;
        s.mesh.scale.z = Math.max(len, 0.001);
        s.tex.repeat.y = s.repeatYPerLen * len;
        continue;
      }
      let len = s.maxLen;
      // while returning after a close, keep targeting the pill's
      // old bottom edge so the stretch retracts gradually with
      // the easing lift instead of snapping to maxLen at close
      const floorTargetY = this.floorScreenY ?? this.floorReturnScreenY;
      if (
        (this.anchorScreenY !== null || this.liftReturning()) &&
        floorTargetY !== null &&
        this.liftCurrent > 0.001 &&
        frontEased > 0.01
      ) {
        // binary-search the shortest length whose front edge is
        // at/below the pill's bottom edge (floorTargetY), capped
        // before the camera plane so the tongue never passes it;
        // if maxLen already reaches past it, len stays maxLen
        const target = floorTargetY;
        const cap = Math.max(
          len,
          Math.min(len + 8, this.camera.position.z - 0.7 - s.zStart),
        );
        if (frontEdgeScreenY(s.y, s.zStart + len) < target) {
          let lo = len;
          let hi = cap;
          for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (frontEdgeScreenY(s.y, s.zStart + mid) < target) lo = mid;
            else hi = mid;
          }
          len = hi;
        }
      }
      s.cachedLen = len;
      s.cachedLift = this.liftCurrent;
      len *= frontEased;
      s.mesh.visible = len > 0.01;
      s.mesh.scale.z = Math.max(len, 0.001);
      s.tex.repeat.y = s.repeatYPerLen * len;
    }
    // sea/sky live north of the window; from the north side they would
    // occlude the room, so hide them once the camera passes the sides
    this.outsideGroup.visible = Math.cos(this.camAz) > -0.35;
    // Dollhouse cutaway: fade whichever wall sits between the camera and
    // the room, so a 360° orbit never stares at a wall's back. Furniture
    // and the character stays solid; only the near wall (and its decor) fades.
    const camDirX = Math.sin(this.camAz), camDirZ = Math.cos(this.camAz);
    for (const entry of this.wallGroups) {
      const { group, nx, nz } = entry;
      const dot = camDirX * nx + camDirZ * nz;
      const fade = clamp((dot - 0.22) / 0.5, 0, 1);
      let opacity = 1 - fade * fade * (3 - 2 * fade);
      // furniture the character is sitting/lying on stays solid from every angle
      if (this.seatKind && entry.seats?.includes(this.seatKind)) {
        opacity = Math.max(opacity, 0.92);
      }
      // while the chat is open the desk stays fully visible: the
      // room lifts so the desk legs land just above the pill, and
      // the front dollhouse fade (deskGroup nz=1, opacity 0 head-on)
      // was erasing the very desk the lift is anchored to. On close
      // the pill is gone at once but the room eases back down, so
      // the desk fades out in step with the returning lift rather
      // than popping out the moment the chat closes. The resting
      // front fade itself is unchanged.
      if (entry.seats?.includes("desk")) {
        if (this.anchorScreenY !== null) {
          opacity = 1;
        } else if (this.liftReturning()) {
          opacity = Math.max(
            opacity,
            clamp(this.liftCurrent / this.liftReturnFrom, 0, 1),
          );
        }
      }
      group.visible = opacity > 0.02;
      if (!group.visible) { entry.lastOpacity = opacity; continue; }
      // idle camera drift changes opacity by ~0.001/frame; traversing
      // hundreds of meshes for that is wasted work every frame
      if (entry.lastOpacity !== undefined && Math.abs(entry.lastOpacity - opacity) < 0.004) continue;
      entry.lastOpacity = opacity;
      group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) && !(obj instanceof THREE.Sprite)) return;
        // clone shared materials once, so fading one zone never fades
        // furniture in another zone that happens to share a material
        if (obj instanceof THREE.Mesh && !obj.userData.fadeCloned) {
          obj.userData.fadeCloned = true;
          obj.material = Array.isArray(obj.material)
            ? obj.material.map((m) => m.clone())
            : obj.material.clone();
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (
            m === this.lampGlowMat ||
            m === this.circuitGlowMats.bed ||
            m === this.circuitGlowMats.sofa ||
            m === this.circuitGlowMats.floor ||
            m === this.circuitGlowMats.main ||
            m === this.rainGlassMat
          ) continue;
          const base = (m.userData.baseOpacity as number | undefined) ??
            (m.userData.baseOpacity = m.opacity);
          const wasTransparent = m.transparent;
          m.opacity = base * opacity;
          m.transparent = opacity < 0.99 || base < 1;
          m.depthWrite = opacity > 0.55 && base >= 1;
          if (m.transparent !== wasTransparent) m.needsUpdate = true;
        }
      });
    }
  }

  /**
   * Performance governor feed: every rendered frame's interval
   * goes to the governor (perfGovernor.ts), which asks for a
   * one-tier step-down only after the average and p95 frame
   * times have both stayed slow for a sustained stretch.
   * Deliberately conservative: each step is a visible whole-room
   * change (the drawing buffer is reallocated / shadows redraw),
   * so a brief slow patch — model loading, a voice chunk
   * arriving, a window opening — must never trigger one, and
   * shadows are never switched off mid-session (that recompiles
   * every material: a freeze and flash); tiers 3-4 reached by
   * measurement shed fps/pixels/decor/fur instead. Software
   * WebGL still starts at the lightweight tier (constructor),
   * where capturability matters more than the switch being seen.
   * Quality never steps back up within a session.
   */
  private noteFrameInterval(intervalMs: number) {
    const governor = this.governor;
    if (!governor) return;
    // never step the tier while a window is open, a light job
    // runs, or a lamp fade is settling: the buffer realloc /
    // shadow redraw would flicker the whole room exactly when
    // the user is looking at the change they just made. The
    // governor discards the slow evidence while held, so a step
    // after the hold needs a fresh sustained slow stretch.
    const held =
      this.qualityHeld || performance.now() < this.qualityHoldUntil;
    const plan = governor.noteFrame(intervalMs, held);
    // frame summary for the measurement window, at most once a
    // second, into the plain diagnostic sink — no React state,
    // no refetch, so measuring cannot cause a redraw
    const now = performance.now();
    // periodic diagnostic writes are minimal at the lightweight
    // tier (every 5s, matching its idle repaint rate)
    const noteEveryMs =
      (this.perfPlan?.decorAnimation ?? true) ? 1000 : 5000;
    if (now - this.lastPerfNoteAt >= noteEveryMs) {
      this.lastPerfNoteAt = now;
      const summary = governor.summary();
      diagNotePerfFrame({
        avgMs: summary.avgMs,
        p95Ms: summary.p95Ms,
        // effective cap (idle ~5 at the lightweight tier), so
        // the frame average is read against the cap that caused
        // it, not mistaken for a stall
        targetFps: this.effectiveFps,
      });
    }
    if (!plan) return;
    this.perfPlan = plan;
    if (!plan.decorAnimation) this.burst.visible = false;
    this.qualityTier = plan.tier;
    diagNoteQuality(this.qualityTier);
    diagNotePerfStep(plan.targetFps);
    this.applyFurVisibility();
    // pixel ratio only ever steps down, never up
    const nextRatio = Math.min(
      this.renderer.getPixelRatio(),
      plan.pixelRatioCap,
    );
    if (nextRatio !== this.renderer.getPixelRatio()) {
      this.renderer.setPixelRatio(nextRatio);
      this.resize();
    }
    if (plan.tier === 2) {
      this.sun.shadow.mapSize.set(512, 512);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }
  }

  private frame(frameDt: number) {
    this.frameCount++;
    this.elapsed += frameDt;
    const t = this.elapsed;
    const calm = this.reduced ? 0.35 : 1;
    // Decorative updates (curtains, clouds, particles, weather)
    // run every Nth frame at stepped-down tiers, advancing by the
    // accumulated dt so their speed is unchanged; camera, lamps,
    // and character physics always run every frame. This bounds
    // per-frame CPU on software/low-end rendering without
    // touching how the room or character moves.
    const decorEvery = this.perfPlan?.decorEvery ?? 1;
    const decorAnimation = this.perfPlan?.decorAnimation ?? true;
    this.decorAccum += frameDt;
    // lightweight tier: decor animation is frozen outright
    // (curtains/clouds/particles/weather keep their last pose);
    // camera, lamps, and character still update every frame
    const decorDue =
      decorAnimation &&
      (decorEvery <= 1 || this.frameCount % decorEvery === 0);
    const decorDt = this.decorAccum;
    if (decorDue) this.decorAccum = 0;

    // camera: critically-damped-feeling follow, gentle idle drift.
    // The whole room is in frame now, so the view only leans slightly
    // toward whichever seat the character occupies on narrow (phone) framing.
    const idleAz = decorAnimation ? Math.sin(t * 0.1) * 0.012 * calm : 0;
    this.camAz = damp(this.camAz, this.camAzTarget + (this.dragging ? 0 : idleAz), this.dragging ? 9 : 2.2, frameDt);
    this.camEl = damp(this.camEl, this.camElTarget, this.dragging ? 9 : 1.5, frameDt);
    const narrow = clamp((1.05 - this.camera.aspect) / 0.6, 0, 1);
    const seatPan =
      this.seatKind === "bedSleep" || this.seatKind === "bedLie" || this.seatKind === "bedSit" ? -0.35
      : this.seatKind === "sofa" ? 0.35
      : this.seatKind === "desk" ? 0.2
      : 0;
    this.camTargetX = damp(this.camTargetX, seatPan * narrow, 1.6, frameDt);
    this.placeCamera();
    // keyboard lift: project the desk anchor with the current view
    // offset, add the lift already applied back to get where it
    // sits at rest (sRest), and lift by exactly the overlap with
    // the talk bar's top edge. With the corrected total lift
    // (402px on the 758px root) the anchor target is ≈0.393 and
    // the needed lift ≈0.32 of the screen — under the 0.4 cap, so
    // the desk legs land on the pill's top edge.
    if (this.anchorScreenY === null) {
      this.liftTarget = 0;
    } else {
      const p = RoomScene.DESK_ANCHOR.clone().project(this.camera);
      const anchorY = (1 - p.y) / 2; // screen fraction from the top
      const sRest = anchorY + this.liftCurrent;
      const desired = clamp(sRest - this.anchorScreenY, 0, 0.4);
      // sticky target: changes under 0.003 of screen height
      // (~2.5px on a phone) are measurement wobble, not intent —
      // following them made the whole room tremble while typing
      if (Math.abs(desired - this.liftTarget) >= 0.003) {
        this.liftTarget = desired;
      }
    }
    // one damped pace both ways: rising when the chat opens and
    // settling back down slowly when it closes (the pill itself
    // is already gone — only the room's motion is gradual)
    this.liftCurrent = damp(this.liftCurrent, this.liftTarget, 5.5, frameDt);
    if (Math.abs(this.liftCurrent - this.liftTarget) < 0.002) {
      this.liftCurrent = this.liftTarget;
    }
    if (this.anchorScreenY === null && this.liftCurrent === 0) {
      this.liftReturnFrom = 0;
      this.floorReturnScreenY = null;
    }
    if (Math.abs(this.liftCurrent - this.liftApplied) > 0.0004) {
      this.applyViewOffset();
    }

    // curtains: travelling waves down the cloth
    for (let ci = 0; decorDue && ci < this.curtains.length; ci++) {
      const { pivot, mesh, base } = this.curtains[ci] as { pivot: THREE.Group; mesh: THREE.Mesh; base: Float32Array };
      const posAttr = mesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      for (let i = 0; i < posAttr.count; i++) {
        const bx = base[i * 3] ?? 0, by = base[i * 3 + 1] ?? 0;
        const hang = clamp((5.05 - by) / 10.1, 0, 1); // 0 at top, 1 at hem
        arr[i * 3] = bx + Math.sin(t * 0.9 + ci * 2.2 + hang * 2.4) * 0.035 * hang * calm;
        arr[i * 3 + 2] =
          Math.sin(bx * 15 + t * 1.15 + ci * 1.7) * 0.05 * (0.35 + hang * 0.85) * calm +
          Math.sin(t * 0.55 + ci) * 0.06 * hang * hang * calm;
      }
      posAttr.needsUpdate = true;
      if (this.frameCount % 3 === 0) mesh.geometry.computeVertexNormals();
      pivot.rotation.z = Math.sin(t * 0.6 + ci * 2.1) * 0.012 * calm;
    }

    if (this.marker.visible || this.objectMarkActive) {
      if (t > this.markerUntil) this.hideMarker();
      else {
        const pulse = decorAnimation
          ? 1 + Math.sin(t * 6) * 0.09 * calm
          : 1;
        this.marker.scale.set(pulse, 1, pulse);
        this.markerMat.opacity = decorAnimation
          ? 0.72 + Math.sin(t * 6) * 0.2
          : 0.72;
        // the tapped object breathes with a warm glow until arrival
        const fade = this.objectMarkFade();
        this.objectMark.visible = fade > 0.02;
        this.objectMarkMat.opacity =
          (decorAnimation
            ? 0.38 + Math.sin(t * 6) * 0.14 * calm
            : 0.38) * fade;
      }
    }
    this.plantWiggle = Math.max(0, this.plantWiggle - frameDt * 1.3);
    if (decorAnimation) {
      this.plantGroup.rotation.z =
        Math.sin(t * 0.85) * 0.01 * calm + Math.sin(t * 15) * 0.045 * this.plantWiggle;
      this.plantGroup.rotation.x = Math.cos(t * 0.7) * 0.008 * calm;
    }
    for (const cloud of decorDue ? this.clouds : []) {
      cloud.position.x += decorDt * 0.07 * calm;
      if (cloud.position.x > 8) cloud.position.x = -8;
    }
    if (decorAnimation) {
      (this.seaMat.uniforms.time as { value: number }).value = t;
    }
    const lampLevelsBefore = { ...this.lampLevels };
    this.easeLampLevels(frameDt);
    // lamp flicker is decor: at the lightweight tier the lamp
    // state is written only while a fade is actually easing
    // (applyTime also writes it on clock/weather changes)
    if (
      decorAnimation ||
      (["bed", "sofa", "floor", "main"] as const).some(
        (c) => this.lampLevels[c] !== lampLevelsBefore[c],
      )
    ) {
      this.updateLamp(decorAnimation ? t : 0);
    }

    if (decorAnimation && this.weather === "thunder") {
      if (t > this.nextThunder) {
        this.thunderFlash = 1;
        this.nextThunder = t + rand(6, 13);
      }
      this.thunderFlash = Math.max(0, this.thunderFlash - frameDt * 2.2);
      this.hemi.intensity += this.thunderFlash * 0.45;
    }

    if (decorDue) {
      // dust motes
      for (let i = 0; i < this.motePos.length / 3; i++) {
        const yi = i * 3 + 1;
        this.motePos[yi] = (this.motePos[yi] ?? 0) + decorDt * 0.045 * calm;
        this.motePos[i * 3] = (this.motePos[i * 3] ?? 0) + Math.sin(t * 0.55 + i * 1.3) * decorDt * 0.018;
        if ((this.motePos[yi] ?? 0) > 3.6) this.motePos[yi] = 0.15;
      }
      (this.motes.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      if (this.rain.visible) {
        for (let i = 0; i < this.rainPos.length / 6; i++) {
          const o = i * 6;
          const fall = decorDt * 5.4;
          this.rainPos[o + 1] = (this.rainPos[o + 1] ?? 0) - fall;
          this.rainPos[o + 4] = (this.rainPos[o + 4] ?? 0) - fall;
          if ((this.rainPos[o + 1] ?? 0) < 0.15) {
            const y = rand(3.8, 4.6);
            this.rainPos[o + 1] = y;
            this.rainPos[o + 4] = y - 0.24;
            this.rainPos[o] = rand(-2.8, 2.4);
            this.rainPos[o + 3] = (this.rainPos[o] ?? 0) - 0.035;
          }
        }
        (this.rain.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }
      if (this.snow.visible) {
        for (let i = 0; i < this.snowPos.length / 3; i++) {
          const o = i * 3;
          this.snowPos[o + 1] = (this.snowPos[o + 1] ?? 0) - decorDt * 0.45;
          this.snowPos[o] = (this.snowPos[o] ?? 0) + Math.sin(t * 1.25 + i * 1.7) * decorDt * 0.12;
          if ((this.snowPos[o + 1] ?? 0) < 0.1) {
            this.snowPos[o + 1] = rand(4, 4.7);
            this.snowPos[o] = rand(-3, 2.6);
          }
        }
        (this.snow.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }

      // burst particles with gravity + drag
      for (let i = 0; i < this.burstLife.length; i++) {
        if ((this.burstLife[i] ?? 0) >= (this.burstMax[i] ?? 1)) continue;
        this.burstLife[i] = (this.burstLife[i] ?? 0) + decorDt;
        const o = i * 3;
        this.burstVel[o + 1] = (this.burstVel[o + 1] ?? 0) - decorDt * 0.6;
        const dragF = Math.exp(-1.6 * decorDt);
        this.burstVel[o] = (this.burstVel[o] ?? 0) * dragF;
        this.burstVel[o + 2] = (this.burstVel[o + 2] ?? 0) * dragF;
        this.burstPos[o] = (this.burstPos[o] ?? 0) + (this.burstVel[o] ?? 0) * decorDt;
        this.burstPos[o + 1] = (this.burstPos[o + 1] ?? 0) + (this.burstVel[o + 1] ?? 0) * decorDt;
        this.burstPos[o + 2] = (this.burstPos[o + 2] ?? 0) + (this.burstVel[o + 2] ?? 0) * decorDt;
        if ((this.burstLife[i] ?? 0) >= (this.burstMax[i] ?? 1)) this.burstPos[o + 1] = -50;
      }
      (this.burst.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.burst.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    // ---- character physics: fixed substeps, then interpolate for render
    this.accumulator = Math.min(
      this.accumulator + frameDt,
      decorAnimation ? FIXED_DT * 14 : 0.25,
    );
    while (this.accumulator >= FIXED_DT) {
      this.prevPos.copy(this.pos);
      this.prevY = this.y;
      this.prevSquash = this.squash;
      this.prevTilt = this.tilt;
      this.prevBob = this.bob;
      this.prevHeading = this.heading;
      this.prevSeatBlend = this.seatBlend;
      this.stepPhysics(FIXED_DT, calm);
      this.accumulator -= FIXED_DT;
    }
    const alpha = clamp(this.accumulator / FIXED_DT, 0, 1);
    this.poseCharacter(alpha, t, calm);
  }

  // ---------- daily rhythm: work / break / sleep ----------
  private say(line: string) {
    if (this.elapsed - this.lastLineAt < 3.5) return;
    this.lastLineAt = this.elapsed;
    this.onActivityLine?.(line);
  }

  /**
   * While stopped — seated anywhere, or standing still on the floor —
   * the character keeps talking: a short line every few seconds, chosen by
   * place / time of day / weather from fixed phrases (no tokens).
   * Sleeping the character only mumbles now and then.
   */
  private updateIdleSpeech() {
    const stopped =
      (this.mode === "seated" || this.mode === "idle") &&
      this.action === "none" && !this.escaping;
    if (!stopped) {
      this.stoppedSince = null;
      return;
    }
    if (this.stoppedSince === null) this.stoppedSince = this.elapsed;
    const sleeping = this.seatKind === "bedSleep";
    // Slightly unhurried cadence: first line a beat after settling,
    // then roughly every 7.5s while awake (sleeping mumbles rarer).
    const firstAfter = sleeping ? 18 : 3.4;
    const every = sleeping ? 30 : 7.5;
    if (this.elapsed - this.stoppedSince < firstAfter) return;
    if (this.elapsed - this.lastLineAt < every) return;
    const place: IdlePlace =
      this.mode === "seated" && this.seatKind ? this.seatKind
      : this.atSpot ?? "floor";
    let line = pickIdleLine(this.weather, place);
    for (let i = 0; i < 3 && line === this.lastIdleLine; i++) {
      line = pickIdleLine(this.weather, place);
    }
    this.lastIdleLine = line;
    this.lastLineAt = this.elapsed;
    this.onActivityLine?.(line);
  }

  private desiredSeat(): SeatKind | null {
    if (this.activity === "sleep") return "bedSleep";
    // work blocks are desk time, except during a stretch break
    if (this.activity === "work" && this.elapsed >= this.workBreakUntil) {
      return "desk";
    }
    if (this.breakChoice === "sofa") return "sofa";
    if (this.breakChoice === "bedSit") return "bedSit";
    if (this.breakChoice === "bedLie") return "bedLie";
    if (this.breakChoice === "cushion") return "cushion";
    return null; // wander or a standing spot
  }

  /** The standing spot the current break choice wants, if any. */
  private desiredSpot(): SpotKind | null {
    if (this.activity === "sleep") return null;
    if (this.activity === "work" && this.elapsed >= this.workBreakUntil) {
      return null; // desk time (a stretch break runs the patrol instead)
    }
    return isSpotChoice(this.breakChoice) ? this.breakChoice : null;
  }

  /**
   * Pick the next break activity — weighted so the sofa, cushion and
   * window come up often, never the same stop twice in a row (nor
   * back to the one before that), and each stop lasts about 20
   * seconds, so the character keeps patrolling between seats, standing spots
   * (window gaze, rug, desk front, bookshelf, plant) and plain
   * wandering instead of staying in one place.
   */
  private pickBreakChoice() {
    const all: BreakChoice[] = [
      "wander",
      "sofa", "sofa",
      "cushion", "cushion",
      "window", "window",
      "rug",
      "bedSit", "bedLie",
      "deskFront", "shelf", "plant",
    ];
    const options = all.filter(
      (o) => o !== this.breakChoice && o !== this.prevBreakChoice,
    );
    this.prevBreakChoice = this.breakChoice;
    this.breakChoice = pick(options);
    this.breakUntil = this.elapsed + rand(18, 22);
  }

  /** Walk to a standing patrol spot and face its heading on arrival. */
  private goSpot(kind: SpotKind): boolean {
    const def = SPOTS[kind];
    // shuffle the spot's points, preferring one a real walk away so
    // the patrol actually moves; jitter each try and validate it
    // against the colliders, falling back to the exact point
    const points = [...def.points].sort(() => Math.random() - 0.5);
    let target: THREE.Vector2 | null = null;
    let heading = 0;
    for (const point of points) {
      const base = new THREE.Vector2(point.pos[0], point.pos[1]);
      if (this.pos.distanceTo(base) < 0.8 && points.length > 1) continue;
      for (let tries = 0; tries < 8 && !target; tries++) {
        const x = base.x + rand(-def.jitter[0], def.jitter[0]);
        const z = base.y + rand(-def.jitter[1], def.jitter[1]);
        if (!this.blockedAt(x, z)) target = new THREE.Vector2(x, z);
      }
      if (!target && !this.blockedAt(base.x, base.y)) target = base;
      if (target) { heading = point.heading; break; }
    }
    if (!target) {
      // every point is the one the character is already beside: just turn
      const point = points[0] as SpotPoint;
      target = new THREE.Vector2(point.pos[0], point.pos[1]);
      heading = point.heading;
    }
    this.pendingSpot = kind;
    this.pendingSpotHeading = heading;
    this.atSpot = null;
    if (this.pos.distanceTo(target) < 0.32) {
      this.arriveSpot(kind, heading);
      return true;
    }
    const path = this.findPath(target);
    if (path.length > 0) {
      this.path = path;
      this.pathGoal = target;
      this.mode = "walk";
      this.modeT = 0;
      this.stuckT = 0;
      this.stuckCount = 0;
      this.lastProgressPos.copy(this.pos);
      return true;
    }
    // unreachable right now: retry shortly, or the patrol moves on
    this.pendingSpot = null;
    this.activityReadyAt = this.elapsed + 4;
    return false;
  }

  /** Settle at a standing spot: face its heading and say so. */
  private arriveSpot(kind: SpotKind, heading: number) {
    this.pendingSpot = null;
    this.atSpot = kind;
    this.atSpotPos.copy(this.pos);
    this.atSpotHeading = heading;
    this.headingTarget = heading;
    this.mode = "idle";
    this.modeT = 0;
    this.idle = "sway";
    this.idleDur = clamp(this.breakUntil - this.elapsed, 4, 22);
    this.hideMarker();
    this.say(SPOTS[kind].line);
  }

  /** Walk to a seat's approach point, then mount it. */
  private goSeat(kind: SeatKind): boolean {
    const seat = SEATS[kind];
    const approach = new THREE.Vector2(seat.approach[0], seat.approach[1]);
    this.pendingSeat = kind;
    this.pendingSpot = null;
    this.atSpot = null;
    if (this.pos.distanceTo(approach) < 0.28) {
      this.startMount(kind);
      return true;
    }
    const path = this.findPath(approach);
    if (path.length > 0) {
      this.path = path;
      this.pathGoal = approach;
      this.mode = "walk";
      this.modeT = 0;
      this.stuckT = 0;
      this.stuckCount = 0;
      this.lastProgressPos.copy(this.pos);
      return true;
    }
    // unreachable right now (e.g. mid-slide): retry shortly
    this.pendingSeat = null;
    this.activityReadyAt = this.elapsed + 6;
    return false;
  }

  private startMount(kind: SeatKind) {
    this.hideMarker();
    this.mode = "mount";
    this.modeT = 0;
    this.mountT = 0;
    this.seatKind = kind;
    this.poseSeatKind = kind;
    this.pendingSeat = null;
    this.pendingSpot = null;
    this.atSpot = null;
    this.path = [];
    this.pathGoal = null;
    this.vel.set(0, 0);
    this.mountFromPos.copy(this.pos);
    this.mountFromY = this.y;
  }

  private startDismount() {
    if (!this.seatKind) return;
    this.mode = "dismount";
    this.modeT = 0;
    this.mountT = 0;
    this.path = [];
    this.pathGoal = null;
    this.vel.set(0, 0);
    this.mountFromPos.copy(this.pos);
    this.mountFromY = this.y;
  }

  /**
   * Follow the real clock. Suppressed while grabbed/thrown, during seat
   * transitions, and for a while after the user drags the character somewhere
   * (their chosen spot wins over the schedule).
   */
  private updateSchedule() {
    if (this.escaping) return; // finish squeezing out first
    if (this.elapsed < this.activityReadyAt) return;
    if (this.elapsed < this.userHoldUntil) return;
    if (
      this.mode === "grabbed" || this.mode === "slide" ||
      this.mode === "mount" || this.mode === "dismount" ||
      this.action === "dance" || this.action === "pet"
    ) return;
    const want = activityForHour(this.hourFloat);
    if (want !== this.activity) {
      this.activity = want;
      if (want === "break") this.pickBreakChoice();
      if (want === "work") {
        this.workBreakUntil = 0;
        this.nextWorkBreakAt = this.elapsed + rand(18, 22);
      }
    } else if (this.activity === "break" && this.elapsed >= this.breakUntil) {
      this.pickBreakChoice();
    } else if (
      this.activity === "work" &&
      this.elapsed >= this.workBreakUntil &&
      this.elapsed >= this.nextWorkBreakAt
    ) {
      // stretch break after ~20s at the desk: get up, roam or flop
      // somewhere briefly, then back to the desk (desiredSeat flips
      // back on its own) for the next ~20s
      this.pickBreakChoice();
      this.workBreakUntil = this.elapsed + rand(10, 14);
      this.breakUntil = this.workBreakUntil;
      this.nextWorkBreakAt = this.workBreakUntil + rand(18, 22);
      this.say(INTERACTION_LINES.stretch);
    }
    const seat = this.desiredSeat();
    const spot = this.desiredSpot();
    if (this.mode === "seated") {
      if (this.seatKind !== seat) this.startDismount();
      return;
    }
    if (this.mode === "walk") {
      if (this.pendingSeat !== seat || this.pendingSpot !== spot) {
        if (seat) this.goSeat(seat);
        else if (spot) this.goSpot(spot);
        else {
          this.pendingSeat = null;
          this.pendingSpot = null;
          this.path = [];
          this.mode = "idle";
          this.modeT = 0;
          this.idleDur = rand(1.2, 2.2);
        }
      }
      return;
    }
    // idle on the floor
    if (seat && this.seatKind !== seat) this.goSeat(seat);
    else if (spot && this.atSpot !== spot) this.goSpot(spot);
    else if (spot) this.headingTarget = this.atSpotHeading; // keep gazing
  }

  /** True while the body centre overlaps furniture (for ghost lift-out). */
  private overlapsFurniture(): boolean {
    for (const c of COLLIDERS) {
      if (c.kind === "circle") {
        if (Math.hypot(this.pos.x - c.x, this.pos.y - c.z) < c.r + 0.05) return true;
      } else if (
        this.pos.x > c.x0 - 0.05 && this.pos.x < c.x1 + 0.05 &&
        this.pos.y > c.z0 - 0.05 && this.pos.y < c.z1 + 0.05
      ) return true;
    }
    return false;
  }

  /**
   * One physics substep. Steering produces a desired velocity; the body
   * accelerates toward it with a capped rate, so starts, stops and turns
   * are all smooth. Collisions push the body out and slide it along
   * surfaces. Vertical motion is real gravity with damped bounces.
   */
  private stepPhysics(dt: number, calm: number) {
    this.modeT += dt;
    this.updateIdleSpeech();
    const paused = this.action === "dance" || this.action === "pet";
    const desired = new THREE.Vector2();
    let maxAccel = 2.6;
    this.updateSchedule();
    const seatedLike =
      this.mode === "mount" || this.mode === "seated" || this.mode === "dismount";

    if (this.mode === "grabbed") {
      // Push-drag is the primary move: the character stays on the ground and
      // walks/slides under the pointer at a capped pace. Dragging fast
      // lifts them a little, and releasing fast throws (see endGrab).
      // Grabbing a seated the character only unseats them once the pointer
      // actually pulls away, so a long-press pet stays seated.
      const seat = this.preGrabSeat ? SEATS[this.preGrabSeat] : null;
      const stillSeated =
        seat !== null && this.seatKind === this.preGrabSeat &&
        this.grabTarget.distanceTo(new THREE.Vector2(seat.pos[0], seat.pos[1])) < 0.16;
      if (stillSeated && seat) {
        this.pos.set(seat.pos[0], seat.pos[1]);
        this.y = seat.rootY;
        this.heading = seat.heading;
        this.headingTarget = seat.heading;
        this.seatBlend = 1;
        this.vel.set(0, 0);
        desired.set(0, 0);
      } else {
        if (this.preGrabSeat && this.seatKind === this.preGrabSeat) {
          // pulled out of the furniture: lift and ghost through its edge
          this.ghostFloorY = seat ? seat.rootY : this.y;
          this.seatKind = null;
          this.ghost = true;
        }
        const toTarget = this.grabTarget.clone().sub(this.pos);
        desired.copy(toTarget.multiplyScalar(9.5));
        const sp = desired.length();
        const cap = 2.6;
        if (sp > cap) desired.multiplyScalar(cap / sp);
        maxAccel = 28;
        const speedNow = this.vel.length();
        const liftTarget = this.ghost
          ? 0.3
          : clamp((speedNow - 1.0) * 0.16, 0.015, 0.26);
        this.grabLift = damp(this.grabLift, liftTarget, 7, dt);
      }
    } else if (seatedLike && this.seatKind) {
      // Mount / seated / dismount: position, height and heading are
      // scripted blends; no steering, collisions, or gravity.
      const seat = SEATS[this.seatKind];
      desired.set(0, 0);
      this.vel.set(0, 0);
      this.grabLift = 0;
      this.grounded = true;
      this.vy = 0;
      if (this.mode === "seated") {
        this.pos.set(seat.pos[0], seat.pos[1]);
        // gentle breathing sink; sleep breathes slower and deeper
        const breathRate =
          this.seatKind === "bedSleep" || this.seatKind === "bedLie" ? 0.55 : 2.05;
        this.y = seat.rootY + Math.sin(this.elapsed * breathRate) * 0.006;
        this.heading = seat.heading;
        this.headingTarget = seat.heading;
        this.seatBlend = 1;
      } else {
        const dur = this.mode === "mount" ? 0.95 : 0.8;
        this.mountT += dt / dur;
        const k = smoothstep(0, 1, clamp(this.mountT, 0, 1));
        const approach = new THREE.Vector2(seat.approach[0], seat.approach[1]);
        const seatPos = new THREE.Vector2(seat.pos[0], seat.pos[1]);
        if (this.mode === "mount") {
          this.pos.lerpVectors(this.mountFromPos, seatPos, k);
          this.y =
            this.mountFromY + (seat.rootY - this.mountFromY) * k +
            Math.sin(k * Math.PI) * 0.16;
          this.headingTarget = seat.heading;
          this.seatBlend = k;
          if (this.mountT >= 1) {
            this.mode = "seated";
            this.modeT = 0;
            this.squashVel -= 1.1; // soft plush landing into the seat
            this.say(INTERACTION_LINES.seatSettle[this.seatKind ?? "bedSleep"]);
            this.runQueuedUserGoal();
          }
        } else {
          const groundY = groundHeightAt(approach.x, approach.y);
          this.pos.lerpVectors(this.mountFromPos, approach, k);
          this.y = Math.max(
            this.mountFromY + (groundY - this.mountFromY) * k +
              Math.sin(k * Math.PI) * 0.14,
            groundHeightAt(this.pos.x, this.pos.y),
          );
          this.headingTarget = Math.atan2(
            approach.x - seat.pos[0], approach.y - seat.pos[1],
          );
          this.seatBlend = 1 - k;
          if (this.mountT >= 1) {
            // land exactly on the approach point, grounded on the real
            // surface there, pushed clear of any furniture overlap
            this.pos.copy(approach);
            this.resolveCollisions();
            this.y = groundHeightAt(this.pos.x, this.pos.y);
            this.prevY = this.y;
            this.vy = 0;
            this.grounded = true;
            this.ghost = false;
            this.ghostFloorY = 0;
            this.seatKind = null;
            this.seatBlend = 0;
            this.mode = "idle";
            this.modeT = 0;
            this.idle = pick(IDLE_STATES);
            this.idleDur = 0.35; // schedule picks the next move promptly
            if (this.userGoal) {
              this.pendingDance = false;
              this.runQueuedUserGoal();
            } else if (this.pendingDance) {
              this.pendingDance = false;
              this.dance();
            }
          }
        }
        this.heading = dampAngle(this.heading, this.headingTarget, 5.5, dt);
      }
    } else if (this.mode === "slide") {
      // thrown: friction bleeds speed until it settles into idle
      const speed = this.vel.length();
      if (speed < 0.14) {
        this.mode = "idle";
        this.modeT = 0;
        this.idle = pick(IDLE_STATES);
        this.idleDur = rand(2.4, 4.4);
        desired.set(0, 0);
      } else {
        desired.copy(this.vel).multiplyScalar(Math.max(0, speed - 2.5 * dt) / speed);
        maxAccel = 30; // friction applies directly, collisions still slide
      }
      this.grabLift = damp(this.grabLift, 0, 8, dt);
    } else if (this.mode === "walk" && !paused) {
      const target = this.path[0];
      if (!target) {
        if (this.escaping) {
          // out of the pocket: drop the ghost and retry the real goal
          this.escaping = false;
          this.ghost = false;
          this.ghostFloorY = 0;
          this.stuckCount = 0;
          const resume = this.resumeGoal;
          this.resumeGoal = null;
          this.mode = "idle";
          this.modeT = 0;
          this.idleDur = 0.3;
          if (this.pendingSeat) {
            const kind = this.pendingSeat;
            this.pendingSeat = null;
            this.goSeat(kind);
          } else if (resume) {
            const path = this.findPath(resume);
            if (path.length > 0) {
              this.path = path;
              this.pathGoal = resume;
              this.mode = "walk";
              this.modeT = 0;
              this.stuckT = 0;
              this.lastProgressPos.copy(this.pos);
            }
          }
        } else if (this.pendingSeat) {
          // arrived at the seat's approach point: hop on
          const kind = this.pendingSeat;
          const seat = SEATS[kind];
          if (this.pos.distanceTo(new THREE.Vector2(seat.approach[0], seat.approach[1])) < 0.5) {
            this.startMount(kind);
          } else {
            this.pendingSeat = null;
            this.activityReadyAt = this.elapsed + 4;
            this.mode = "idle";
            this.modeT = 0;
            this.idleDur = rand(1.6, 2.6);
            this.hideMarker();
            if (this.elapsed < this.userHoldUntil) {
              this.userHoldUntil = Math.min(this.userHoldUntil, this.elapsed + 15);
            }
          }
        } else if (this.pendingSpot) {
          // arrived at a standing patrol spot: turn and linger there
          this.arriveSpot(this.pendingSpot, this.pendingSpotHeading);
        } else {
          this.mode = "idle";
          this.modeT = 0;
          this.idle = pick(IDLE_STATES);
          this.idleDur =
            this.breakChoice === "wander" && !this.desiredSeat()
              ? rand(0.7, 1.8) // brief pause, then off again
              : this.idle === "sleepy" ? rand(3, 5) : rand(2.2, 3.8);
          this.hideMarker();
          // arrived where the user sent them: linger before the
          // daily rhythm takes over again
          if (this.elapsed < this.userHoldUntil) {
            this.userHoldUntil = Math.max(this.userHoldUntil, this.elapsed + 25);
          }
        }
      } else {
        const toTarget = target.clone().sub(this.pos);
        const dist = toTarget.length();
        const isFinal = this.path.length === 1;
        const nextWp = this.path[1];
        if (
          dist < (isFinal ? 0.05 : 0.17) ||
          (!isFinal && dist < 0.3 && nextWp !== undefined &&
            this.segmentClear(this.pos, nextWp))
        ) {
          this.path.shift();
        } else {
          const maxSpeed = (this.reduced ? 0.42 : 0.74) * calm + (this.reduced ? 0.1 : 0);
          // arrive: ease off near the final goal, keep pace through corners
          const goalDist = this.pathGoal ? this.pos.distanceTo(this.pathGoal) : dist;
          const speedCap = isFinal
            ? Math.min(maxSpeed, 0.16 + goalDist * 0.85)
            : maxSpeed;
          desired.copy(toTarget).multiplyScalar(speedCap / dist);
          // look ahead: blend toward the next waypoint near a corner so
          // turns curve instead of pivoting on the spot
          const next = this.path[1];
          if (next && dist < 0.42 && this.segmentClear(this.pos, next)) {
            const toNext = next.clone().sub(this.pos);
            const nd = toNext.length() || 1;
            const blend = (0.42 - dist) / 0.42 * 0.55;
            desired.lerp(toNext.multiplyScalar(maxSpeed / nd), blend);
          }
        }
        // Stuck detection with escalation, so the character can never stay
        // wedged between furniture: first replan with wider clearance
        // (routes further around the chair/cushion/sofa gap), and if
        // that still makes no progress, ghost-escape to open floor
        // and resume the goal from there.
        this.stuckT += dt;
        if (this.stuckT > 0.9) {
          const moved = this.pos.distanceTo(this.lastProgressPos);
          this.lastProgressPos.copy(this.pos);
          this.stuckT = 0;
          if (moved >= 0.08) {
            this.stuckCount = 0;
          } else if (this.pathGoal) {
            this.stuckCount += 1;
            if (this.escaping) {
              // even the ghost path stalled: hop straight to its end
              const end = this.path[this.path.length - 1];
              if (end) {
                this.pos.copy(end);
                this.resolveCollisions();
                this.path = [];
              }
            } else if (this.stuckCount === 1) {
              const replanned = this.findPath(this.pathGoal, 0.07);
              if (replanned.length > 0) this.path = replanned;
              else this.startEscape();
            } else if (!this.startEscape()) {
              this.path = [];
              this.pendingSeat = null;
              this.pendingSpot = null;
              this.activityReadyAt = this.elapsed + 6;
              this.mode = "idle";
              this.modeT = 0;
              this.idleDur = rand(1.6, 2.6);
              this.hideMarker();
              if (this.elapsed < this.userHoldUntil) {
                this.userHoldUntil = Math.min(this.userHoldUntil, this.elapsed + 15);
              }
            }
          }
        }
      }
      this.grabLift = damp(this.grabLift, this.escaping ? 0.2 : 0, 8, dt);
    } else {
      // idle: settle to a stop. Wandering is a break-time behaviour (and
      // the brief settle after opening); during work/sleep blocks and
      // after the user places the character somewhere, they stay put while the
      // schedule (updateSchedule) decides the next seat.
      desired.set(0, 0);
      this.grabLift = damp(this.grabLift, 0, 8, dt);
      if (this.mode === "idle" && !paused && this.modeT >= this.idleDur) {
        this.modeT = 0;
        const canWander =
          this.elapsed >= this.userHoldUntil &&
          this.elapsed >= this.activityReadyAt &&
          this.activity !== "sleep" &&
          this.breakChoice === "wander" &&
          !this.desiredSeat();
        const dest = canWander ? this.pickDestination() : null;
        const path = dest ? this.findPath(dest) : [];
        if (dest && path.length > 0) {
          this.path = path;
          this.pathGoal = dest;
          this.mode = "walk";
          this.stuckT = 0;
          this.stuckCount = 0;
          this.lastProgressPos.copy(this.pos);
        } else if (this.atSpot) {
          // lingering at a patrol spot: calm sway/glances only, so the
          // gaze (window, books, plant…) never spins away
          this.idle = pick(["sway", "look", "sway"] as IdleState[]);
          this.idleDur = rand(4, 7);
          this.headingTarget = this.atSpotHeading;
        } else {
          this.idle = pick(IDLE_STATES);
          this.idleDur =
            this.breakChoice === "wander" && !this.desiredSeat()
              ? rand(0.7, 1.8) // brief pause, then off again
              : this.idle === "sleepy" ? rand(3, 5) : rand(2.2, 3.8);
        }
      }
    }

    // accelerate toward desired velocity with a capped rate (smooth ramps)
    const dv = desired.sub(this.vel);
    const dvLen = dv.length();
    const maxDv = maxAccel * dt;
    if (dvLen > maxDv) dv.multiplyScalar(maxDv / dvLen);
    this.vel.add(dv);

    // integrate + collide (substep is small: no tunnelling through
    // furniture). Seated transitions set the position directly, and a
    // the character lifted out of a seat ghosts until clear of the furniture.
    let impact = 0;
    if (!seatedLike) {
      this.pos.addScaledVector(this.vel, dt);
      if (this.ghost && !this.escaping && !this.overlapsFurniture()) { this.ghost = false; this.ghostFloorY = 0; }
      impact = this.ghost ? 0 : this.resolveCollisions();
    }
    if (impact > 0.85) {
      this.squashVel -= Math.min(impact, 2.2) * 0.9;
      this.burstAt(
        new THREE.Vector3(this.pos.x, 0.55 + this.y, this.pos.y),
        0xfff0c0, 6, 0.6,
      );
    }

    // The whole solid model turns toward its travel direction. Local +Z is
    // the face/front, so heading is atan2(vx, vz) in room coordinates.
    // (Seated transitions set heading themselves, above.)
    const speed = this.vel.length();
    if (!seatedLike) {
      if (speed > 0.11) this.headingTarget = Math.atan2(this.vel.x, this.vel.y);
      this.heading = dampAngle(this.heading, this.headingTarget, this.mode === "grabbed" ? 7.5 : 4.8, dt);
    }
    // seat pose blend decays once back on the floor (e.g. pulled off a seat)
    if (!seatedLike && this.mode !== "grabbed") {
      this.seatBlend = damp(this.seatBlend, 0, 6, dt);
      if (this.seatBlend < 0.02) {
        this.seatBlend = 0;
        this.poseSeatKind = null;
      }
    } else if (this.mode === "grabbed" && !this.seatKind) {
      this.seatBlend = damp(this.seatBlend, 0, 6, dt);
      if (this.seatBlend < 0.02) {
        this.seatBlend = 0;
        this.poseSeatKind = null;
      }
    }

    // walk cycle phase advances with actual speed, so steps never skate
    const walking = speed > 0.07 && this.grounded;
    if (walking) this.walkPhase += dt * (4.5 + speed * 7.5);
    const bobTarget = walking
      ? Math.abs(Math.sin(this.walkPhase)) * 0.032 * clamp(speed / 0.6, 0.4, 1) * calm
      : 0;
    this.bob = damp(this.bob, bobTarget, 18, dt);

    // ---- vertical: gravity, bounce, squash spring ----
    // The standing surface follows the position: rug top on the rug, floor
    // boards off it, easing across the edge band. Grab lift stacks on top
    // of whichever surface is below, so a throw lands on the rug surface
    // when it comes down over the rug and on the floor otherwise.
    const floorY = Math.max(
      groundHeightAt(this.pos.x, this.pos.y) + this.grabLift,
      this.ghost ? this.ghostFloorY : 0,
    );
    // While grounded, small height differences are steps, not falls:
    // walking off the rug edge (or the grab lift settling) eases down
    // instead of dropping with a bounce at every crossing. Seated (or
    // held seated by a gentle grab) heights are scripted, not physical.
    const seatHeld = seatedLike || (this.mode === "grabbed" && this.seatKind !== null);
    const stepping = this.grounded && this.vy <= 0 && this.y - floorY <= RUG_TOP + 0.03;
    if (seatHeld) {
      this.vy = 0;
      this.grounded = true;
    } else if (!stepping && (!this.grounded || this.y > floorY + 0.001 || this.vy > 0)) {
      this.vy -= 8.6 * dt;
      this.y += this.vy * dt;
      if (this.y <= floorY) {
        this.y = floorY;
        if (this.vy < -1.15 && this.mode !== "grabbed") {
          // damped bounce
          this.squashVel += this.vy * 0.85;
          this.vy = -this.vy * 0.36;
          this.grounded = false;
        } else {
          if (this.vy < -0.4) this.squashVel += this.vy * 0.7;
          this.vy = 0;
          this.grounded = true;
        }
      } else {
        this.grounded = false;
      }
    } else {
      // grounded: track the surface (stepping up onto the rug, easing
      // down off it, grab lift rising/settling) with a firm damp so the
      // soles stay glued without a visible lag or pop
      this.y = damp(this.y, floorY, 20, dt);
      if (Math.abs(this.y - floorY) < 0.0008) this.y = floorY;
      this.vy = 0;
      this.grounded = true;
    }

    // idle hop / dance hops are impulses, not scripted heights
    if (this.mode === "idle" && this.idle === "hop" && this.grounded && !paused) {
      const p = this.modeT / Math.max(this.idleDur, 0.01);
      if (p > 0.12 && p < 0.85 && Math.sin(p * Math.PI * 3) > 0.96) {
        this.vy = 1.65 * calm + 0.3;
        this.grounded = false;
      }
    }
    if (this.action === "dance") {
      this.danceHopT += dt;
      if (this.grounded && this.danceHopT > 0.34) {
        this.danceHopT = 0;
        this.vy = 2.0;
        this.grounded = false;
      }
    }

    // squash-and-stretch spring (landing, petting, impacts)
    const stretch = clamp(this.vy * 0.045, -0.06, 0.09);
    const squashTarget = 1 + stretch;
    const springK = 90, springC = 11;
    this.squashVel += ((squashTarget - this.squash) * springK - this.squashVel * springC) * dt;
    this.squash = clamp(this.squash + this.squashVel * dt, 0.78, 1.18);

    // Roll is local to the body: a soft side-to-side sway while walking,
    // plus idle motion. Forward lean is added in the pose from speed.
    let tiltTarget = Math.sin(this.elapsed * 1.15) * 0.022 * calm;
    if (walking) tiltTarget += Math.sin(this.walkPhase) * 0.045 * calm;
    if (this.mode === "grabbed") tiltTarget += Math.sin(this.elapsed * 5.2) * 0.035;
    if (this.mode === "idle" && !paused) {
      const p = clamp(this.modeT / Math.max(this.idleDur, 0.01), 0, 1);
      const env = Math.sin(Math.PI * clamp(p * 1.12, 0, 1));
      if (this.idle === "sway") tiltTarget += Math.sin(this.elapsed * 1.7) * 0.06 * env * calm;
      if (this.idle === "wave") tiltTarget += Math.sin(this.elapsed * 6.5) * 0.08 * env;
      if (this.idle === "sleepy") tiltTarget += (0.06 + Math.sin(this.elapsed * 0.8) * 0.03) * env;
    }
    if (this.action === "pet") tiltTarget += Math.sin(this.actionT * 6) * 0.05;
    if (this.action === "dance") tiltTarget += Math.sin(this.actionT * 9) * 0.09;
    if (seatedLike) {
      // seated sway is calmer; sleeping barely rolls at all
      tiltTarget = this.seatKind === "bedSleep" || this.seatKind === "bedLie"
        ? Math.sin(this.elapsed * 0.4) * 0.012 * calm
        : Math.sin(this.elapsed * 0.9) * 0.025 * calm;
    }
    this.tilt = damp(this.tilt, tiltTarget, 9, dt);

    // action timers
    if (this.action !== "none") {
      this.actionT += dt;
      const dur = this.action === "dance" ? 1.9 : this.action === "pet" ? 1.3 : 0.75;
      if (this.actionT >= dur) this.action = "none";
    }
  }

  /** Apply the interpolated physics state to the solid model. */
  private poseCharacter(alpha: number, t: number, calm: number) {
    const rx = this.prevPos.x + (this.pos.x - this.prevPos.x) * alpha;
    const rz = this.prevPos.y + (this.pos.y - this.prevPos.y) * alpha;
    const ry = this.prevY + (this.y - this.prevY) * alpha;
    const rBob = this.prevBob + (this.bob - this.prevBob) * alpha;
    const rSquash = this.prevSquash + (this.squash - this.prevSquash) * alpha;
    const rTilt = this.prevTilt + (this.tilt - this.prevTilt) * alpha;
    const rSeat = this.prevSeatBlend + (this.seatBlend - this.prevSeatBlend) * alpha;
    const seatKind = this.poseSeatKind;
    let headingDelta = (this.heading - this.prevHeading) % (Math.PI * 2);
    if (headingDelta > Math.PI) headingDelta -= Math.PI * 2;
    if (headingDelta < -Math.PI) headingDelta += Math.PI * 2;
    const rHeading = this.prevHeading + headingDelta * alpha;

    const speed = this.vel.length();
    const walking = speed > 0.07 && this.grounded;
    const walkAmount = walking ? clamp(speed / 0.62, 0.35, 1) * calm : 0;
    const idleP = this.mode === "idle"
      ? clamp(this.modeT / Math.max(this.idleDur, 0.01), 0, 1)
      : 0;
    const idleEnv = Math.sin(Math.PI * clamp(idleP * 1.12, 0, 1));

    // Look, spin, and dance rotate the actual model around Y. There is no
    // scale flip and no camera-facing billboard anywhere in the pose.
    let yawOffset = 0;
    if (this.action === "dance") {
      const ap = clamp(this.actionT / 1.9, 0, 1);
      yawOffset = ap * Math.PI * 4 * calm;
    } else if (this.mode === "idle" && this.idle === "spin") {
      yawOffset = idleP * Math.PI * 2 * calm;
    } else if (this.mode === "idle" && this.idle === "look") {
      // at a patrol spot the glance stays small so the gaze holds
      yawOffset = Math.sin(idleP * Math.PI * 2) *
        (this.atSpot ? 0.24 : 0.72) * idleEnv * calm;
    } else if (this.mode === "idle") {
      yawOffset = Math.sin(t * 0.55) * 0.045 * calm;
    }
    // seated glances: screen-checking at the desk, looking around on the sofa
    if (seatKind === "desk") yawOffset += Math.sin(t * 0.35) * 0.07 * rSeat * calm;
    else if (seatKind === "sofa" || seatKind === "bedSit" || seatKind === "cushion") {
      yawOffset += Math.sin(t * 0.4) * 0.13 * rSeat * calm;
    }

    const sleepBlend =
      seatKind === "bedSleep" || seatKind === "bedLie" ? rSeat : 0;
    const breathRate = 2.05 - 1.45 * sleepBlend;
    const breathing = 1 + Math.sin(t * breathRate) * (0.011 + 0.008 * sleepBlend) * calm;
    // plush sink into the seat cushion, plus the seat's own squash
    // (shorter/wider at the desk chair and bed edge: sitting, not
    // standing sunk into the furniture)
    const seatDef = seatKind ? SEATS[seatKind] : null;
    const sy =
      rSquash * breathing * (1 - 0.045 * rSeat * (1 - sleepBlend)) *
      (1 + ((seatDef?.scaleY ?? 1) - 1) * rSeat);
    const sxz =
      (1 / Math.sqrt(Math.max(sy, 0.2))) *
      (1 + ((seatDef?.scaleXZ ?? 1) - 1) * rSeat);

    this.charRoot.position.set(rx, ry + rBob, rz);
    this.charRoot.rotation.set(0, rHeading + yawOffset, 0);

    // Forward pitch follows travel speed; sleepy and petting dip the body.
    let pitch = clamp(speed * 0.075, 0, 0.085) * (walking ? 1 : 0.45);
    if (this.mode === "idle" && this.idle === "sleepy") {
      pitch += (0.13 + Math.sin(t * 0.8) * 0.025) * idleEnv;
    }
    if (this.action === "pet") pitch += 0.08 + Math.sin(this.actionT * 6) * 0.018;
    if (this.action === "poke") pitch -= Math.sin(clamp(this.actionT / 0.75, 0, 1) * Math.PI) * 0.06;
    if (this.mode === "grabbed") pitch += clamp(speed * 0.045, 0, 0.13);
    // Seat poses (single mesh, so the whole body sells it): leaning into
    // the screen with typing bob at the desk, reclining on the sofa/bed
    // edge, and lying flat on the back in bed at night.
    let seatPitch = 0;
    if (seatKind === "desk") {
      const typing = smoothstep(0.15, 0.55, Math.sin(t * 0.45) * 0.5 + 0.5);
      seatPitch = 0.1 + Math.sin(t * 8) * 0.014 * typing + Math.sin(t * 0.9) * 0.02;
    } else if (seatKind === "sofa") {
      seatPitch = -0.07 + Math.sin(t * 0.7) * 0.015;
    } else if (seatKind === "bedSit") {
      seatPitch = -0.04 + Math.sin(t * 0.8) * 0.015;
    } else if (seatKind === "cushion") {
      seatPitch = -0.02 + Math.sin(t * 0.85) * 0.02;
    } else if (seatKind === "bedSleep") {
      // straight along the bed, head propped a little on the pillows
      // (not dead flat) so the face stays visible above the futon
      seatPitch = -1.36 + Math.sin(t * 0.55) * 0.012;
    } else if (seatKind === "bedLie") {
      // daytime flop: flat on the back with a slow, lazy roll
      seatPitch = -1.48 + Math.sin(t * 0.5) * 0.02;
    }
    if (seatKind) pitch = pitch * (1 - rSeat) + seatPitch * rSeat;
    this.charInner.rotation.set(pitch, 0, rTilt);
    this.charInner.scale.set(sxz, sy, sxz);

    // the character is one solid mesh (arms and feet included), so the beats
    // that used to move limbs become whole-body motion layered on the
    // physics pose: a waddle roll while walking, a happy wiggle for
    // wave/dance/poke, a contented sway while petted, and a slow nod
    // when sleepy. Breathing gently expands the body itself.
    const bodyBreath = 1 + Math.sin(t * 2.05) * 0.008 * calm;
    this.bodyGroup.scale.set(bodyBreath, 1, bodyBreath);
    let extraRoll = Math.sin(t * 1.35 - 0.55) * 0.02 * calm;
    let extraPitch = Math.sin(t * 1.05 - 0.8) * 0.014 * calm;
    let bodyYaw = Math.sin(t * 0.7) * 0.012 * calm;
    if (walking) {
      // alternating weight shift, synced to the bob so steps read
      extraRoll += Math.sin(this.walkPhase) * 0.075 * walkAmount;
      extraPitch += Math.abs(Math.sin(this.walkPhase)) * 0.02 * walkAmount;
      bodyYaw += Math.sin(this.walkPhase) * 0.05 * walkAmount;
    }
    if (this.mode === "idle" && this.idle === "sway") {
      extraRoll += Math.sin(t * 1.7 - 0.45) * 0.05 * idleEnv * calm;
    }
    if (this.mode === "idle" && this.idle === "wave") {
      extraRoll += Math.sin(t * 10) * 0.09 * idleEnv;
      bodyYaw += Math.sin(t * 10 - 0.6) * 0.14 * idleEnv;
    }
    if (this.mode === "idle" && this.idle === "sleepy") {
      extraPitch += Math.sin(t * 0.8 - 0.4) * 0.03 * idleEnv;
      extraRoll += Math.sin(t * 0.55) * 0.035 * idleEnv;
    }
    if (this.action === "dance") {
      extraRoll += Math.sin(t * 9) * 0.1;
      extraPitch -= 0.03;
    } else if (this.action === "poke") {
      extraRoll += Math.sin(t * 11) * 0.045;
    } else if (this.action === "pet") {
      extraRoll += Math.sin(this.actionT * 6 - 0.5) * 0.04;
    }
    if (this.mode === "grabbed") {
      extraPitch += clamp(speed * 0.03, 0, 0.08);
      extraRoll += Math.sin(t * 5.2) * 0.05;
    }
    if (seatKind === "desk") {
      // typing wiggle in bursts, occasional stretch
      const typing = smoothstep(0.15, 0.55, Math.sin(t * 0.45) * 0.5 + 0.5);
      extraRoll += Math.sin(t * 8 - 0.5) * 0.02 * typing * rSeat;
      bodyYaw += Math.sin(t * 8) * 0.015 * typing * rSeat;
    } else if (seatKind === "bedSleep") {
      extraRoll *= 1 - rSeat * 0.8;
      extraPitch *= 1 - rSeat * 0.8;
      bodyYaw *= 1 - rSeat;
    } else if (seatKind === "bedLie") {
      // lazy side-to-side roll while flopped on the bed
      extraRoll = extraRoll * (1 - rSeat * 0.6) + Math.sin(t * 0.45) * 0.07 * rSeat * calm;
      extraPitch *= 1 - rSeat * 0.8;
      bodyYaw *= 1 - rSeat;
    }
    if (!this.grounded && this.action !== "dance") extraPitch -= 0.04;
    this.bodyGroup.rotation.set(extraPitch, bodyYaw, extraRoll);

    // Sleep futon: pulled over the lower body only in the bedSleep
    // pose, following the same seat blend as the lying pitch, so
    // mounting pulls it up from the foot as the character settles straight
    // in bed and getting up (dismount, or being pulled out by a
    // grab, which decays the blend) folds it back. Uncovered, it
    // rests as a flattened folded stack at the foot of the bed
    // instead of appearing/disappearing. A whisper of rise and
    // fall keeps it breathing with the sleeper.
    const futonCover =
      seatKind === "bedSleep" ? smoothstep(0.3, 1, rSeat) : 0;
    this.sleepFuton.position.set(
      -2.72,
      0.66 + Math.sin(t * 0.55) * 0.008 * futonCover * calm,
      1.28 + (1 - futonCover) * 0.26,
    );
    this.sleepFuton.scale.set(
      1,
      0.24 + 0.76 * futonCover,
      0.88 + 0.12 * futonCover,
    );

    // Contact shadow stays glued under the round body on whatever surface
    // is below (rug top or floor), shrinking as the model rises above
    // that surface. It rotates with heading so the footprint reads
    // solidly, and tilts with the ground slope while crossing the rug
    // edge so neither side of the disc clips into the rug.
    const groundY = groundHeightAt(rx, rz);
    const lift = ry + rBob;
    const aboveGround = Math.max(0, lift - groundY);
    const shScale = clamp(1 - aboveGround * 0.5, 0.55, 1);
    // seated on furniture, the floor contact disc mostly hides under it
    const shadowOpacity =
      0.42 * clamp(1 - aboveGround * 0.75, 0.35, 1) * (1 - rSeat * 0.82);
    const eps = 0.09;
    const dhx = (groundHeightAt(rx + eps, rz) - groundHeightAt(rx - eps, rz)) / (eps * 2);
    const dhz = (groundHeightAt(rx, rz + eps) - groundHeightAt(rx, rz - eps)) / (eps * 2);
    const normal = new THREE.Vector3(-dhx, 1, -dhz).normalize();
    const right = new THREE.Vector3(Math.cos(rHeading), 0, -Math.sin(rHeading));
    right.addScaledVector(normal, -right.dot(normal)).normalize();
    const forward = new THREE.Vector3().crossVectors(normal, right);
    const shadowQuat = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(right, forward, normal),
    );
    this.shadowMesh.position.set(rx, groundY + 0.008, rz);
    this.shadowMesh.quaternion.copy(shadowQuat);
    this.shadowMesh.scale.set(1.1 * shScale, 0.94 * shScale, 1);
    (this.shadowMesh.material as THREE.MeshBasicMaterial).opacity = shadowOpacity;
    this.shadowCore.position.set(rx, groundY + 0.012, rz);
    this.shadowCore.quaternion.copy(shadowQuat);
    this.shadowCore.scale.set(0.82 * shScale, 0.68 * shScale, 1);
    (this.shadowCore.material as THREE.MeshBasicMaterial).opacity =
      0.42 * clamp(1 - aboveGround * 0.8, 0.3, 1) * (1 - rSeat * 0.82);

    if (this.onCharScreen) {
      // bubble anchor follows the head: lower when seated, at the pillow
      // end of the bed when lying down
      const fwdX = Math.sin(rHeading), fwdZ = Math.cos(rHeading);
      const headBack = sleepBlend * 0.82;
      const headY = lift + this.charH * sy * (1 - rSeat * 0.16 - sleepBlend * 0.42) + 0.14;
      const head = new THREE.Vector3(
        rx - fwdX * headBack, headY, rz - fwdZ * headBack,
      ).project(this.camera);
      this.onCharScreen(
        clamp((head.x / 2 + 0.5) * 100, 18, 82),
        clamp((-head.y / 2 + 0.5) * 100, 12, 78),
      );
    }
  }
}
