import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";
import { jstDate } from "./domain.js";

const text = z.string().trim().min(1).max(240).regex(/^[^\r\n]+$/);
const id = z.uuid();
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("add"), text }),
  z.strictObject({ action: z.literal("edit"), id, text }),
  z.strictObject({ action: z.literal("remove"), id }),
  z.strictObject({ action: z.literal("check"), id, done: z.boolean(), locale: z.enum(["ja", "zh-CN"]) })
]);
const inputSchema = z.strictObject({
  date: z.iso.date(),
  change: z.strictObject({ version: z.int().nonnegative(), command }).optional()
});
type Item = { id: string; text: string; completedAt: number | null };
type Day = { version: number; items: Item[] };
type Owner = { uid: string; name: string; demo: { isDemo?: true; demoDatasetId?: string; seedVersion?: string } };

function conflict(): never {
  throw new HttpsError("aborted", "一覧が変更されました。再読み込みしてください。");
}

// A single version per owner/day rejects stale writes and retried operations.
// No unfinished text is ever written to workLogs or sent to report generation.
export async function dailyTodo(db: Firestore, owner: Owner, data: unknown, now = new Date()) {
  const { date, change } = inputSchema.parse(data);
  const today = jstDate(now);
  if (date > today || (change && date !== today)) {
    throw new HttpsError("failed-precondition", "今日の予定だけ変更できます。");
  }
  const { uid, demo } = owner;
  const key = createHash("sha256").update(JSON.stringify([uid, demo.demoDatasetId, demo.seedVersion, date])).digest("hex");
  const ref = db.doc(`dailyTodos/${key}`);
  return db.runTransaction(async tx => {
    const saved = (await tx.get(ref)).data();
    const day: Day = { version: saved?.version ?? 0, items: saved?.items ?? [] };
    if (!change) return day;
    if (day.version !== change.version) conflict();
    const cmd = change.command;
    if (cmd.action === "add") {
      day.items.push({ id: randomUUID(), text: cmd.text, completedAt: null });
    } else {
      const item = day.items.find(row => row.id === cmd.id);
      if (!item) conflict();
      if (cmd.action === "check") {
        if (cmd.done === (item.completedAt !== null)) return day;
        const log = db.doc(`workLogs/daily_${key}_${item.id}`);
        const previous = (await tx.get(log)).data();
        if (cmd.done) {
          if (previous) conflict();
          item.completedAt = now.getTime();
          tx.create(log, {
            userId: uid, userName: owner.name, workDate: date, ...demo,
            tagId: "daily_todo", tagLabel: cmd.locale === "ja" ? "今日のTo Do" : "今日待办",
            dailyTodoId: item.id, text: item.text, attachments: [],
            createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
          });
        } else {
          // Never remove an unrelated or independently edited memo.
          if (previous) {
            if (previous.userId !== uid || previous.workDate !== date || previous.dailyTodoId !== item.id ||
              previous.tagId !== "daily_todo" || previous.text !== item.text || previous.attachments?.length ||
              previous.demoDatasetId !== demo.demoDatasetId) {
              throw new HttpsError("failed-precondition", "業務メモが変更されています。", { reason: "memo-changed" });
            }
            tx.delete(log);
          }
          item.completedAt = null;
        }
      } else {
        if (item.completedAt !== null) conflict();
        if (cmd.action === "edit") item.text = cmd.text;
        else day.items = day.items.filter(row => row.id !== cmd.id);
      }
    }
    if (day.items.length > 100 || day.items.reduce((sum, item) => sum + item.text.length + 1, 0) > 7900) {
      throw new HttpsError("resource-exhausted", "日報に記録できる分量を超えました。");
    }
    day.version++;
    tx.set(ref, { ...day, userId: uid, workDate: date, ...demo, updatedAt: FieldValue.serverTimestamp() });
    return day;
  });
}
