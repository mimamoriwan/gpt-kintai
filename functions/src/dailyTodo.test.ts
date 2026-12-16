import type { Firestore } from "firebase-admin/firestore";
import { describe, expect, it } from "vitest";
import { dailyTodo } from "./dailyTodo.js";

const owner = { uid: "person", name: "Test", demo: {} };
const date = "2026-12-16";
const now = new Date("2026-12-15T15:01:00Z");
const add = { action: "add", text: "  予定  " };
const check = (id: string, done = true) => ({ action: "check", id, done, locale: "ja" });
function fixture() {
  const rows = new Map<string, Record<string, unknown>>();
  const db = {
    doc: (path: string) => path,
    runTransaction: async (run: Function) => {
      const staged = new Map(rows);
      const result = await run({
        get: (path: string) => ({ data: () => structuredClone(staged.get(path)) }),
        set: (path: string, row: Record<string, unknown>) => staged.set(path, row),
        create: (path: string, row: Record<string, unknown>) => {
          if (staged.has(path)) throw Error("duplicate");
          staged.set(path, row);
        },
        delete: (path: string) => staged.delete(path)
      });
      rows.clear();
      staged.forEach((value, key) => rows.set(key, value));
      return result;
    }
  } as unknown as Firestore;
  const change = (version: number, command: unknown) => dailyTodo(db, owner, { date, change: { version, command } }, now);
  const logs = () => [...rows.entries()].filter(([path]) => path.startsWith("workLogs/"));
  return { db, change, logs };
}

describe("private daily To Do", () => {
  it("creates one verbatim work log, undoes just that log and retains the plan", async () => {
    const { change, logs } = fixture();
    const { items: [first] } = await change(0, add);
    expect(logs()).toHaveLength(0);
    const { items: [, second] } = await change(1, { action: "add", text: "別件" });
    await change(2, check(first.id));
    const [path, memo] = logs()[0];
    expect(memo).toMatchObject({ text: "予定", userId: owner.uid, workDate: date, dailyTodoId: first.id });
    await expect(change(2, check(first.id))).rejects.toMatchObject({ code: "aborted" });
    await change(3, check(second.id));
    const next = await change(4, check(first.id, false));
    expect(next.items[0]).toMatchObject({ completedAt: null, text: "予定" });
    expect(logs()).toHaveLength(1);
    expect(logs()[0][0]).not.toBe(path);
    await change(5, check(first.id));
    expect(logs().map(([key]) => key)).toContain(path);
  });
  it("keeps old dates readable, isolated by owner and demo scope", async () => {
    const { db, change } = fixture();
    const result = await change(0, add);
    const tomorrow = new Date("2026-12-16T15:00:00Z");
    expect(await dailyTodo(db, owner, { date }, tomorrow)).toEqual(result);
    for (const other of [{ ...owner, uid: "other" }, { ...owner, demo: { isDemo: true as const, demoDatasetId: "example" } }]) {
      expect((await dailyTodo(db, other, { date }, now)).items).toEqual([]);
    }
    await expect(dailyTodo(db, owner, { date, change: { version: 1, command: add } }, tomorrow)).rejects.toMatchObject({ code: "failed-precondition" });
    await expect(dailyTodo(db, owner, { date, uid: "other" }, now)).rejects.toThrow();
  });
  it("edits and removes pending items, validates input and protects changed memos", async () => {
    const { change, logs } = fixture();
    const { items: [{ id }] } = await change(0, add);
    await expect(change(1, { action: "edit", id, text: "  " })).rejects.toThrow();
    await change(1, { action: "edit", id, text: "変更" });
    await change(2, check(id));
    expect(logs()[0][1].text).toBe("変更");
    await expect(change(3, { action: "remove", id })).rejects.toMatchObject({ code: "aborted" });
    logs()[0][1].text = "別の変更";
    await expect(change(3, check(id, false))).rejects.toMatchObject({ details: { reason: "memo-changed" } });
    logs()[0][1].text = "変更";
    await change(3, check(id, false));
    expect((await change(4, { action: "remove", id })).items).toEqual([]);
  });
});
