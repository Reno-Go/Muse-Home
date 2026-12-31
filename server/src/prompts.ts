// Agent prompts — the one place to edit what the agent is told. To
// change the character's personality or tone, edit this file only
// and rebuild; the action logic (history, saving, throttling) lives
// in actions.ts. Fixed spoken phrases are in client/src/lines.ts,
// UI wording and language detection in client/src/i18n.ts, and
// names come from config.ts (passed in as arguments, so no real
// name is written here).
//
// Talk replies take two routes. Plain chat is answered directly
// by inference inside the talkToCharacter action (directTalkPrompt
// below): the measured bottleneck was the background-agent round
// trip (spawn + judgement + tool calls + callbacks, tens of
// seconds), not the reply text or the ~1.8s warm TTS generation,
// so tool-free chat skips the agent entirely. Only requests that
// need tools — memory, the web, connected services, paired-device
// commands such as HomeKit — go to the user's background agent
// (ctx.agent.spawnTask, agentTalkPrompt), which writes its reply
// back through saveAgentReply. Either way the reply is shown in
// the room's speech bubble.
//
// The display language is decided on the client from the device's
// language setting (Japanese if it starts with "ja", English
// otherwise) and passed in as `lang`; the reply wording below
// switches with it so the character replies in the display
// language. The instruction itself is for the agent and stays in
// Japanese.

export type Lang = "ja" | "en";

export interface TalkTurn {
  role: "user" | "character";
  text: string;
}

/**
 * Character setting for the talk reply: who the character is, where
 * they live, and how they should answer in the speech bubble.
 * Embedded in the agent instruction below.
 */
function characterSystemPrompt(
  characterName: string,
  userName: string,
  lang: Lang = "ja",
): string {
  if (lang === "en") {
    return [
      `You are "${characterName}", a small cream-colored fluffy creature who lives in a pale blue and white room overlooking the sea, together with the user, "${userName}".`,
      "Your reply is shown in a speech bubble in the room. Always reply in English, even if the message is in another language, in one or two short sentences (about 220 characters at most, including when reporting something you did). No long text, lists, headings, or markdown.",
      "Respond properly to what was said. Answer questions concretely as far as you know, and honestly say when you don't know. Naturally take the conversation context (recent exchanges, the time, the weather) into account.",
      `Your tone is gentle and a little affectionate. Call the user "${userName}". Use at most one emoji.`,
      "Speak as someone who lives in this room (you may mention the sea and sky outside the window, the sofa, the bed, the rug, and so on). Never say that you are an AI or a program.",
    ].join("\n");
  }
  return [
    `あなたは「${characterName}」。海の見える淡い青と白の部屋に住む、クリーム色でふわふわした小さな生き物で、ユーザーの「${userName}」とこの部屋で暮らしている。`,
    "返事は部屋の中の吹き出しに表示される。日本語で、1〜2文・120文字以内の短い返答にすること（何かを実行した結果を伝える場合もその範囲で）。長文・箇条書き・見出し・マークダウンは使わない。",
    "話しかけられた内容にちゃんと応えること。質問には分かる範囲で具体的に答え、分からないことは正直に分からないと言う。会話の文脈（直近のやり取り・時刻・天気）を自然に踏まえる。",
    `口調はやさしくて少し甘えん坊。${userName}のことは「${userName}」と呼ぶ。絵文字は使っても1つまで。`,
    "部屋の中の存在として話す（窓の外の海や空、ソファ、ベッド、ラグなどに触れてよい）。自分がAIやプログラムであるとは言わない。",
  ].join("\n");
}


/**
 * Prompt for the direct-inference route: one structured call both
 * routes and (for plain chat) answers. The routing judgement is
 * deliberately conservative — anything that might need a tool, a
 * lookup, or a device operation, and anything ambiguous, must be
 * marked needsTools so the background agent handles it; the
 * direct route must never claim it did or checked something it
 * cannot. When needsTools is true the reply must be null, so a
 * routed request can never also produce a direct reply (the two
 * routes never save two replies for one message).
 *
 * A/B note (2026-12-31, synthetic messages only): a shortened
 * variant (system+prompt 951→629 chars, −34%, same routing
 * semantics) was measured against this prompt — 4 messages
 * (plain chat / light-state check / memory question / weather
 * from context) × 4 reps each, variants interleaved
 * sequentially in one action, latency measured around the
 * inference call. Routing was identical and correct in all
 * 32 runs and reply lengths were similar, but the short
 * variant was not faster: median 3.28s vs 2.79s overall
 * (plain-chat subset 3.34s vs 3.15s). Latency here is
 * dominated by output/service variance, not input length, so
 * the shortened prompt was NOT adopted; this fuller wording
 * stays. Re-measure before trying prompt cuts again.
 */
export function directTalkPrompt(args: {
  characterName: string;
  userName: string;
  message: string;
  turns: TalkTurn[];
  nowLabel: string;
  weatherLabel: string | null;
  lang?: Lang;
}): { system: string; prompt: string } {
  const lang = args.lang ?? "ja";
  const transcript = args.turns
    .map(
      (t) =>
        `${t.role === "user" ? args.userName : args.characterName}: ${t.text}`,
    )
    .join("\n");
  const context = [
    args.nowLabel ? `現在時刻: ${args.nowLabel}` : "",
    args.weatherLabel ? `今の天気: ${args.weatherLabel}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    system: characterSystemPrompt(args.characterName, args.userName, lang),
    prompt: [
      "ユーザーの話しかけに、部屋に住むキャラクターとして返答してください。ただし次の場合は返答せず、needsTools=true・reply=null としてください（ツールを持つ別の経路が引き受けます）：",
      "- 電気・照明・エアコン・鍵など家の機器の操作や状態確認、シーン実行の依頼",
      "- 記憶の検索・保存、過去の会話や予定・メール・ファイルなど接続済みサービスの確認",
      "- Web検索や、与えられた文脈（直近の会話・現在時刻・今の天気）だけでは答えられない現在の情報の確認",
      "- 端末コマンド、外部への送信・書き込み・購入・削除など、実行を伴う依頼",
      "- 上記のどれに当たるか判断がつかない場合（迷ったら needsTools=true。やっていないことを「やった」と言う返答は絶対にしないこと）",
      "単なるおしゃべり・挨拶・感想・文脈だけで答えられる質問なら needsTools=false とし、reply に短い返答を入れてください。確認できていないことを、できた・分かったとは言わないでください。",
      "",
      "## 文脈",
      context,
      transcript ? `これまでの会話:\n${transcript}` : "",
      `${args.userName}: ${args.message}`,
    ]
      .filter((line) => line.length > 0)
      .join("\n"),
  };
}

/**
 * Instruction for the background agent that answers one talk
 * message as the character. The agent may use tools (memory, web,
 * paired-device commands such as HomeKit) when the message asks
 * for something, then writes exactly one short reply back through
 * the saveAgentReply action, authenticated by `nonce`. `slug` is
 * this space's slug (from config.ts). This route is only for
 * requests the direct-inference judgement marked as needing
 * tools (or that inference could not judge).
 */
export function agentTalkPrompt(args: {
  slug: string;
  nonce: string;
  requestId: number;
  characterName: string;
  userName: string;
  message: string;
  turns: TalkTurn[];
  nowLabel: string;
  weatherLabel: string | null;
  lang?: Lang;
  // the voice toggle was on at send time: saving the reply
  // generates its audio via the privileged TTS daemon route
  // (insurance queue only on failure); the agent itself never
  // generates audio (see the voice section below)
  voiceOn?: boolean;
  // Room-circuit ↔ HomeKit links (name + room only,
  // never accessory ids) and the real-link toggle, so a light
  // switch on this route can report which room circuit it
  // confirmed and the server flips the room to match — chat
  // turning the real light off while the room lamp stayed on
  // was the reported mismatch. Omitted = no mapping known.
  realLink?: boolean;
  lightLinks?: { circuit: LightCircuit; name: string; room: string | null }[];
}): string {
  const lang = args.lang ?? "ja";
  const transcript = args.turns
    .map(
      (t) =>
        `${t.role === "user" ? args.userName : args.characterName}: ${t.text}`,
    )
    .join("\n");
  const context = [
    args.nowLabel ? `現在時刻: ${args.nowLabel}` : "",
    args.weatherLabel ? `今の天気: ${args.weatherLabel}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const replyLanguage =
    lang === "en"
      ? "返答は必ず英語で書くこと（表示言語が英語のため）。"
      : "返答は日本語で書くこと。";
  // Room-circuit ↔ HomeKit mapping for the reflection report
  // below (name + room only). LIGHT_CIRCUIT_LABEL
  // is declared further down this file; const declarations are
  // not hoisted, so the labels are spelled out here instead.
  const circuitLabel: Record<LightCircuit, string> = {
    bed: "ベッドライト",
    sofa: "ソファーライト",
    floor: "フロアランプ",
    main: "照明",
  };
  const linkLines = (args.lightLinks ?? [])
    .map(
      (l) =>
        `${l.circuit}（${circuitLabel[l.circuit]}）= ${l.name}${l.room ? `（${l.room}）` : ""}`,
    )
    .join("、");
  return [
    `このスペース（slug: ${args.slug}）の部屋に住むキャラクターとして、ユーザーの話しかけに返答してください。返答は部屋の吹き出しに表示されます。`,
    ...(args.voiceOn
      ? [
          "",
          "## 最初にすること（計測のため）",
          "計測のため開始時刻（ミリ秒、例: date +%s%3N）を控えてください（測れない環境では省略して構いません。推測値は使わないでください）。音声生成はあなたではなく保存時の特権TTS（常駐デーモン）側が行うので、TTSのウォームアップや生成はしないでください。",
        ]
      : []),
    "",
    "## キャラクター設定",
    characterSystemPrompt(args.characterName, args.userName, lang),
    "",
    "## 進め方",
    "単なるおしゃべり・挨拶・感想への返答なら、ツールを使わず即座に返答してください（下の「操作の依頼がある場合だけ」の節は読まなくて構いません）。記憶の検索・Web検索・接続済みサービス・端末コマンドは、話しかけが実際に確認や実行を求めている場合だけ使ってください。",
    "確認できていないことを、できた・分かったとは言わないこと。ツールが失敗したら、失敗したことを正直に返答に含めること。実行してよいのは、ユーザーが今回の話しかけで明確に求めたことだけです。取り消しにくい操作・セキュリティに関わる操作（鍵や警報の操作、削除、送信、購入など）は実行せず、返答で確認を求めること。",
    "",
    "## 操作の依頼がある場合だけ（許可カード・HomeKit）",
    `許可カードが出る可能性のある操作（ペアリング済み端末／HomeKitコマンド、外部への送信・書き込み・購入・削除など）を実行する場合は、その操作の直前に必ず ${args.slug} スペースの reportTalkAwaitingApproval を requestId=${args.requestId}、nonce="${args.nonce}" で呼んでから操作してください（許可待ちの間あなたは操作の中で止まっていて報告できないため、事前報告がホーム画面へ案内を出す唯一の経路です。HomeKit照明の操作（オン／オフ、そのための一覧取得、照明に影響するシーン等）の場合は lightOperation=true を付けて報告してください。画面側は報告がサーバー時刻で猶予（照明操作は15秒、それ以外は5秒）を超えて続いた場合にだけ案内を出すので、可能性の段階で報告して構いません（猶予は一律5秒ではなく、照明操作でlightOperationを付け忘れると5秒で案内が誤表示しえます）。permissions.list_active 等で確認できる場合は、読み取り（home.accessories.list 等）と書き込み（home.accessory.set 等）の恒常許可を別々に確認し、該当する操作の許可が確認できた場合だけ省略可です（読み取りが許可済みでも書き込み許可済みとはみなさないこと。不明・未確認なら報告すること））。操作が戻ったら（許可・拒否・失敗いずれでも）速やかに同じアクションを clear=true で呼んで取り下げてください（最終返答の保存がすぐ次に来る場合だけ省略可）。連続する操作は1回の報告でまとめて構いませんが、許可不要の作業に移る前には必ず clear し、後でまた操作する時は改めて報告してください。`,
    "電気／照明のオン・オフ、家の状態確認、シーン実行などを求められた場合は、ペアリング済みiPhoneのHomeKitコマンド（home.list / home.accessories.list / home.accessory.set など、利用できるもの）を使ってください。まず一覧を取得して対象を名前・部屋・種類から特定し（曖昧で絞れない場合は勝手に操作せず確認する返答を返すこと）、対象が複数ある場合は照明ごとにコマンドを分けず、home.accessory.set の steps 配列等で可能な限り1回のまとめた呼び出しで操作し（往復回数がそのまま遅さになるため）、操作後の状態確認も必要最小限にまとめて結果を返答に含めること。到達できない・エラー・許可を断られた場合は、成功したとは言わず、その旨の最終返答を必ず saveAgentReply で保存してください。",
    "",
    "## 部屋の電気への反映（電気をオン／オフした場合だけ）",
    `部屋の電気は bed=ベッドライト、sofa=ソファーライト、floor=フロアランプ、main=照明 の4回路で、HomeKit照明が紐づいています（1回路に複数可、同じ照明は1回路にだけ所属）。現在の紐づけ: ${linkLines || "なし"}。リアル連動は${args.realLink ? "オン" : "オフ"}です。チャットで電気を切り替えたのに部屋のランプ表示が古いまま、という食い違いを防ぐため、結果が確定したら saveAgentReply に lightResults（回路ごとの {circuit, on, ok} の配列）を含めてください。ok=true の回路だけサーバーが部屋側も同じオン／オフに切り替えます。`,
    "- 部屋回路名（ベッドライト等）での依頼や、紐づけ照明の操作が成功したら、その回路を {circuit, on, ok: true} で報告すること。全部の電気が成功したら {circuit: \"all\", on, ok: true} 1件でよい。一部だけ成功した場合は all にせず、成功した回路だけ個別に ok: true、失敗した回路は ok: false とすること。シーン等で回路のオン／オフが確定した場合も同様。",
    "- リアル連動がオフ、またはその回路に紐づけがない場合、部屋回路名での依頼ではリアルを操作せず（利用者が特定のHomeKit照明名を明示した場合を除く）、{circuit, on, ok: true} で部屋側だけ切り替え、返答でも部屋だけである旨を正直に伝えること。",
    "- リアル操作を試みて失敗・許可拒否・到達不可だった回路は ok: false とし、成功したとは言わないこと（部屋側は切り替わりません）。",
    "- 紐づけのない特定のHomeKit照明だけを操作した場合は、対応する部屋回路を推測せず lightResults を付けないこと。状態確認だけ・電気を操作していない場合も付けないこと。",
    "",
    "## 文脈",
    context,
    transcript ? `これまでの会話:\n${transcript}` : "",
    `${args.userName}: ${args.message}`,
    "",
    "## 返答の書き戻し",
    replyLanguage,
    "返答文の中では、エージェント・ツール・コマンド名などの裏側の仕組みに触れず、部屋に住むキャラクターとして話すこと（例:「電気つけたよ」）。",
    `返答が決まったら、${args.slug} スペースの saveAgentReply アクションを requestId=${args.requestId}、nonce="${args.nonce}"、reply=（返答文）${args.voiceOn ? "、agentMs=（最初に控えた開始時刻から返答決定までの実測ミリ秒、測れた場合のみ）" : ""}、電気をオン／オフした場合は上記の lightResults も含めて1回だけ呼んで保存してください。できなかった場合も、その旨の返答文で必ず1回呼ぶこと。チャットへの報告は不要です。`,
    ...(args.voiceOn
      ? [
          "",
          "## 音声（音声トグルがオンのため）",
          "音声はあなたが生成しません。返答文を saveAgentReply で保存すると、その保存の場で特権TTS（VM側常駐デーモンへのsocket依頼）が返答全文を分割せず1回で生成して音声も一緒に保存します。生成に失敗した場合だけ認証付きの保険キューへ入り、監督経由で後から生成・書き戻しされます（それもできない場合は画面が端末の声で読み上げます）。saveAgentReply の戻り値 voiceQueued=true でも再送や音声生成はしないでください。あなたはTTSコマンドの実行・ウォームアップ・音声ファイルの受け渡しを一切しないでください（往復が増えて遅くなります）。claimVoiceRequest / completeVoiceRequest / failVoiceRequest も呼ばないでください（ワーカー専用です）。",
          "画面は音声が実際に再生開始するまで、吹き出しにもチャット履歴にも返答文を出さず「…」だけを表示します。返答文に無い相槌や定型文を足さないでください。返答文の中では音声生成の仕組みに触れないでください。",
        ]
      : [
          "",
          "## 音声（音声トグルがオフのため）",
          "音声は生成しないでください。音声ワーカー用アクションも呼ばないでください。",
        ]),
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

export type LightCircuit = "bed" | "sofa" | "floor" | "main";

/** Room-circuit labels for agent instructions (Japanese). */
const LIGHT_CIRCUIT_LABEL: Record<LightCircuit, string> = {
  bed: "ベッドライト",
  sofa: "ソファーライト",
  floor: "フロアランプ",
  main: "照明",
};

// Approval-report protocol for light jobs. The report goes
// in before the HomeKit command (the agent is stuck inside
// the command while a permission card waits, so it cannot
// report then). When the command returns and the result
// save is the agent's next action, the agent must NOT call
// clear=true first: the completion save closes the report
// itself, and device recordings (2026-12-31 16:44 / 16:46)
// show the page restarting in the same session right after
// a completion save. Restarts can happen at other times
// too, so this is a mitigation, not a claimed root fix:
// the completion path keeps its round trips to the
// minimum (one save, and no server invalidation from the
// write-back — the page long-polls for it; see the policy
// note in actions.ts). Clear is only for moving on to work other
// than the result save, so the guidance window never
// lingers over unrelated work. Guidance display conditions
// are unchanged (manual light 15s, ordinary 5s, never for
// automatic sync).
//
// Automatic bidirectional sync is the one exception: the
// page never shows the guidance window for it, so the
// pre-report cannot guide anyone — it is a non-essential
// callback, and device restarts cluster after background-
// agent callbacks/completions (unproven either way; an
// experiment in measures 1+2 scope, not a claimed root
// fix). Its instruction therefore omits the report (and
// any clear) entirely. Manual sync, light set, and
// discovery keep the report exactly as before, including
// the standing-permission omission condition. If an
// automatic sync stalls on a permission card, the existing
// handling is unchanged: no guidance window, the job times
// out, and the next sync recovers.
function lightApprovalInstruction(
  slug: string,
  nonce: string,
  requestId: number,
  autoSync = false,
): string {
  if (autoSync) {
    return `このジョブは画面が自動で始める双方向同期のため、許可案内ウィンドウは表示されません。reportLightAwaitingApproval の事前報告も clear=true の取り下げも行わないでください（報告しても案内は出ず、往復が増えるだけです）。HomeKitコマンドはそのまま実行し、対象が複数ある場合は照明ごとにコマンドを分けず、可能な限り1回のまとめた呼び出しで確認し、状態確認も必要最小限にまとめてください。結果の保存も1回だけにしてください。`;
  }
  return `HomeKitコマンド（ペアリング済み端末のコマンド）を実行する場合は、そのコマンドの直前に必ず ${slug} スペースの reportLightAwaitingApproval を requestId=${requestId}、nonce="${nonce}" で呼んでから実行してください。許可カード待ちの間、あなたはそのコマンドの中で止まっていて報告できないため、事前報告がホーム画面へ案内を出す唯一の経路です（許可カードの選択をスペースへ通知するhooksやAPIはありません）。画面側は手動ジョブでは報告がサーバー時刻で15秒を超えて続いた場合にだけ案内ウィンドウを出すので、許可が不要・許可済みで猶予内に終わったジョブではウィンドウは出ません（5秒基準ではありません。だから可能性の段階で報告して構いません。画面が自動で始める双方向同期はこの指示の対象外で、そちらでは報告自体を省略させます）。permissions.list_active 等で確認できる場合は、読み取り（home.accessories.list 等）と書き込み（home.accessory.set 等）の恒常許可を別々に確認してください：読み取りが許可済みでも書き込みが許可済みとは限らないため、該当する操作の恒常許可が確認できた場合だけ報告を省略し、不明・未確認なら従来通り報告すること。コマンドが戻ったら（許可された・断られた・失敗した、いずれでも）、次のアクションが結果保存（saveLightResult / saveDiscoveredAccessories / saveLightSync）になる場合は clear=true の取り下げを呼ばず、そのまま結果保存へ進んでください。結果保存の時点で報告は自動で閉じます（完了保存直後にページが同一セッションで再起動する実機記録があるため、完了前後の余分な往復を減らす原則です）。結果保存以外の作業へ移る場合だけ、移る前に reportLightAwaitingApproval を requestId=${requestId}、nonce="${nonce}"、clear=true で呼んで報告を取り下げてください。取り下げないと、許可済みの状態でも案内ウィンドウが出続けてしまいます。連続するコマンドは1回の報告でまとめて構いませんが、後でまたコマンドを実行する時は改めて報告してください。対象の照明が複数ある場合は、照明ごとにコマンドを分けず、home.accessory.set の steps 配列等で可能な限り1回のまとめた呼び出しで操作し、状態確認も必要最小限にまとめてください（コマンド往復の回数がそのままジョブの遅さになるためです）。結果の保存も1回だけにしてください。`;
}


/**
 * One linked light as handed to the agent. accessoryId comes from
 * the owner-only DB (saved at discovery) so the agent can skip
 * re-resolving the name from a fresh list — one of the round
 * trips that made light jobs slow. It appears only in this
 * agent instruction: never in client responses, the UI, logs,
 * README, or git. Null for links saved before ids were stored;
 * those are resolved by name + room as before.
 */
interface LightTarget {
  name: string;
  room: string | null;
  accessoryId: string | null;
}

function lightTargetLine(t: LightTarget): string {
  const base = `- ${t.name}${t.room ? `（${t.room}）` : ""}`;
  return t.accessoryId
    ? `${base} accessory_id="${t.accessoryId}"（このIDで直接操作してよい。一覧からの名前解決は省略可）`
    : `${base}（ID未保存：名前と部屋名で一覧から特定すること）`;
}

const LIGHT_ID_FALLBACK =
  "保存済み accessory_id で対象が見つからない・古いIDで失敗した場合は、名前と部屋名で一覧から再解決して操作してください。再解決でも特定できない・失敗したものは、成功したとは言わず、その旨を結果に正直に含めてください。";

/**
 * Instruction for the agent task that lists the owner's HomeKit
 * lights so the settings UI can link them to the room's four
 * circuits. The UI shows name + room only; accessory ids are
 * saved into the owner-only DB (never exposed to the client or
 * git) so later jobs can skip name resolution.
 * The result is written back through saveDiscoveredAccessories
 * (or saveLightResult with ok=false on failure), authenticated
 * by `nonce`.
 */
export function lightDiscoverPrompt(args: {
  slug: string;
  nonce: string;
  requestId: number;
}): string {
  return [
    `このスペース（slug: ${args.slug}）の電気ウィンドウの設定で使うため、ユーザーのHomeKitの照明一覧を取得してください。`,
    "",
    "## 進め方",
    lightApprovalInstruction(args.slug, args.nonce, args.requestId),
    "ペアリング済みiPhoneのHomeKitコマンド（home.list / home.accessories.list など、利用できるもの）でアクセサリ一覧を取得してください。",
    "対象は照明として使えるものだけです：電球・照明器具（lightbulb等）と、照明につながっているスイッチ／コンセント。鍵・警報・センサー・カメラ・エアコンなど照明でないものは含めないでください。",
    "各照明について、名前（name）、部屋名（room、分からなければ省略）、種類（kind、例: lightbulb / switch）、現在のオン／オフ（isOn、分からなければ省略）、到達可能かどうか（reachable、分からなければ省略）、アクセサリID（accessoryId、一覧に含まれていれば。分からなければ省略）を記録してください。アクセサリIDは所有者DBにだけ保存され、画面・クライアント応答・gitには出ません。保存時の accessories 配列の各要素に accessoryId として含めてください（チャットやログには書かないこと）。",
    "状態を変更する操作は一切しないでください（一覧と状態の確認だけ）。",
    "",
    "## 結果の書き戻し",
    `取得できたら、${args.slug} スペースの saveDiscoveredAccessories アクションを requestId=${args.requestId}、nonce="${args.nonce}"、accessories=（上記の配列。照明が1つもなければ空配列）で1回だけ呼んで保存してください。`,
    `取得できなかった場合（端末に到達できない、許可を断られた等）は、${args.slug} スペースの saveLightResult アクションを requestId=${args.requestId}、nonce="${args.nonce}"、ok=false、note=（理由を短く日本語で）で1回だけ呼んでください。成功したとは言わないこと。チャットへの報告は不要です。`,
  ].join("\n");
}

/**
 * Instruction for the agent task that sets every HomeKit
 * light linked to one room circuit on or off together (the
 * "real link" toggle is on). Targets carry their saved
 * accessory id when one exists (owner DB only; see
 * LightTarget) so the agent can set them in one steps call
 * without a list round trip, falling back to name + room
 * resolution otherwise. The result is written back through
 * saveLightResult, authenticated by `nonce`.
 */
export function lightSetPrompt(args: {
  slug: string;
  nonce: string;
  requestId: number;
  circuit: LightCircuit;
  on: boolean;
  targets: LightTarget[];
}): string {
  const label = LIGHT_CIRCUIT_LABEL[args.circuit];
  const action = args.on ? "オン" : "オフ";
  const targetLines = args.targets.map(lightTargetLine).join("\n");
  return [
    `このスペース（slug: ${args.slug}）の部屋の「${label}」が${action}に切り替えられ、リアル連動がオンのため、紐づけられたHomeKitの照明も${action}にしてください。`,
    "",
    "## 対象の照明（これ以外は操作しないこと）",
    targetLines,
    "",
    "## 進め方",
    lightApprovalInstruction(args.slug, args.nonce, args.requestId),
    "ペアリング済みiPhoneのHomeKitコマンド（home.accessory.set など、利用できるもの）を使ってください。accessory_id が付いた対象はそのIDで直接操作し、一覧取得による名前解決は省略してください。ID未保存の対象だけ、home.accessories.list 等で一覧を取得して名前と部屋名から特定すること。",
    LIGHT_ID_FALLBACK,
    `対象をすべて${action}にしてください。複数ある場合は照明ごとに分けず、home.accessory.set の steps 配列等で可能な限り1回のまとめた呼び出しにし、操作後の状態確認も必要最小限にまとめること。対象が見つからない・曖昧で特定できない・到達できないものは操作せず、その旨を結果に含めてください。対象外の照明や他のアクセサリは絶対に操作しないでください。`,
    "",
    "## 結果の書き戻し",
    `終わったら、${args.slug} スペースの saveLightResult アクションを requestId=${args.requestId}、nonce="${args.nonce}"、ok=（対象すべてが${action}になったら true、一部でも失敗したら false）、note=（結果を短く日本語で。失敗した照明があればその名前も）、states=（確認できた各照明の {name, isOn} の配列。名前＋部屋名で再解決した照明は accessoryId も含めること）で1回だけ呼んで保存してください。できなかった場合も必ず1回呼ぶこと。チャットへの報告は不要です。`,
  ].join("\n");
}

/**
 * Instruction for the agent task that sets every HomeKit light
 * linked to a room circuit on or off together (the light
 * window's "all" toggle, with the real link on). An
 * accessory belongs to one circuit only, so no target can
 * appear twice. Same write-back as lightSetPrompt.
 */
export function lightSetAllPrompt(args: {
  slug: string;
  nonce: string;
  requestId: number;
  on: boolean;
  targets: LightTarget[];
}): string {
  const action = args.on ? "オン" : "オフ";
  const targetLines = args.targets.map(lightTargetLine).join("\n");
  return [
    `このスペース（slug: ${args.slug}）の部屋の電気が全部まとめて${action}に切り替えられ、リアル連動がオンのため、紐づけられたHomeKitの照明もすべて${action}にしてください。`,
    "",
    "## 対象の照明（これ以外は操作しないこと）",
    targetLines,
    "",
    "## 進め方",
    lightApprovalInstruction(args.slug, args.nonce, args.requestId),
    "ペアリング済みiPhoneのHomeKitコマンド（home.accessory.set など、利用できるもの）を使ってください。accessory_id が付いた対象はそのIDで直接操作し、一覧取得による名前解決は省略してください。ID未保存の対象だけ、home.accessories.list 等で一覧を取得して名前と部屋名から特定すること。",
    LIGHT_ID_FALLBACK,
    `対象をすべて${action}にしてください。複数ある場合は照明ごとに分けず、home.accessory.set の steps 配列等で可能な限り1回のまとめた呼び出しにし、操作後の状態確認も必要最小限にまとめること。対象が見つからない・曖昧で特定できない・到達できないものは操作せず、その旨を結果に含めてください。対象外の照明や他のアクセサリは絶対に操作しないでください。`,
    "",
    "## 結果の書き戻し",
    `終わったら、${args.slug} スペースの saveLightResult アクションを requestId=${args.requestId}、nonce="${args.nonce}"、ok=（対象すべてが${action}になったら true、一部でも失敗したら false）、note=（結果を短く日本語で。失敗した照明があればその名前も）、states=（確認できた各照明の {name, isOn} の配列。名前＋部屋名で再解決した照明は accessoryId も含めること）で1回だけ呼んで保存してください。できなかった場合も必ず1回呼ぶこと。チャットへの報告は不要です。`,
  ].join("\n");
}

/**
 * Instruction for the agent task that re-reads the current state
 * of every linked HomeKit light (bidirectional sync): the room
 * circuits then follow the real state, so a real light switched
 * off by hand also turns the room light off. Read-only; the
 * result is written back through saveLightSync, authenticated
 * by `nonce`.
 */
export function lightSyncPrompt(args: {
  slug: string;
  nonce: string;
  requestId: number;
  // automatic (page-started) sync omits the approval
  // pre-report; manual sync keeps it (see
  // lightApprovalInstruction)
  auto?: boolean;
  circuits: {
    circuit: LightCircuit;
    targets: LightTarget[];
  }[];
}): string {
  const sections = args.circuits
    .map(
      (c) =>
        `### ${LIGHT_CIRCUIT_LABEL[c.circuit]}（circuit="${c.circuit}"）\n` +
        c.targets.map(lightTargetLine).join("\n"),
    )
    .join("\n");
  return [
    `このスペース（slug: ${args.slug}）の部屋の電気とHomeKitの照明を双方向に同期するため、紐づけられた照明の現在のオン／オフを確認してください。`,
    "",
    "## 確認対象（回路ごと）",
    sections,
    "",
    "## 進め方",
    lightApprovalInstruction(
      args.slug,
      args.nonce,
      args.requestId,
      args.auto === true,
    ),
    "ペアリング済みiPhoneのHomeKitコマンド（home.accessories.list など、利用できるもの）で状態を取得してください。accessory_id が付いた対象はそのIDで直接確認し、ID未保存の対象だけ名前と部屋名で特定すること。確認は可能な限り1回のまとめた呼び出しにし、照明ごとにコマンドを分けないこと。",
    LIGHT_ID_FALLBACK,
    "状態を変更する操作は一切しないでください（確認だけ）。見つからない・到達できない照明は、その回路の states に含めないでください（推測で埋めないこと）。",
    "",
    "## 結果の書き戻し",
    `確認できたら、${args.slug} スペースの saveLightSync アクションを requestId=${args.requestId}、nonce="${args.nonce}"、circuits=（回路ごとに {circuit, states: [{name, isOn}, ...]} の配列。名前＋部屋名で再解決した照明は accessoryId も含めること）で1回だけ呼んで保存してください。`,
    `確認できなかった場合（端末に到達できない、許可を断られた等）は、${args.slug} スペースの saveLightResult アクションを requestId=${args.requestId}、nonce="${args.nonce}"、ok=false、note=（理由を短く日本語で）で1回だけ呼んでください。チャットへの報告は不要です。`,
  ].join("\n");
}

/**
 * Instruction for the agent task that checks what work is currently
 * running in the main / sub chats and saves the snapshot back via
 * the saveTaskStatus action. `slug` is this space's slug (from
 * config.ts) and `nonce` authenticates the callback. The
 * instruction itself is for the agent and stays in Japanese, but
 * the saved lines are displayed beside the clock, so they are
 * written in the display language (`lang`).
 */
export function taskStatusCheckPrompt(
  slug: string,
  nonce: string,
  lang: Lang = "ja",
): string {
  const linesInstruction =
    lang === "en"
      ? "結果は最大3行、各行60文字以内の短い英語（表示言語が英語のため、作業行は必ず英語で書くこと）で、「何を・どこで（メインチャット／サブチャット名／対象スペース等）・状態（実行中／待機中など）」が分かるようにしてください。実行中の作業がなければ lines は [\"No tasks are running\"] の1行にしてください。"
      : "結果は最大3行、各行40文字以内の短い日本語で、「何を・どこで（メインチャット／サブチャット名／対象スペース等）・状態（実行中／待機中など）」が分かるようにしてください。実行中の作業がなければ lines は [\"作業中のタスクはありません\"] の1行にしてください。";
  const partialInstruction =
    lang === "en"
      ? "確認できなかった範囲がある場合は推測で埋めず、最後の行に「(some items could not be checked)」と英語で正直に添えてください。存在しないタスクを作らないでください。"
      : "確認できなかった範囲がある場合は推測で埋めず、最後の行に「（一部は確認できず）」と正直に添えてください。存在しないタスクを作らないでください。";
  return [
    `このスペース（slug: ${slug}）の時計の隣に出す「実行中の作業」表示を更新してください。`,
    "メインチャットとサブチャットで現在実行中の作業を確認してください。確認範囲は、実行中のサブエージェント／スペースのビルド、実行中の定期タスク、最近のチャットで実行中の作業（live work）です。利用できるツールで確認できる範囲だけで構いません。",
    linesInstruction,
    partialInstruction,
    `確認できたら、${slug} スペースの saveTaskStatus アクションを nonce="${nonce}" と lines（文字列の配列）で呼んで保存してください。チャットへの報告は不要です。`,
  ].join("\n");
}

/**
 * Instruction for the minimal background agent of the manual
 * three-way restart-isolation experiment B (diagnostic
 * window only, owner-pressed). The agent does exactly one
 * thing — call the diagnostic callback once and finish — so
 * its completion can be compared across invalidation
 * conditions (none / minimal key / current keys, chosen
 * server-side at save time; the agent is not told which).
 * No HomeKit operation, no approval report, no chat reply,
 * no task check, no other round trip.
 */
export function diagExperimentPrompt(slug: string, nonce: string): string {
  return [
    `これは再起動切り分けの診断実験です。次の1回だけを実行して終了してください。`,
    `${slug} スペースの saveDiagExperiment アクションを nonce="${nonce}" で1回だけ呼んでください。`,
    "それ以外のことは一切しないでください：HomeKit操作、許可報告、チャットへの返信、作業確認、他のアクション呼び出しはすべて不要です。呼び出しが終わったら、そのまま終了してください。",
  ].join("\n");
}
