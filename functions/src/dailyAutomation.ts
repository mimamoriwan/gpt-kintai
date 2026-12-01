import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";

export const AUTOMATIC_REPORT_MAX_ATTEMPTS = 3;

export type AutomaticReportStatus = "queued" | "generating" | "created" | "blocked_no_memo" | "failed" | "unsubmitted";
export type AutomaticReportTrigger = "clock_out" | "day_rollover" | "memo_updated";
export type AutomaticReportCreationMethod = "auto_clock_out" | "auto_day_rollover";

export function dailyReportDocumentId(userId: string, reportDate: string): string {
  return createHash("sha256").update(`daily-report:${userId}:${reportDate}`).digest("hex").slice(0, 48);
}

export function dailyReportAutomationId(userId: string, reportDate: string): string {
  return createHash("sha256").update(`daily-report-automation:${userId}:${reportDate}`).digest("hex").slice(0, 48);
}

export function previousJstDate(date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(date.getTime() - 24 * 60 * 60 * 1000));
}

export function reportIsSubmitted(status: unknown): boolean {
  // Records created before provisional reports existed always represent a
  // formally submitted report even if the status field is unexpectedly absent.
  return status !== "provisional";
}

export function automaticCreationMethod(trigger: AutomaticReportTrigger): AutomaticReportCreationMethod {
  return trigger === "day_rollover" ? "auto_day_rollover" : "auto_clock_out";
}

export function eligibleForAutomaticReport(profile: Record<string, unknown>): boolean {
  return profile.active !== false && profile.isDemo !== true && profile.role !== "president_viewer";
}

export async function recordUnsubmittedDailyReport(firestore: FirebaseFirestore.Firestore, userId: string, reportDate: string): Promise<void> {
  const automationRef = firestore.doc(`dailyReportAutomations/${dailyReportAutomationId(userId, reportDate)}`);
  const reports = firestore.collection("dailyReports").where("userId", "==", userId).where("reportDate", "==", reportDate);
  const memos = firestore.collection("workLogs").where("userId", "==", userId).where("workDate", "==", reportDate);

  await firestore.runTransaction(async (transaction) => {
    const row = (await transaction.get(automationRef)).data();
    if (row?.userId !== userId || row?.workDate !== reportDate || row.isDemo === true) {
      throw new HttpsError("failed-precondition", "対象の日報の状況を確認できませんでした。");
    }
    if (row.status === "unsubmitted") return;
    if (row.status !== "blocked_no_memo") {
      throw new HttpsError("failed-precondition", "日報の状況が変わりました。対象日の日報を確認してください。");
    }

    const [reportRows, memoRows] = await Promise.all([transaction.get(reports), transaction.get(memos)]);
    const hasReport = reportRows.docs.some((item) => item.data().isDemo !== true);
    const hasMemo = memoRows.docs.some((item) => {
      const memo = item.data();
      return memo.isDemo !== true && typeof memo.text === "string" && Boolean(memo.text.trim());
    });
    if (hasReport || hasMemo) {
      throw new HttpsError("failed-precondition", "日報または業務メモが保存されています。対象日の日報を確認してください。");
    }

    const now = FieldValue.serverTimestamp();
    transaction.update(automationRef, {
      status: "unsubmitted",
      unsubmittedReason: "no_memo",
      unsubmittedAt: now,
      unsubmittedBy: userId,
      lastError: FieldValue.delete(),
      updatedAt: now
    });
    transaction.create(firestore.collection("auditEvents").doc(), {
      actorId: userId,
      subjectUserId: userId,
      entityType: "daily_report_automation",
      entityId: automationRef.id,
      action: "marked_unsubmitted",
      before: { status: "blocked_no_memo" },
      after: { status: "unsubmitted", reportDate, reason: "no_memo" },
      isDemo: false,
      createdAt: now
    });
  });
}
