// Language detection and UI wording — the one place to edit the
// interface text. The display language follows the device's
// language setting (navigator.languages / navigator.language): if
// the first language starts with "ja" the UI is Japanese, otherwise
// English. No country information is obtained or used (no location
// based country detection / reverse geocoding); the current
// location is used only for the weather, never for the language.
//
// Fixed spoken lines (Japanese and English) live in lines.ts, and
// the AI talk prompts in server/src/prompts.ts; both switch on the
// LANG exported here (the server receives it from the client).
// Display names (config.ts) are shown as configured in both
// languages.

export type Lang = "ja" | "en";

/**
 * Decide the display language from a list of language tags (the
 * device's preferred languages, most preferred first). Only the
 * first tag counts: "ja…" means Japanese, anything else English.
 * With no argument it reads navigator.languages / navigator.language.
 */
export function detectLang(
  candidates?: readonly (string | null | undefined)[],
): Lang {
  const list =
    candidates ??
    (typeof navigator !== "undefined"
      ? [...(navigator.languages ?? []), navigator.language]
      : []);
  const first = list.find(
    (tag): tag is string => typeof tag === "string" && tag.length > 0,
  );
  return first?.toLowerCase().startsWith("ja") ? "ja" : "en";
}

/** Display language for this visit, fixed at load. */
export const LANG: Lang = detectLang();

/** Locale for date/time formatting, following LANG. */
export const LOCALE = LANG === "ja" ? "ja-JP" : "en-US";

const ja = {
  docTitle: "ホーム",
  weather: {
    clear: "晴れ",
    cloudy: "曇り",
    rain: "雨",
    snow: "雪",
    fog: "霧",
    thunder: "雷雨",
  },
  phase: {
    dawn: "夜明け前",
    day: "昼",
    dusk: "夕暮れ",
    night: "夜",
  },
  // keyboard diagnostic readout toggle (keyboardDiag.ts)
  diagToggleAria: "キーボード診断表示の切り替え",
  diagChipOn: "計測",
  diagChipOff: "OFF",
  // running-work card
  taskCheckAria: "メインチャットとサブチャットで実行中の作業を確認する",
  taskTitle: "実行中の作業",
  taskChecking: "確認中…",
  taskNotChecked: "まだ確認してないよ",
  taskAsOf: (time: string) => `${time} 時点・タップで更新`,
  taskTapToCheck: "タップで確認",
  // wave BGM / chat history toggles
  bgmStopAria: "波の音を止める",
  bgmPlayAria: "波の音を流す",
  historyOpenAria: "チャット履歴を開く",
  historyCloseAria: "チャット履歴を閉じる",
  historyTitle: "チャット履歴",
  historyWindowCloseAria: "履歴ウィンドウを閉じる",
  historyLoading: "読み込み中…",
  historyLoadFailed: "履歴を読み込めなかったよ",
  historyRetry: "もう一度読み込む",
  historyOwnerOnly: "チャット履歴は所有者だけが見られるよ",
  historyEmpty: "まだお話の履歴はないよ。",
  historyEmptyHint: "下の入力欄から話しかけてみて",
  nameTimeSeparator: "・",
  // chat button / talk input
  chatLabel: "チャット",
  talkEmptyError: "何か入力してね",
  talkCloseAria: "チャット入力を閉じる",
  talkFormAria: (characterName: string) => `${characterName}に話しかける`,
  talkPlaceholder: (characterName: string) =>
    `${characterName}に話しかけてみて`,
  talkMessageAria: (characterName: string) => `${characterName}へのメッセージ`,
  talkOpenAria: (characterName: string) =>
    `チャットを開いて${characterName}に話しかける`,
  talkSendAria: (characterName: string) => `${characterName}に送信する`,
  // room (Hero)
  roomAria: "キャラクターの部屋",
  roomCanvasAria:
    "海の見える大きな窓のある淡い青と白の部屋を、クリーム色のふわふわしたキャラクターが家具を避けて歩き回る3Dの部屋。床や家具をタップするとキャラクターがそこへ歩いて行く",
  webglFailed: "この端末では3Dの部屋を表示できなかったよ",
  modelMissing: "3Dモデルが見つからないよ。",
  modelMissingBeforePath: "自分で用意したGLBモデルを",
  modelMissingAfterPath: "に置いて、再ビルドしてね",
  weatherShowAria: "現在地の天気を表示する",
  weatherLoading: "天気を取得中…",
  weatherHere: "現在地の天気",
  // weather fetch failures, shown on the (retryable) weather button
  weatherDenied: "位置情報が未許可・再試行",
  weatherUnavailable: "位置を取得できない・再試行",
  weatherTimeout: "位置取得タイムアウト・再試行",
  weatherFetchFailed: "天気の取得に失敗・再試行",
  weatherRetryAria: "タップでもう一度取得する",
  // operation hint at the foot of the room: two fixed lines so it
  // never wraps to three on a phone (Hero joins them with the
  // separator on one line at wide width)
  hintLines: [
    "タップした場所へ歩くよ・家具タップで座る／寝る",
    "ドラッグで回す・キャラクター長押しでなでる",
  ],
  hintSeparator: "・",
};

const en: typeof ja = {
  docTitle: "Home",
  weather: {
    clear: "Clear",
    cloudy: "Cloudy",
    rain: "Rain",
    snow: "Snow",
    fog: "Fog",
    thunder: "Thunderstorm",
  },
  phase: {
    dawn: "before dawn",
    day: "daytime",
    dusk: "dusk",
    night: "night",
  },
  diagToggleAria: "Toggle the keyboard diagnostic readout",
  diagChipOn: "DIAG",
  diagChipOff: "OFF",
  taskCheckAria:
    "Check the work running in the main chat and sub chats",
  taskTitle: "Running work",
  taskChecking: "Checking…",
  taskNotChecked: "Not checked yet",
  taskAsOf: (time: string) => `As of ${time} · tap to update`,
  taskTapToCheck: "Tap to check",
  bgmStopAria: "Stop the wave sounds",
  bgmPlayAria: "Play wave sounds",
  historyOpenAria: "Open chat history",
  historyCloseAria: "Close chat history",
  historyTitle: "Chat history",
  historyWindowCloseAria: "Close the history window",
  historyLoading: "Loading…",
  historyLoadFailed: "Couldn't load the history",
  historyRetry: "Try again",
  historyOwnerOnly: "Only the owner can see the chat history",
  historyEmpty: "No conversation history yet.",
  historyEmptyHint: "Say hello from the input below",
  nameTimeSeparator: " · ",
  chatLabel: "Chat",
  talkEmptyError: "Type something first",
  talkCloseAria: "Close chat input",
  talkFormAria: (characterName: string) => `Talk to ${characterName}`,
  talkPlaceholder: (characterName: string) =>
    `Say something to ${characterName}`,
  talkMessageAria: (characterName: string) => `Message to ${characterName}`,
  talkOpenAria: (characterName: string) =>
    `Open chat and talk to ${characterName}`,
  talkSendAria: (characterName: string) => `Send to ${characterName}`,
  roomAria: "The character's room",
  roomCanvasAria:
    "A 3D room in pale blue and white with a large window overlooking the sea, where a cream-colored fluffy character walks around avoiding the furniture. Tap the floor or furniture and the character walks there",
  webglFailed: "The 3D room couldn't be displayed on this device",
  modelMissing: "I can't find the 3D model.",
  modelMissingBeforePath: "Place your own GLB model at ",
  modelMissingAfterPath: " and rebuild",
  weatherShowAria: "Show the weather where you are",
  weatherLoading: "Getting the weather…",
  weatherHere: "Local weather",
  weatherDenied: "Location not allowed · Retry",
  weatherUnavailable: "Location unavailable · Retry",
  weatherTimeout: "Location timed out · Retry",
  weatherFetchFailed: "Weather fetch failed · Retry",
  weatherRetryAria: "Tap to try again",
  hintLines: [
    "Tap a spot to walk · furniture to sit / lie down",
    "Drag to look around · long-press to pet",
  ],
  hintSeparator: " · ",
};

/** UI wording in the display language. */
export const UI = LANG === "ja" ? ja : en;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "15:48" in both languages (the room clock is 24-hour). */
export function formatTime(date: Date): string {
  return date.toLocaleTimeString(LOCALE, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** Month/day for the chat history, e.g. "12月29日" / "Dec 29". */
export function formatMonthDay(date: Date): string {
  if (LANG === "ja") return `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
}

/**
 * Current date/time label handed to the AI talk prompt, e.g.
 * "2026年12月29日 15:48（昼）" / "December 29, 2026 15:48 (daytime)".
 */
export function formatNowLabel(date: Date, phaseLabel: string): string {
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (LANG === "ja") {
    return (
      `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ` +
      `${time}（${phaseLabel}）`
    );
  }
  const day = date.toLocaleDateString(LOCALE, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return `${day} ${time} (${phaseLabel})`;
}
