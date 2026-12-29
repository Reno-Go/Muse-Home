// Shared hero helpers: time-of-day phase and Character's spoken lines
// (greetings, idle chatter). Talk replies are AI-generated server-side
// (see server/src/actions.ts), not picked from phrases here. The 3D room itself lives in
// room3d.ts (Three.js diorama).

import { USER_NAME } from "./config";

export type WeatherKind = "clear" | "cloudy" | "rain" | "snow" | "fog" | "thunder" | null;
export type DayPhase = "dawn" | "day" | "dusk" | "night";

export const PHASE_LABEL: Record<DayPhase, string> = {
  dawn: "夜明け前",
  day: "昼",
  dusk: "夕暮れ",
  night: "夜",
};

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

const PHASE_LINES: Record<DayPhase, string[]> = {
  dawn: [
    `おはよう、${USER_NAME}。空が白んできたね`,
    "夜明け前の海、静かで好き",
    "おはよう。今日はどんな一日になるかな",
    "朝の光、やわらかいね",
  ],
  day: [
    "こんにちは。ひと休みしていく？",
    "窓の外、見てるだけで落ち着くね",
    "今日もおつかれさま",
    "何かお手伝いできることある？",
  ],
  dusk: [
    "夕焼け、きれいだね",
    "今日も一日おつかれさま",
    "海が金色に光ってる",
    "一日、どうだった？",
  ],
  night: [
    "こんばんは。ゆっくりしていってね",
    "夜は静かで落ち着くね",
    "無理しないで、早めに休んでね",
    "月明かりが海に映ってるね",
  ],
};

const WEATHER_LINES: Record<Exclude<WeatherKind, null>, string[]> = {
  clear: ["晴れてて気持ちいいね", "お出かけ日和だね"],
  cloudy: ["曇ってるけど、過ごしやすいね", "雲の形、見てるの好き"],
  rain: ["雨の音、落ち着くね", "傘、忘れないでね"],
  snow: ["雪だ…！積もるかな", "寒いから暖かくしてね"],
  fog: ["霧で外が真っ白だね", "足元に気をつけてね"],
  thunder: ["雷、ちょっと怖いね…", "おうちでゆっくりしよう"],
};

export function pickLine(weather: WeatherKind): string {
  if (weather && Math.random() < 0.45) return pick(WEATHER_LINES[weather]);
  return pick(PHASE_LINES[dominantPhase()]);
}

// ---------- idle chatter: while Character is stopped (seated or standing
// still) they keep up a quiet monologue — fixed phrases only, chosen by
// where they are, the time of day, and the weather. No tokens involved.
export type IdlePlace =
  | "desk" | "sofa" | "bedSit" | "bedLie" | "bedSleep" | "cushion" | "floor"
  // standing patrol spots: gazing out of the window, on the rug, in
  // front of the desk / bookshelf, beside the plant
  | "window" | "rug" | "deskFront" | "shelf" | "plant";

const PLACE_LINES: Record<IdlePlace, string[]> = {
  desk: [
    "カタカタ…作業、進んでるよ",
    "この画面、見てるだけで落ち着く",
    "集中、集中…",
    "終わったら休憩しようね",
    "キーボードの音、好き",
    `${USER_NAME}も無理しないでね`,
  ],
  sofa: [
    "ソファ、ふかふか〜",
    "ここから海が見えるね",
    "ちょっとだけ、ぼーっとする",
    "クッション抱えると落ち着く",
    "休憩って大事だね",
  ],
  bedSit: [
    "ベッドの端、座り心地いいね",
    "足、ぶらぶら〜",
    "少しだけ横になろうかな",
    "布団、ふわふわだね",
  ],
  bedLie: [
    "ごろん、ごろん…",
    "天井、見てると眠くなる",
    "ふかふかで動けない〜",
    "ちょっとだけ目を閉じるね",
  ],
  bedSleep: [
    "すやすや…",
    "ん…むにゃ…",
    "…あと5分だけ…",
    "すー…すー…",
  ],
  cushion: [
    "クッション、もちもち",
    "ここ、部屋の真ん中で落ち着く",
    "丸いクッション、好き",
    "座ってると眠くなってくる",
  ],
  floor: [
    "今日もいい部屋だね",
    "ラグの上、気持ちいい",
    "窓の外、見てるだけで落ち着くね",
    "何かお手伝いできることある？",
    `${USER_NAME}、元気？`,
    "ゆっくりしていってね",
  ],
  window: [
    "海、きらきらしてるね",
    "外を眺めてると落ち着く",
    "空の色、変わっていくの好き",
    "波の音が聞こえそう",
    "雲、ゆっくり流れてるね",
    "ここからの眺め、特等席だね",
  ],
  rug: [
    "ラグの上、気持ちいい",
    "部屋の真ん中、落ち着くね",
    "ふかふかで足が喜んでる",
    "ここでぼーっとするの好き",
    "テーブルのお花、かわいいね",
  ],
  deskFront: [
    "デスク周り、整ってるね",
    "作業の合間に伸び〜",
    "ランプの光、あったかい",
    "ノートに何書こうかな",
    "画面、ちょっと休ませよう",
  ],
  shelf: [
    "今日はどの本にしようかな",
    "背表紙、眺めてるだけで楽しい",
    "この本、気になるなあ",
    "読書の時間にしようかな",
    "本の匂い、落ち着くね",
  ],
  plant: [
    "葉っぱ、元気に育ってるね",
    "緑があると落ち着く",
    "お水、あげたかな",
    "新しい芽、出てきてるかも",
    "植物さん、今日も元気だね",
  ],
};

export function pickIdleLine(weather: WeatherKind, place: IdlePlace): string {
  const r = Math.random();
  if (place === "bedSleep") return pick(PLACE_LINES.bedSleep);
  if (r < 0.55) return pick(PLACE_LINES[place]);
  if (weather && r < 0.75) return pick(WEATHER_LINES[weather]);
  return pick(PHASE_LINES[dominantPhase()]);
}

const PET_LINES = ["えへへ、くすぐったい", "なでなで、うれしい", "もっと…？", "あったかい手だね"];
const DANCE_LINES = ["いくよ〜♪", "ダンス、ダンス♪", "ノってきた♪"];
export const pickPetLine = () => pick(PET_LINES);
export const pickDanceLine = () => pick(DANCE_LINES);
