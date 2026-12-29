// Full-screen 3D room + talk input. The room, weather, and
// clock are client-side. Server actions:
//  - talkToCharacter: Muse's AI (ctx.inference) answers as the
//    character (CHARACTER_NAME in config.ts; prompts in prompts.ts) in the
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
//
// The display language (ja/en, from the device's language setting)
// is decided on the client (client/src/i18n.ts) and passed in as
// `lang`; prompts and the messages shown on screen switch with it.
// Action descriptions stay in Japanese (they are for the agent).

import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { CHARACTER_NAME, SPACE_SLUG, USER_NAME } from "./config";
import {
  buildTalkPrompt,
  characterSystemPrompt,
  taskStatusCheckPrompt,
  type Lang,
  type TalkTurn,
} from "./prompts";

// Chat rows saved before the role rename hold a legacy value instead
// of "character"; normalise on read so old history keeps displaying
// and feeding the talk context. New rows are saved as "character".
function normaliseRole(role: string): "user" | "character" {
  return role === "user" ? "user" : "character";
}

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

// Messages shown on screen (task-status note / request result),
// worded in the display language the client passes as `lang`.
// The note is stored in the DB as a code ("timeout" /
// "start-failed") and localised on read, so it follows the
// language of whoever is looking; rows saved before this held the
// Japanese text itself, which is mapped back to its code on read.
const langSchema = z.enum(["ja", "en"]).default("ja");

const MESSAGES: Record<
  Lang,
  {
    checkingNow: string;
    justChecked: string;
    startFailed: string;
    checking: string;
    timeout: string;
    ownerOnly: string;
  }
> = {
  ja: {
    checkingNow: "今確認中だよ",
    justChecked: "さっき確認したばかりだよ（5分に1回まで）",
    startFailed: "確認を始められなかったよ",
    checking: "確認中…",
    timeout: "前回の確認が時間内に終わらなかったよ",
    ownerOnly: "この操作は所有者だけが実行できます",
  },
  en: {
    checkingNow: "I'm checking right now",
    justChecked: "I just checked (once every 5 minutes)",
    startFailed: "I couldn't start the check",
    checking: "Checking…",
    timeout: "The last check didn't finish in time",
    ownerOnly: "Only the owner can do this",
  },
};

type NoteCode = "timeout" | "start-failed";

function localiseNote(note: string | null, lang: Lang): string | null {
  if (!note) return null;
  const code: NoteCode | null =
    note === "timeout" || note === MESSAGES.ja.timeout
      ? "timeout"
      : note === "start-failed" || note === MESSAGES.ja.startFailed
        ? "start-failed"
        : null;
  if (code === "timeout") return MESSAGES[lang].timeout;
  if (code === "start-failed") return MESSAGES[lang].startFailed;
  return note;
}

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
      // display language from the client's device language setting
      lang: langSchema,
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
      let turns: TalkTurn[] = args.history;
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
            .map((m) => ({ role: normaliseRole(m.role), text: m.text }));
        }
      }
      const prompt = buildTalkPrompt({
        characterName: CHARACTER_NAME,
        userName: USER_NAME,
        message: args.message,
        turns,
        nowLabel: args.nowLabel,
        weatherLabel: args.weatherLabel,
        lang: args.lang,
      });

      const { reply } = await ctx.inference.complete(prompt, {
        schema: replySchema,
        timeout_secs: 30,
        system: characterSystemPrompt(CHARACTER_NAME, USER_NAME, args.lang),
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
          role: normaliseRole(m.role),
          text: m.text,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  getTaskStatus: defineAction({
    description:
      "時計の隣に表示する、メインチャット／サブチャットで実行中の作業のスナップショット（最大4行・更新時刻・確認中かどうか）を返す。所有者以外には available=false を返す。",
    request: z.object({ lang: langSchema }),
    response: taskStatusOut,
    async handler(ctx, args): Promise<z.infer<typeof taskStatusOut>> {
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
        note = "timeout";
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
        note: localiseNote(note, args.lang),
        updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
      };
    },
  }),

  requestTaskStatus: defineAction({
    description:
      "メインチャット／サブチャットで実行中の作業をエージェントに確認させ、結果を saveTaskStatus で保存させる。トークン消費を抑えるため最短5分間隔に制限され、間隔内は started=false で現在のスナップショットをそのまま返す。",
    request: z.object({ lang: langSchema }),
    response: z.object({
      started: z.boolean(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        throw new Error(MESSAGES[args.lang].ownerOnly);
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
              ? MESSAGES[args.lang].checkingNow
              : MESSAGES[args.lang].justChecked,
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
        taskStatusCheckPrompt(SPACE_SLUG, nonce, args.lang),
        { expectsAction: "saveTaskStatus", dedupeKey: `${SPACE_SLUG}-task-${nonce}` },
      );
      ctx.invalidateQueries();
      if (!spawned.ok) {
        await db
          .update(schema.taskStatus)
          .set({
            state: "idle",
            note: "start-failed",
            nonce: null,
          })
          .where(eq(schema.taskStatus.id, 1));
        return { started: false, message: MESSAGES[args.lang].startFailed };
      }
      return { started: true, message: MESSAGES[args.lang].checking };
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
