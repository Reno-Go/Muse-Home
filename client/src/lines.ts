// Character lines (fixed phrases) — the one place to edit what the
// character says outside the AI talk replies. To change the
// character's tone or wording, edit this file only and rebuild; the
// selection logic (when each line is spoken) lives in scene.ts,
// Hero.tsx, room3d.ts, and App.tsx. AI reply tone is configured
// separately in server/src/prompts.ts, and names in config.ts.
//
// Lines that address the user take the display name (USER_NAME from
// config.ts) as an argument, so no real name is written here.

// Greetings / small talk by time of day (tap the character, opening).
export function phaseLines(userName: string) {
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
export const WEATHER_LINES = {
  clear: ["晴れてて気持ちいいね", "お出かけ日和だね"],
  cloudy: ["曇ってるけど、過ごしやすいね", "雲の形、見てるの好き"],
  rain: ["雨の音、落ち着くね", "傘、忘れないでね"],
  snow: ["雪だ…！積もるかな", "寒いから暖かくしてね"],
  fog: ["霧で外が真っ白だね", "足元に気をつけてね"],
  thunder: ["雷、ちょっと怖いね…", "おうちでゆっくりしよう"],
};

// Idle monologue by where the character is stopped (seated places and
// standing patrol spots). Spoken every few seconds while stopped.
export function placeLines(userName: string) {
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
export const PET_LINES = ["えへへ、くすぐったい", "なでなで、うれしい", "もっと…？", "あったかい手だね"];
export const DANCE_LINES = ["いくよ〜♪", "ダンス、ダンス♪", "ノってきた♪"];

// One-off reaction lines for taps, drags, and settling into a seat.
export const INTERACTION_LINES = {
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
};

// Shown in the speech bubble when an AI talk reply fails to generate.
export const TALK_FAILURE_LINE =
  "ごめんね、今うまく考えられなかった…もう一度話しかけてみて";
