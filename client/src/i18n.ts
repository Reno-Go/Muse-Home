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
function detectLang(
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
const LOCALE = LANG === "ja" ? "ja-JP" : "en-US";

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
  diagCloseAria: "計測ウィンドウを閉じる",
  diagChipOn: "計測",
  diagChipOff: "OFF",
  // talk round-trip timings, shown in the diagnostic readout
  talkTimingTitle: "会話の往復",
  talkTimingInference: "推論",
  talkTimingSpawn: "送信→起動",
  talkTimingAgent: "エージェント",
  talkTimingTts: "TTS生成",
  // two-class voice cache in the timings readout: pinned =
  // fixed phrase (unlimited), transient = ordinary reply
  // (bounded); hit/miss/bypass/unmeasured kept apart so a
  // pinned hit never reads as a fast generation
  talkTimingVoiceCache: "音声キャッシュ",
  talkTimingVoicePath: "音声経路",
  talkTimingVoiceDaemon: "デーモン",
  talkTimingVoiceInsurance: "保険キュー",
  talkTimingVoiceDevice: "端末音声",
  talkTimingVoicePending: "保険待ち",
  talkTimingVoiceNone: "音声オフ",
  talkTimingCachePinned: "定型",
  talkTimingCacheTransient: "通常",
  talkTimingCacheHit: "hit",
  talkTimingCacheMiss: "miss",
  talkTimingCacheBypass: "bypass",
  talkTimingCacheUnmeasured: "未計測",
  talkTimingWorkerWait: "ワーカー待ち",
  talkTimingWorkerGenerate: "ワーカー生成",
  talkTimingSave: "送信→保存",
  talkTimingPlayback: "保存→再生開始",
  talkTimingVoiceReady: "音声確定→再生開始",
  talkTimingTotal: "合計",
  talkTimingClientTotal: "端末計測 合計",
  talkTimingNone: "まだ計測なし",
  talkTimingVoiceFail: "音声失敗",
  // per-route round-trip readout: which route handled the
  // talk, plus the spans only that route has (choice wait,
  // real-light job) — see formatTalkTimings in App.tsx
  talkTimingRouteInference: "推論直行",
  talkTimingRouteFast: "高速照明",
  talkTimingRouteChoice: "選択経由",
  talkTimingRouteAgent: "エージェント",
  talkTimingRouteButtonOn: "ボタン点灯",
  talkTimingRouteButtonOff: "ボタン消灯",
  talkTimingRouteUnknown: "ルート不明",
  talkTimingChoiceShown: "送信→選択表示",
  talkTimingChoiceWait: "選択待ち",
  talkTimingChoiceToSave: "選択→保存",
  talkTimingLightJobStart: "送信→ジョブ開始",
  talkTimingLightJob: "リアルジョブ",
  talkTimingLightJobPending: "未完了",
  talkTimingLightJobFailed: "失敗",
  // light-button job round trip, shown apart from the talk
  lightJobTimingTitle: "照明ジョブ",
  lightJobTimingSet: "切り替え",
  lightJobTimingDiscover: "一覧取得",
  lightJobTimingSync: "手動同期",
  lightJobTimingAutoSync: "自動同期",
  lightJobTimingApproval: "開始→許可報告",
  lightJobTimingCommand: "報告→操作完了",
  lightJobTimingFinish: "開始→結果保存",
  lightJobTimingRunning: "実行中",
  // reload-vs-redraw diagnostic (reloadDiag.ts): boot count /
  // navigation type, light operation stamps, refetch and
  // render counts, WebGL quality tier and context loss
  reloadDiagTitle: "リロード切り分け",
  reloadDiagBoot: "起動",
  reloadDiagPrevBoot: "前回起動",
  reloadDiagVerdictReload: "再読み込み",
  reloadDiagVerdictNavigate: "通常起動",
  reloadDiagVerdictRestore: "復帰",
  reloadDiagVerdictReboot: "同一セッション再起動",
  reloadDiagOpStart: "操作開始",
  reloadDiagJobStart: "ジョブ起動",
  reloadDiagApproval: "許可報告",
  reloadDiagFinish: "完了",
  // where this boot sits against the latest operation (the
  // operation record survives a same-session reboot in
  // sessionStorage, so the relation can still be read after
  // the page was re-read mid-operation or just after it)
  reloadDiagRelation: "起動関係",
  reloadDiagBeforeOp: "操作前起動",
  reloadDiagDuringOp: "操作中再起動",
  reloadDiagAfterFinish: "完了後再起動",
  reloadDiagNoOp: "操作記録なし",
  reloadDiagBootToOp: "起動→操作",
  reloadDiagOpToBoot: "操作→起動",
  reloadDiagBootToFinish: "起動→完了",
  reloadDiagFinishToBoot: "完了→起動",
  reloadDiagUnfinished: "未完了",
  reloadDiagRestored: "再起動前記録を復元",
  reloadDiagRefetch: "再取得",
  reloadDiagRenders: "再描画",
  reloadDiagQuality: "画質段階",
  reloadDiagQualityChanged: "変更",
  reloadDiagContextLost: "GL喪失",
  reloadDiagJournal: "直近イベント",
  reloadDiagLastAlive: "最終生存",
  reloadDiagPrevAlive: "前回ページ",
  reloadDiagBootDetail: "起動詳細",
  // performance governor (perfGovernor.ts): fixed reason code,
  // initial/current tier, target fps, frame avg/p95, init and
  // first-frame times; longtask/heap/context-loss stay on the
  // boot-detail and quality lines above
  reloadDiagPerf: "性能ガバナー",
  reloadDiagPerfReason: "判定",
  reloadDiagPerfInitTier: "初期段階",
  reloadDiagPerfTargetFps: "目標fps",
  reloadDiagPerfLight: "軽量",
  reloadDiagPerfFrame: "フレーム",
  reloadDiagPerfInit: "初期化",
  reloadDiagPerfFirstFrame: "初回フレーム",
  // latest background-agent completion against this boot
  // (reloadDiag.ts): kind, start / result save / bridge-inv
  // arrival / first client sighting, each with its offset
  // from the boot, and which of the three orderings it is
  reloadDiagAgentRelation: "背景エージェント完了関係",
  reloadDiagAgentKindLight: "照明",
  reloadDiagAgentKindChat: "チャット",
  reloadDiagAgentKindTask: "作業確認",
  reloadDiagAgentStart: "開始",
  reloadDiagAgentSave: "結果保存",
  reloadDiagAgentSeen: "結果観測",
  reloadDiagAgentBridge: "bridge-inv到着",
  reloadDiagAgentNone: "記録なし",
  reloadDiagAgentBeforeSeen: "bridge-inv後・結果観測前に起動",
  reloadDiagAgentSaveBeforeSeen: "結果保存後・観測前に起動（bridge記録なし）",
  reloadDiagAgentAfterSeen: "結果観測・画面反映後に起動",
  reloadDiagAgentBridgeOnly: "bridge-inv後に起動（結果保存は未確認）",
  reloadDiagAgentNoRecent: "直近の背景エージェント完了なし",
  // isolation experiment toggles in the measurement window
  // (default off; see reloadDiag.ts header)
  diagExpB: "切替実験B 無効化反映を2秒集約",
  diagExpC: "切替実験C 計測表示更新を停止",
  diagIsoTitle: "3切り分け実験（手動・所有者のみ）",
  diagIsoA: "A 前景無効化のみ",
  diagIsoALights: "A lights",
  diagIsoAChatLights: "A 履歴+lights",
  diagIsoATask: "A 作業状態",
  diagIsoANote: "talkReplyは実在しないIDを使わないため含めない",
  diagIsoB: "B 背景エージェント完了",
  diagIsoBNone: "B 無効化なし",
  diagIsoBMin: "B 最小キー",
  diagIsoBCurrent: "B 現行キー",
  diagIsoC: "C 前景保存+現行キー",
  diagIsoCNote: "最終同期時刻が更新され次回自動同期が遅れる場合あり",
  diagIsoRunning: "実行中…",
  diagIsoDone: "完了を観測",
  diagIsoFailed: "開始できなかった",
  // running-work card
  taskCheckAria: "メインチャットとサブチャットで実行中の作業を確認する",
  taskTitle: "実行中の作業",
  taskChecking: "確認中…",
  taskNotChecked: "まだ確認してないよ",
  taskAsOf: (time: string) => `${time} 時点・タップで更新`,
  taskTapToCheck: "タップで確認",
  // wave BGM / voice / chat history toggles
  bgmStopAria: "波の音を止める",
  bgmPlayAria: "波の音を流す",
  voiceOffAria: (characterName: string) => `${characterName}の声を止める`,
  voiceOnAria: (characterName: string) => `${characterName}の声を出す`,
  // shown while a reply voice is parked behind "…" waiting for a
  // tap to unlock playback (page reloaded before it could play)
  parkedVoiceHint: "タップで音声を再生",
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
  // approval guidance window: shown only when the agent's
  // pre-operation approval report stands for a few seconds (a
  // permission card is very likely waiting in the main chat);
  // closes by itself when the operation returns
  approvalTitle: "許可の確認をお願い",
  approvalBody:
    "操作のために、メインチャットに許可カードが出ているかもしれないよ。メインチャットを開いて、内容を確認して許可してね。",
  approvalAutoClose:
    "操作が終わって結果が返ってきたら、このウィンドウは自動で閉じるよ。",
  approvalClose: "分かった",
  approvalCloseAria: "許可案内ウィンドウを閉じる",
  // light choice window: the chat asked for a light on/off
  // but did not say which circuit, so the user picks instead
  // of the character guessing
  lightChoiceTitleOn: "どの電気をつける？",
  lightChoiceTitleOff: "どの電気を消す？",
  lightChoiceCancel: "やめる",
  lightChoiceFailed: "うまくいかなかったよ。もう一度選んでね",
  // light window: four room circuits + HomeKit real link
  lightOpenAria: "電気ウィンドウを開く",
  lightCloseAria: "電気ウィンドウを閉じる",
  lightTitle: "電気",
  lightWindowCloseAria: "電気ウィンドウを閉じる",
  lightBed: "ベッドライト",
  lightSofa: "ソファーライト",
  lightFloor: "フロアランプ",
  lightMain: "照明",
  lightAll: "全部",
  lightOn: "オン",
  lightOff: "オフ",
  lightSomeOn: "一部オン",
  lightToggleAria: (name: string) => `${name}を切り替える`,
  lightLinkedCount: (n: number) => `HomeKit ${n}件`,
  lightNoLink: "対象なし",
  lightRealLink: "リアル連動",
  lightRealLinkHint:
    "オンの間、部屋の電気に合わせて紐づけたHomeKitの照明も切り替わるよ。リアルで切り替えた時も、同期で部屋に反映されるよ",
  lightOperating: "リアルの照明を操作中…",
  lightDiscovering: "HomeKitの照明を取得中…",
  lightSyncing: "リアルの状態を確認中…",
  lightBusy: "今ほかの電気操作をしてるから、少し待ってね",
  lightStartFailed: "操作を始められなかったよ",
  lightNoLinksHint:
    "リアル連動はオンだけど、この電気にはHomeKit照明が紐づいてないよ。ランプの行を開いて紐づけてね",
  // a light belongs to one circuit only: why a candidate is disabled
  lightLinkedTo: (name: string) => `${name}に紐づけ済み`,
  lightLinkConflict: "すでに紐づけ済みだから追加できないよ",
  // header button: pull the light list in from HomeKit (discovery),
  // not the manual bidirectional sync — that button is in the sync area below
  lightReflectHomeKit: "HomeKitを反映",
  lightNoAccessories:
    "まだHomeKitの照明を取得してないよ。右上の「HomeKitを反映」で取得すると、各ランプの行から紐づけを選べるよ",
  lightLinkListAria: (name: string) => `${name}の紐づけ一覧を開閉する`,
  lightLinkToggleAria: (accessory: string, name: string) =>
    `${accessory}を${name}に紐づける`,
  lightAccessoryOn: "オン",
  lightAccessoryOff: "オフ",
  lightAccessoryUnreachable: "到達不可",
  lightSync: "双方向同期",
  lightSyncInterval: "双方向同期の間隔",
  lightSyncIntervalHint:
    "ホームを開いている間、この間隔でリアルの状態を確認して部屋に反映するよ",
  lightSyncMinutes: (n: number) => `${n}分`,
  lightSyncNow: "今すぐ同期",
  lightLastSync: (time: string) => `最終同期 ${time}`,
  lightNotSynced: "まだ同期してないよ",
  lightOwnerOnly:
    "リアル連動と設定は所有者だけが使えるよ。部屋の電気だけ切り替えられるよ",
  lightLoadFailed: "電気の状態を読み込めなかったよ",
  lightRetry: "もう一度読み込む",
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
  diagCloseAria: "Close the diagnostic window",
  diagChipOn: "DIAG",
  diagChipOff: "OFF",
  talkTimingTitle: "Talk round trip",
  talkTimingInference: "inference",
  talkTimingSpawn: "send→spawn",
  talkTimingAgent: "agent",
  talkTimingTts: "TTS",
  talkTimingVoiceCache: "voice cache",
  talkTimingVoicePath: "voice path",
  talkTimingVoiceDaemon: "daemon",
  talkTimingVoiceInsurance: "insurance queue",
  talkTimingVoiceDevice: "device voice",
  talkTimingVoicePending: "insurance pending",
  talkTimingVoiceNone: "voice off",
  talkTimingCachePinned: "pinned",
  talkTimingCacheTransient: "transient",
  talkTimingCacheHit: "hit",
  talkTimingCacheMiss: "miss",
  talkTimingCacheBypass: "bypass",
  talkTimingCacheUnmeasured: "unmeasured",
  talkTimingWorkerWait: "worker wait",
  talkTimingWorkerGenerate: "worker generate",
  talkTimingSave: "send→save",
  talkTimingPlayback: "save→playback",
  talkTimingVoiceReady: "voice settled→playback",
  talkTimingTotal: "total",
  talkTimingClientTotal: "client total",
  talkTimingNone: "no timing yet",
  talkTimingVoiceFail: "voice failed",
  talkTimingRouteInference: "inference",
  talkTimingRouteFast: "fast light",
  talkTimingRouteChoice: "choice",
  talkTimingRouteAgent: "agent",
  talkTimingRouteButtonOn: "button on",
  talkTimingRouteButtonOff: "button off",
  talkTimingRouteUnknown: "route unknown",
  talkTimingChoiceShown: "send→choice shown",
  talkTimingChoiceWait: "choice wait",
  talkTimingChoiceToSave: "choice→save",
  talkTimingLightJobStart: "send→job start",
  talkTimingLightJob: "real-light job",
  talkTimingLightJobPending: "running",
  talkTimingLightJobFailed: "failed",
  lightJobTimingTitle: "Light job",
  lightJobTimingSet: "switch",
  lightJobTimingDiscover: "discover",
  lightJobTimingSync: "manual sync",
  lightJobTimingAutoSync: "auto sync",
  lightJobTimingApproval: "start→approval report",
  lightJobTimingCommand: "report→command done",
  lightJobTimingFinish: "start→result save",
  lightJobTimingRunning: "running",
  reloadDiagTitle: "Reload check",
  reloadDiagBoot: "boot",
  reloadDiagPrevBoot: "prev boot",
  reloadDiagVerdictReload: "reload",
  reloadDiagVerdictNavigate: "navigate",
  reloadDiagVerdictRestore: "restore",
  reloadDiagVerdictReboot: "same-session reboot",
  reloadDiagOpStart: "op start",
  reloadDiagJobStart: "job start",
  reloadDiagApproval: "approval report",
  reloadDiagFinish: "finished",
  reloadDiagRelation: "boot relation",
  reloadDiagBeforeOp: "boot before op",
  reloadDiagDuringOp: "reboot during op",
  reloadDiagAfterFinish: "reboot after finish",
  reloadDiagNoOp: "no op recorded",
  reloadDiagBootToOp: "boot→op",
  reloadDiagOpToBoot: "op→boot",
  reloadDiagBootToFinish: "boot→finish",
  reloadDiagFinishToBoot: "finish→boot",
  reloadDiagUnfinished: "unfinished",
  reloadDiagRestored: "restored pre-reboot record",
  reloadDiagRefetch: "refetch",
  reloadDiagRenders: "renders",
  reloadDiagQuality: "quality tier",
  reloadDiagQualityChanged: "changed",
  reloadDiagContextLost: "GL lost",
  reloadDiagJournal: "recent events",
  reloadDiagLastAlive: "last alive",
  reloadDiagPrevAlive: "prev page",
  reloadDiagBootDetail: "boot detail",
  reloadDiagPerf: "perf governor",
  reloadDiagPerfReason: "reason",
  reloadDiagPerfInitTier: "initial tier",
  reloadDiagPerfTargetFps: "target fps",
  reloadDiagPerfLight: "lightweight",
  reloadDiagPerfFrame: "frame",
  reloadDiagPerfInit: "init",
  reloadDiagPerfFirstFrame: "first frame",
  // latest background-agent completion against this boot
  // (see the Japanese labels above)
  reloadDiagAgentRelation: "agent completion vs boot",
  reloadDiagAgentKindLight: "light",
  reloadDiagAgentKindChat: "chat",
  reloadDiagAgentKindTask: "task check",
  reloadDiagAgentStart: "start",
  reloadDiagAgentSave: "result saved",
  reloadDiagAgentSeen: "result seen",
  reloadDiagAgentBridge: "bridge-inv arrived",
  reloadDiagAgentNone: "none recorded",
  reloadDiagAgentBeforeSeen: "boot after bridge-inv, before result seen",
  reloadDiagAgentSaveBeforeSeen:
    "boot after result saved, before seen (no bridge recorded)",
  reloadDiagAgentAfterSeen: "boot after result seen / reflected",
  reloadDiagAgentBridgeOnly:
    "boot after bridge-inv (result save unconfirmed)",
  reloadDiagAgentNoRecent: "no recent agent completion",
  diagExpB: "Toggle B coalesce invalidation 2s",
  diagExpC: "Toggle C freeze readout updates",
  diagIsoTitle: "3-way isolation (manual, owner only)",
  diagIsoA: "A foreground invalidation only",
  diagIsoALights: "A lights",
  diagIsoAChatLights: "A history+lights",
  diagIsoATask: "A task status",
  diagIsoANote: "talkReply omitted (no fake request id)",
  diagIsoB: "B background-agent completion",
  diagIsoBNone: "B no invalidation",
  diagIsoBMin: "B minimal key",
  diagIsoBCurrent: "B current keys",
  diagIsoC: "C foreground save + current keys",
  diagIsoCNote: "updates last-sync time; next auto sync may be delayed",
  diagIsoRunning: "Running…",
  diagIsoDone: "Completion observed",
  diagIsoFailed: "Could not start",
  taskCheckAria:
    "Check the work running in the main chat and sub chats",
  taskTitle: "Running work",
  taskChecking: "Checking…",
  taskNotChecked: "Not checked yet",
  taskAsOf: (time: string) => `As of ${time} · tap to update`,
  taskTapToCheck: "Tap to check",
  bgmStopAria: "Stop the wave sounds",
  bgmPlayAria: "Play wave sounds",
  voiceOffAria: (characterName: string) => `Mute ${characterName}'s voice`,
  voiceOnAria: (characterName: string) => `Turn on ${characterName}'s voice`,
  parkedVoiceHint: "Tap to play the voice",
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
  approvalTitle: "Please check the approval",
  approvalBody:
    "A permission card may be waiting in the main chat for this operation. Please open the main chat, review it, and approve it there.",
  approvalAutoClose:
    "This window will close by itself once the operation finishes and the result comes back.",
  approvalClose: "Got it",
  approvalCloseAria: "Close the approval guidance window",
  lightChoiceTitleOn: "Which light should I turn on?",
  lightChoiceTitleOff: "Which light should I turn off?",
  lightChoiceCancel: "Never mind",
  lightChoiceFailed: "That didn't work. Please pick again",
  lightOpenAria: "Open the light window",
  lightCloseAria: "Close the light window",
  lightTitle: "Lights",
  lightWindowCloseAria: "Close the light window",
  lightBed: "Bed light",
  lightSofa: "Sofa light",
  lightFloor: "Floor lamp",
  lightMain: "Main light",
  lightAll: "All lights",
  lightOn: "On",
  lightOff: "Off",
  lightSomeOn: "Some on",
  lightToggleAria: (name: string) => `Toggle ${name}`,
  lightLinkedCount: (n: number) => `${n} HomeKit`,
  lightNoLink: "No target",
  lightRealLink: "Real link",
  lightRealLinkHint:
    "While on, the linked HomeKit lights switch together with the room lights, and real switches are reflected back by sync",
  lightOperating: "Switching the real lights…",
  lightDiscovering: "Getting HomeKit lights…",
  lightSyncing: "Checking the real lights…",
  lightBusy: "Another light operation is running; give it a moment",
  lightStartFailed: "Couldn't start the operation",
  lightNoLinksHint:
    "Real link is on, but no HomeKit light is linked to this circuit yet. Open the lamp row to link one",
  lightLinkedTo: (name: string) => `Already linked to ${name}`,
  lightLinkConflict: "That light is already linked, so it cannot be added",
  // header button: pull the light list in from HomeKit (discovery),
  // not the manual bidirectional sync — that button is in the sync area below
  lightReflectHomeKit: "Update from HomeKit",
  lightNoAccessories:
    "No HomeKit lights fetched yet. Fetch them with \"Update from HomeKit\" at the top-right to pick links from each lamp row",
  lightLinkListAria: (name: string) => `Show or hide links for ${name}`,
  lightLinkToggleAria: (accessory: string, name: string) =>
    `Link ${accessory} to ${name}`,
  lightAccessoryOn: "On",
  lightAccessoryOff: "Off",
  lightAccessoryUnreachable: "Unreachable",
  lightSync: "Two-way sync",
  lightSyncInterval: "Two-way sync interval",
  lightSyncIntervalHint:
    "While Home is open, the real state is checked at this interval and reflected in the room",
  lightSyncMinutes: (n: number) => `${n} min`,
  lightSyncNow: "Sync now",
  lightLastSync: (time: string) => `Last synced ${time}`,
  lightNotSynced: "Not synced yet",
  lightOwnerOnly:
    "Real link and settings are owner-only. You can still switch the room lights",
  lightLoadFailed: "Couldn't load the light state",
  lightRetry: "Try again",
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
