// ホーム: full-screen 3D room + talk input. The room, weather, and
// clock are client-side. Server actions:
//  - talkToCharacter: Muse's AI (ctx.inference) answers as the character
//    (CHARACTER_NAME in config.ts) in the
//    room's speech bubble. For the owner, each input/reply pair is
//    saved to chat_messages and the last few saved turns are the
//    context, so the conversation continues across visits; other
//    viewers' talk is answered but never saved.
//  - getChatHistory: the saved talk history for the translucent
//    history window (owner only; others get available=false).
//  - task status (beside the clock, right-aligned): what is running
//    in the main chat / sub chats. There is no API for that, so the
//    user's own agent (ctx.agent.spawnTask) checks and writes the
//    snapshot back via saveTaskStatus. To bound token use the check
//    is throttled server-side (one spawn per 5 minutes at most); the
//    client asks automatically only when the snapshot is over
//    10 minutes old, and tapping the area asks manually.
// The daily-news fetch was removed together with its UI (2026-12-27);
// the news_days/meta tables stay in the schema unused.

import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { CHARACTER_NAME, USER_NAME } from "./config";

// Task status is the owner's own work information: only the owner
// (or the owner's agent acting as delegate) may read or refresh it.
function isOwnerViewer(ctx: Ctx): boolean {
  const v = ctx.viewer;
  if (!v) return false;
  if (v.isOwner) return true;
  if (v.source === "local" && v.delegate === "agent" && !v.onBehalfOf)
    return true;
  return false;
}

const TASK_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000;
const TASK_CHECK_TIMEOUT_MS = 5 * 60 * 1000;

type TaskStatusRow = typeof schema.taskStatus.$inferSelect;

async function loadTaskStatusRow(ctx: Ctx): Promise<TaskStatusRow | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.taskStatus)
    .where(eq(schema.taskStatus.id, 1));
  return rows[0] ?? null;
}

function parseLines(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (line): line is string => typeof line === "string" && line.length > 0,
    );
  } catch {
    return [];
  }
}

const taskStatusOut = z.object({
  available: z.boolean(),
  lines: z.array(z.string()),
  state: z.enum(["idle", "checking"]),
  note: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

const replySchema = z.object({
  reply: z.string().min(1).max(200),
});

export const Actions = {
  talkToCharacter: defineAction({
    description:
      `${CHARACTER_NAME}（部屋に住むふわふわのキャラクター）として、ユーザーの話しかけにAIで短く返答する。直近の会話履歴と現在時刻・天気のラベルを文脈として受け取り、吹き出し表示用の返答文だけを返す。所有者の入力と返答はチャット履歴に保存される。`,
    request: z.object({
      message: z.string().trim().min(1).max(200),
      history: z
        .array(
          z.object({
            role: z.enum(["user", "character"]),
            text: z.string().min(1).max(300),
          }),
        )
        .max(8)
        .default([]),
      // e.g. "2026年12月27日 14:43（昼）" — the client's local clock
      nowLabel: z.string().max(60).default(""),
      // e.g. "晴れ 12°" — current-location weather label, no place info
      weatherLabel: z.string().max(40).nullable().default(null),
    }),
    response: z.object({ reply: z.string() }),
    async handler(ctx, args) {
      const owner = isOwnerViewer(ctx);
      // Owner: the saved history is the context (it already contains
      // this page's earlier turns), so the conversation carries over
      // between visits. Others: only what the open page passes in.
      let turns: { role: "user" | "character"; text: string }[] = args.history;
      if (owner) {
        const db = ctx.db<typeof schema>();
        const recent = await db
          .select()
          .from(schema.chatMessages)
          .orderBy(desc(schema.chatMessages.id))
          .limit(8);
        if (recent.length > 0) {
          turns = recent
            .reverse()
            .map((m) => ({ role: m.role, text: m.text }));
        }
      }
      const transcript = turns
        .map((t) => `${t.role === "user" ? USER_NAME : CHARACTER_NAME}: ${t.text}`)
        .join("\n");
      const context = [
        args.nowLabel ? `現在時刻: ${args.nowLabel}` : "",
        args.weatherLabel ? `今の天気: ${args.weatherLabel}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const prompt = [
        context,
        transcript ? `これまでの会話:\n${transcript}` : "",
        `${USER_NAME}: ${args.message}`,
        `${CHARACTER_NAME}として返事をして。`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const { reply } = await ctx.inference.complete(prompt, {
        schema: replySchema,
        timeout_secs: 30,
        system: [
          `あなたは「${CHARACTER_NAME}」。海の見える淡い青と白の部屋に住む、クリーム色でふわふわした小さな生き物で、ユーザーの「${USER_NAME}」とこの部屋で暮らしている。`,
          "返事は部屋の中の吹き出しに表示される。日本語で、1〜2文・60文字程度の短い返答にすること。長文・箇条書き・見出し・マークダウンは使わない。",
          "話しかけられた内容にちゃんと応えること。質問には分かる範囲で具体的に答え、分からないことは正直に分からないと言う。会話の文脈（直近のやり取り・時刻・天気）を自然に踏まえる。",
          `口調はやさしくて少し甘えん坊。${USER_NAME}のことは「${USER_NAME}」と呼ぶ。絵文字は使っても1つまで。`,
          "部屋の中の存在として話す（窓の外の海や空、ソファ、ベッド、ラグなどに触れてよい）。自分がAIやプログラムであるとは言わない。",
        ].join("\n"),
      });
      const replyText = reply.trim().slice(0, 200);
      if (owner) {
        // Save the pair only once the reply exists, so the history
        // never shows an input whose answer never arrived.
        const db = ctx.db<typeof schema>();
        const at = new Date();
        await db.insert(schema.chatMessages).values([
          { role: "user", text: args.message, createdAt: at },
          {
            role: "character",
            text: replyText,
            createdAt: new Date(at.getTime() + 1),
          },
        ]);
        ctx.invalidateQueries();
      }
      return { reply: replyText };
    },
  }),

  getChatHistory: defineAction({
    description:
      `${CHARACTER_NAME}とのチャット履歴（入力と返答、直近200件を古い順）を返す。所有者専用で、所有者以外には available=false を返す。`,
    request: z.object({}),
    response: z.object({
      available: z.boolean(),
      messages: z.array(
        z.object({
          id: z.number(),
          role: z.enum(["user", "character"]),
          text: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) {
        return { available: false, messages: [] };
      }
      const db = ctx.db<typeof schema>();
      const recent = await db
        .select()
        .from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id))
        .limit(200);
      return {
        available: true,
        messages: recent.reverse().map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  getTaskStatus: defineAction({
    description:
      "時計の隣に表示する、メインチャット／サブチャットで実行中の作業のスナップショット（最大4行・更新時刻・確認中かどうか）を返す。所有者以外には available=false を返す。",
    request: z.object({}),
    response: taskStatusOut,
    async handler(ctx): Promise<z.infer<typeof taskStatusOut>> {
      if (!isOwnerViewer(ctx)) {
        return {
          available: false,
          lines: [],
          state: "idle",
          note: null,
          updatedAt: null,
        };
      }
      const row = await loadTaskStatusRow(ctx);
      if (!row) {
        return {
          available: true,
          lines: [],
          state: "idle",
          note: null,
          updatedAt: null,
        };
      }
      // A check that never reported back must not spin forever.
      let state = row.state;
      let note = row.note;
      if (
        state === "checking" &&
        row.requestedAt &&
        Date.now() - row.requestedAt.getTime() > TASK_CHECK_TIMEOUT_MS
      ) {
        state = "idle";
        note = "前回の確認が時間内に終わらなかったよ";
        const db = ctx.db<typeof schema>();
        await db
          .update(schema.taskStatus)
          .set({ state, note, nonce: null })
          .where(eq(schema.taskStatus.id, 1));
      }
      return {
        available: true,
        lines: parseLines(row.lines),
        state,
        note,
        updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
      };
    },
  }),

  requestTaskStatus: defineAction({
    description:
      "メインチャット／サブチャットで実行中の作業をエージェントに確認させ、結果を saveTaskStatus で保存させる。トークン消費を抑えるため最短5分間隔に制限され、間隔内は started=false で現在のスナップショットをそのまま返す。",
    request: z.object({}),
    response: z.object({
      started: z.boolean(),
      message: z.string(),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) {
        throw new Error("この操作は所有者だけが実行できます");
      }
      const db = ctx.db<typeof schema>();
      const row = await loadTaskStatusRow(ctx);
      const now = Date.now();
      if (
        row?.requestedAt &&
        now - row.requestedAt.getTime() < TASK_CHECK_MIN_INTERVAL_MS
      ) {
        return {
          started: false,
          message:
            row.state === "checking"
              ? "今確認中だよ"
              : "さっき確認したばかりだよ（5分に1回まで）",
        };
      }
      const nonce = crypto.randomUUID();
      const values = {
        id: 1,
        state: "checking" as const,
        note: null,
        nonce,
        requestedAt: new Date(now),
      };
      if (row) {
        await db
          .update(schema.taskStatus)
          .set(values)
          .where(eq(schema.taskStatus.id, 1));
      } else {
        await db.insert(schema.taskStatus).values({ ...values, lines: "[]" });
      }
      const spawned = await ctx.agent.spawnTask(
        [
          "ホームスペース（slug: homu）の時計の隣に出す「実行中の作業」表示を更新してください。",
          "メインチャットとサブチャットで現在実行中の作業を確認してください。確認範囲は、実行中のサブエージェント／スペースのビルド、実行中の定期タスク、最近のチャットで実行中の作業（live work）です。利用できるツールで確認できる範囲だけで構いません。",
          "結果は最大3行、各行40文字以内の短い日本語で、「何を・どこで（メインチャット／サブチャット名／対象スペース等）・状態（実行中／待機中など）」が分かるようにしてください。実行中の作業がなければ lines は [\"作業中のタスクはありません\"] の1行にしてください。",
          "確認できなかった範囲がある場合は推測で埋めず、最後の行に「（一部は確認できず）」と正直に添えてください。存在しないタスクを作らないでください。",
          `確認できたら、homu スペースの saveTaskStatus アクションを nonce="${nonce}" と lines（文字列の配列）で呼んで保存してください。チャットへの報告は不要です。`,
        ].join("\n"),
        { expectsAction: "saveTaskStatus", dedupeKey: `homu-task-${nonce}` },
      );
      ctx.invalidateQueries();
      if (!spawned.ok) {
        await db
          .update(schema.taskStatus)
          .set({
            state: "idle",
            note: "確認を始められなかったよ",
            nonce: null,
          })
          .where(eq(schema.taskStatus.id, 1));
        return { started: false, message: "確認を始められなかったよ" };
      }
      return { started: true, message: "確認中…" };
    },
  }),

  saveTaskStatus: defineAction({
    description:
      "エージェントが確認した実行中作業のスナップショット（最大4行）を保存する。requestTaskStatus が発行した nonce が一致する呼び出しだけを受け付ける。",
    request: z.object({
      nonce: z.string().min(1).max(100),
      lines: z.array(z.string().trim().min(1).max(80)).min(1).max(4),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // The spawned task's callback runs without a viewer; a present
      // non-owner viewer is rejected, and the nonce must match the
      // pending request either way.
      if (ctx.viewer && !isOwnerViewer(ctx)) {
        throw new Error("この操作は所有者とそのエージェントだけが実行できます");
      }
      const row = await loadTaskStatusRow(ctx);
      if (!row || !row.nonce || row.nonce !== args.nonce) {
        return { ok: false };
      }
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.taskStatus)
        .set({
          lines: JSON.stringify(args.lines.slice(0, 4)),
          state: "idle",
          note: null,
          nonce: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.taskStatus.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
