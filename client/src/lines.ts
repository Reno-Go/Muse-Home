// Character lines (fixed phrases) — the one place to edit what the
// character says outside the AI talk replies. To change the
// character's tone or wording, edit this file only and rebuild; the
// selection logic (when each line is spoken) lives in scene.ts,
// Hero.tsx, room3d.ts, and App.tsx. AI reply tone is configured
// separately in server/src/prompts.ts, and names in config.ts.
//
// Every line set has a Japanese and an English version; which one
// is spoken follows LANG from i18n.ts (the device's language
// setting: Japanese if it starts with "ja", English otherwise).
// The English lines keep the same mood rather than translating
// word for word. UI wording lives in i18n.ts.
//
// Lines that address the user take the display name (USER_NAME from
// config.ts) as an argument, so no real name is written here.

import { LANG } from "./i18n";

// Greetings / small talk by time of day (tap the character, opening).
export function phaseLines(userName: string) {
  if (LANG === "en") {
    return {
      dawn: [
        `Morning, ${userName}. The sky's turning pale`,
        "The sea before dawn is so quiet. I love it",
        "Morning. I wonder what today will bring",
        "The morning light feels so soft",
      ],
      day: [
        "Hi there. Want to take a little break?",
        "Just looking out the window calms me down",
        "Thanks for working so hard today",
        "Is there anything I can help with?",
      ],
      dusk: [
        "The sunset is so pretty",
        "You did great today, too",
        "The sea is glowing gold",
        "How was your day?",
      ],
      night: [
        "Good evening. Stay and relax a while",
        "Nights are quiet and cozy",
        "Don't push yourself — rest early, okay?",
        "Moonlight is reflecting on the sea",
      ],
    };
  }
  return {
    dawn: [
      `おはよう、${userName}。空が白んできたね`,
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
}

// Weather small talk, mixed into greetings and idle chatter.
const WEATHER_LINES_BY_LANG = {
  ja: {
    clear: ["晴れてて気持ちいいね", "お出かけ日和だね"],
    cloudy: ["曇ってるけど、過ごしやすいね", "雲の形、見てるの好き"],
    rain: ["雨の音、落ち着くね", "傘、忘れないでね"],
    snow: ["雪だ…！積もるかな", "寒いから暖かくしてね"],
    fog: ["霧で外が真っ白だね", "足元に気をつけてね"],
    thunder: ["雷、ちょっと怖いね…", "おうちでゆっくりしよう"],
  },
  en: {
    clear: ["It's sunny and feels so nice", "Perfect day for a walk"],
    cloudy: ["Cloudy, but comfy out", "I like watching the cloud shapes"],
    rain: ["The sound of rain is so soothing", "Don't forget your umbrella"],
    snow: ["Snow…! Will it pile up?", "It's cold, so dress warm"],
    fog: ["The fog turned everything white", "Watch your step out there"],
    thunder: ["Thunder is a little scary…", "Let's just relax at home"],
  },
};
export const WEATHER_LINES = WEATHER_LINES_BY_LANG[LANG];

// Idle monologue by where the character is stopped (seated places and
// standing patrol spots). Spoken every few seconds while stopped.
export function placeLines(userName: string) {
  if (LANG === "en") {
    return {
      desk: [
        "Tap tap… work is coming along",
        "This screen is oddly calming to watch",
        "Focus, focus…",
        "Let's take a break when this is done",
        "I like the sound of the keyboard",
        `Don't overdo it, ${userName}`,
      ],
      sofa: [
        "The sofa is so squishy~",
        "I can see the sea from here",
        "Just zoning out for a bit",
        "Hugging a cushion is so cozy",
        "Breaks are important",
      ],
      bedSit: [
        "The edge of the bed is comfy",
        "Swinging my feet~",
        "Maybe I'll lie down for a bit",
        "The blanket is so fluffy",
      ],
      bedLie: [
        "Roll, roll…",
        "Staring at the ceiling makes me sleepy",
        "Too comfy to move~",
        "Closing my eyes for just a moment",
      ],
      bedSleep: [
        "Zzz…",
        "Mm… mumble…",
        "…five more minutes…",
        "Shh… shh…",
      ],
      cushion: [
        "This cushion is so squishy",
        "Right in the middle of the room — cozy",
        "I like round cushions",
        "Sitting here makes me sleepy",
      ],
      floor: [
        "What a nice room today, too",
        "The rug feels so good",
        "Just looking out the window calms me down",
        "Is there anything I can help with?",
        `How are you doing, ${userName}?`,
        "Stay and relax a while",
      ],
      window: [
        "The sea is sparkling",
        "Gazing outside is so calming",
        "I like watching the sky change color",
        "I can almost hear the waves",
        "The clouds are drifting by slowly",
        "This view is the best seat in the house",
      ],
      rug: [
        "The rug feels so good",
        "The middle of the room is cozy",
        "So soft, my feet are happy",
        "I like zoning out here",
        "The flowers on the table are cute",
      ],
      deskFront: [
        "The desk looks nice and tidy",
        "Stretch break~",
        "The lamp light is so warm",
        "What should I write in the notebook?",
        "Let's rest our eyes a bit",
      ],
      shelf: [
        "Which book shall I pick today?",
        "Just looking at the spines is fun",
        "This one looks interesting",
        "Maybe it's reading time",
        "Books smell so comforting",
      ],
      plant: [
        "The leaves are growing so well",
        "Greenery is so calming",
        "Did we water it?",
        "A new sprout might be coming",
        "The plant looks happy today, too",
      ],
    };
  }
  return {
    desk: [
      "カタカタ…作業、進んでるよ",
      "この画面、見てるだけで落ち着く",
      "集中、集中…",
      "終わったら休憩しようね",
      "キーボードの音、好き",
      `${userName}も無理しないでね`,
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
      `${userName}、元気？`,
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
}

// Long-press petting / double-tap dance reactions.
const PET_LINES_BY_LANG = {
  ja: ["えへへ、くすぐったい", "なでなで、うれしい", "もっと…？", "あったかい手だね"],
  en: ["Hehe, that tickles", "Petting makes me happy", "More…?", "Your hand is so warm"],
};
export const PET_LINES = PET_LINES_BY_LANG[LANG];
const DANCE_LINES_BY_LANG = {
  ja: ["いくよ〜♪", "ダンス、ダンス♪", "ノってきた♪"],
  en: ["Here we go~♪", "Dance, dance♪", "I'm feeling it♪"],
};
export const DANCE_LINES = DANCE_LINES_BY_LANG[LANG];

// One-off reaction lines for taps, drags, and settling into a seat.
const INTERACTION_LINES_BY_LANG = {
  ja: {
    // fast drag release (thrown / sliding)
    thrown: "わーっ、すべる〜！",
    // slow drag release (put down somewhere new)
    placed: "ここがいいね",
    lampOn: "ランプ、つけたよ。あったかいね",
    lampOff: "ランプ、消したよ。海の光だけだね",
    plant: "葉っぱ、ゆらゆら。元気だよ",
    // tapped spot / seat cannot be reached
    cannotGo: "そこには行けないみたい…",
    // tapped floor spot, walking there
    goFloor: "行くね〜",
    // tapped furniture, walking to that seat
    seatGo: {
      desk: "椅子に行くね",
      sofa: "ソファに行くね",
      bedSleep: "ベッドで寝るね",
      bedLie: "ベッドでごろんするね",
      bedSit: "ベッドに行くね",
      cushion: "クッションに行くね",
    },
    // arrived at a standing patrol spot
    spotArrival: {
      window: "窓から外を眺めるね",
      rug: "ラグの上でひと息",
      deskFront: "デスクの前で伸び〜",
      shelf: "本棚を眺めるね",
      plant: "植物さん、元気？",
    },
    // poked while sleeping / lying in bed
    pokeSleep: "ん…あと5分だけ…",
    pokeLie: "ん〜、ごろんごろん",
    // getting up from the desk for a stretch break
    stretch: "ちょっと伸び〜",
    // settled into a seat (by schedule or by tap)
    seatSettle: {
      desk: "作業するね",
      sofa: "ちょっと休憩〜",
      bedSit: "ベッドでひと休み",
      bedLie: "ベッドでごろん〜",
      cushion: "クッション、ふかふか",
      bedSleep: "おやすみなさい…",
    },
  },
  en: {
    thrown: "Whoa, I'm sliding~!",
    placed: "This spot is nice",
    lampOn: "Lamp on. So warm",
    lampOff: "Lamp off. Just the sea light now",
    plant: "The leaves are swaying. All healthy",
    cannotGo: "I don't think I can get there…",
    goFloor: "On my way~",
    seatGo: {
      desk: "Heading to the chair",
      sofa: "Heading to the sofa",
      bedSleep: "Off to sleep in bed",
      bedLie: "Off to flop on the bed",
      bedSit: "Heading to the bed",
      cushion: "Heading to the cushion",
    },
    spotArrival: {
      window: "Gazing out the window",
      rug: "Taking a breather on the rug",
      deskFront: "Stretching by the desk~",
      shelf: "Browsing the bookshelf",
      plant: "How's the plant doing?",
    },
    pokeSleep: "Mm… five more minutes…",
    pokeLie: "Mm~, roll roll",
    stretch: "Little stretch~",
    seatSettle: {
      desk: "Time to work",
      sofa: "Little break~",
      bedSit: "Resting on the bed",
      bedLie: "Flopping on the bed~",
      cushion: "The cushion is so squishy",
      bedSleep: "Good night…",
    },
  },
};
export const INTERACTION_LINES = INTERACTION_LINES_BY_LANG[LANG];

// Shown in the speech bubble when a talk reply fails to arrive
// (the agent could not start, or never reported back in time).
const TALK_FAILURE_LINE_BY_LANG = {
  ja: "ごめんね、今うまく考えられなかった…もう一度話しかけてみて",
  en: "Sorry, I couldn't think of a reply just now… try talking to me again",
};
export const TALK_FAILURE_LINE = TALK_FAILURE_LINE_BY_LANG[LANG];

// Shown in the speech bubble when the voice toggle is switched
// on. Fixed lines are bubble-only (never the device voice), so
// the wording does not claim the line itself is audible.
const VOICE_ON_LINE_BY_LANG = {
  ja: "声オンにしたよ。これからは声でもお話しするね",
  en: "Voice is on — I'll talk out loud from now on",
};
export const VOICE_ON_LINE = VOICE_ON_LINE_BY_LANG[LANG];
