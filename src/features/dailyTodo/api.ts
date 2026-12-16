import { httpsCallable } from "firebase/functions";
import { auth, functions, prepareCallableSecurityContext } from "../../firebase";
import { invokeWithVerifiedSecurityContext } from "../../lib/callable";
import type { Locale } from "../../types";

export type DailyTodoItem = { id: string; text: string; completedAt: number | null };
export type DailyTodoDay = { version: number; items: DailyTodoItem[] };
export type Command =
  | { action: "add"; text: string }
  | { action: "edit"; id: string; text: string }
  | { action: "remove"; id: string }
  | { action: "check"; id: string; done: boolean; locale: Locale };

export async function accessDay(uid: string, date: string, change?: { version: number; command: Command }) {
  const user = auth.currentUser;
  const input = change ? { date, change } : { date };
  const call = httpsCallable<typeof input, DailyTodoDay>(functions, "dailyTodoWorkspace");
  function checkOwner() {
    if (!user || user.uid !== uid || auth.currentUser !== user) throw new Error("Account changed");
  }
  checkOwner();
  const result = await invokeWithVerifiedSecurityContext(prepareCallableSecurityContext, () => {
    checkOwner();
    return call(input);
  });
  checkOwner();
  return result.data;
}
