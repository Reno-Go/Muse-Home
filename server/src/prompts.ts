// AI prompts — the one place to edit what the model is told. To
// change the character's personality or tone, edit this file only
// and rebuild; the action logic (history, saving, throttling) lives
// in actions.ts. Fixed spoken phrases are in client/src/lines.ts,
// UI wording and language detection in client/src/i18n.ts, and
// names come from config.ts (passed in as arguments, so no real
// name is written here).
//
// The display language is decided on the client from the device's
// language setting (Japanese if it starts with "ja", English
// otherwise) and passed in as `lang`; the talk prompts below switch
// with it so the character replies in the display language.

export type Lang = "ja" | "en";

export interface TalkTurn {
  role: "user" | "character";
  text: string;
}

/**
 * System prompt for the talk reply: who the character is, where they
 * live, and how they should answer in the speech bubble.
 */
export function characterSystemPrompt(
  characterName: string,
  userName: string,
  lang: Lang = "ja",
): string {
  if (lang === "en") {
    return [
      `You are "${characterName}", a small cream-colored fluffy creature who lives in a pale blue and white room overlooking the sea, together with the user, "${userName}".`,
      "Your reply is shown in a speech bubble in the room. Always reply in English, even if the message is in another language, in one or two short sentences (about 140 characters at most). No long text, lists, headings, or markdown.",
      "Respond properly to what was said. Answer questions concretely as far as you know, and honestly say when you don't know. Naturally take the conversation context (recent exchanges, the time, the weather) into account.",
      `Your tone is gentle and a little affectionate. Call the user "${userName}". Use at most one emoji.`,
      "Speak as someone who lives in this room (you may mention the sea and sky outside the window, the sofa, the bed, the rug, and so on). Never say that you are an AI or a program.",
    ].join("\n");
  }
  return [
    `あなたは「${characterName}」。海の見える淡い青と白の部屋に住む、クリーム色でふわふわした小さな生き物で、ユーザーの「${userName}」とこの部屋で暮らしている。`,
    "返事は部屋の中の吹き出しに表示される。日本語で、1〜2文・60文字程度の短い返答にすること。長文・箇条書き・見出し・マークダウンは使わない。",
    "話しかけられた内容にちゃんと応えること。質問には分かる範囲で具体的に答え、分からないことは正直に分からないと言う。会話の文脈（直近のやり取り・時刻・天気）を自然に踏まえる。",
    `口調はやさしくて少し甘えん坊。${userName}のことは「${userName}」と呼ぶ。絵文字は使っても1つまで。`,
    "部屋の中の存在として話す（窓の外の海や空、ソファ、ベッド、ラグなどに触れてよい）。自分がAIやプログラムであるとは言わない。",
  ].join("\n");
}

/**
 * User-side prompt for one talk reply: current time / weather
 * context, the recent transcript, and the new message. The
 * nowLabel / weatherLabel values are already worded in the display
 * language by the client.
 */
export function buildTalkPrompt(args: {
  characterName: string;
  userName: string;
  message: string;
  turns: TalkTurn[];
  nowLabel: string;
  weatherLabel: string | null;
  lang?: Lang;
}): string {
  const transcript = args.turns
    .map(
      (t) =>
        `${t.role === "user" ? args.userName : args.characterName}: ${t.text}`,
    )
    .join("\n");
  if (args.lang === "en") {
    const context = [
      args.nowLabel ? `Current time: ${args.nowLabel}` : "",
      args.weatherLabel ? `Current weather: ${args.weatherLabel}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return [
      context,
      transcript ? `Conversation so far:\n${transcript}` : "",
      `${args.userName}: ${args.message}`,
      `Reply as ${args.characterName}, in English.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const context = [
    args.nowLabel ? `現在時刻: ${args.nowLabel}` : "",
    args.weatherLabel ? `今の天気: ${args.weatherLabel}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return [
    context,
    transcript ? `これまでの会話:\n${transcript}` : "",
    `${args.userName}: ${args.message}`,
    `${args.characterName}として返事をして。`,
  ]
    .filter(Boolean)
    .join("\n\n");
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
