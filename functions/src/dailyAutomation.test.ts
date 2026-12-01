import { describe, expect, it, vi } from "vitest";
import {
  automaticCreationMethod,
  dailyReportAutomationId,
  dailyReportDocumentId,
  eligibleForAutomaticReport,
  previousJstDate,
  recordUnsubmittedDailyReport,
  reportIsSubmitted
} from "./dailyAutomation.js";

describe("daily report automation helpers", () => {
  it("creates stable and distinct report and automation ids", () => {
    expect(dailyReportDocumentId("user-1", "2026-09-01")).toBe(dailyReportDocumentId("user-1", "2026-09-01"));
    expect(dailyReportDocumentId("user-1", "2026-09-01")).not.toBe(dailyReportAutomationId("user-1", "2026-09-01"));
    expect(dailyReportDocumentId("user-1", "2026-09-01")).not.toBe(dailyReportDocumentId("user-2", "2026-09-01"));
  });

  it("calculates the previous calendar day in Japan", () => {
    expect(previousJstDate(new Date("2026-09-01T15:15:00.000Z"))).toBe("2026-09-01");
  });

  it("treats legacy reports as submitted and keeps provisional reports separate", () => {
    expect(reportIsSubmitted(undefined)).toBe(true);
    expect(reportIsSubmitted("submitted")).toBe(true);
    expect(reportIsSubmitted("provisional")).toBe(false);
  });

  it("excludes demo, inactive, and viewer accounts", () => {
    expect(eligibleForAutomaticReport({ active: true, role: "employee" })).toBe(true);
    expect(eligibleForAutomaticReport({ active: true, role: "employee_manager" })).toBe(true);
    expect(eligibleForAutomaticReport({ active: false, role: "employee" })).toBe(false);
    expect(eligibleForAutomaticReport({ active: true, role: "employee", isDemo: true })).toBe(false);
    expect(eligibleForAutomaticReport({ active: true, role: "president_viewer" })).toBe(false);
    expect(automaticCreationMethod("day_rollover")).toBe("auto_day_rollover");
    expect(automaticCreationMethod("memo_updated")).toBe("auto_clock_out");
  });
});

describe("recording a missing-memo day as unsubmitted", () => {
  const userId = "employee-1";
  const workDate = "2026-09-01";
  const blocked = { userId, workDate, status: "blocked_no_memo" };

  function setup(row: Record<string, unknown>, reports: object[] = [], memos: object[] = []) {
    const automation = { id: dailyReportAutomationId(userId, workDate) };
    const audit = { id: "audit" };
    const where = (name: string) => ({ where: () => ({ where: () => name }) });
    const rows = (values: object[]) => ({ docs: values.map((value) => ({ data: () => value })) });
    const transaction = {
      get: vi.fn(async (ref) => ref === automation ? { data: () => row } : rows(ref === "dailyReports" ? reports : memos)),
      update: vi.fn(),
      create: vi.fn()
    };
    const firestore = {
      doc: vi.fn(() => automation),
      collection: (name: string) => name === "auditEvents" ? { doc: () => audit } : where(name),
      runTransaction: (run: (tx: typeof transaction) => Promise<void>) => run(transaction)
    } as unknown as FirebaseFirestore.Firestore;
    return { firestore, transaction, automation, audit };
  }

  it("stores the reason and audit with the original day and actor", async () => {
    const { firestore, transaction, automation, audit } = setup(blocked, [], [{ text: "  " }]);
    await recordUnsubmittedDailyReport(firestore, userId, workDate);
    expect(firestore.doc).toHaveBeenCalledWith(`dailyReportAutomations/${automation.id}`);
    expect(transaction.update).toHaveBeenCalledWith(automation, expect.objectContaining({ status: "unsubmitted", unsubmittedReason: "no_memo", unsubmittedAt: expect.anything(), unsubmittedBy: userId }));
    expect(transaction.create).toHaveBeenCalledWith(audit, expect.objectContaining({ actorId: userId, action: "marked_unsubmitted", after: { status: "unsubmitted", reportDate: workDate, reason: "no_memo" } }));
  });

  it("treats retrying a recorded day as success without writing again", async () => {
    const { firestore, transaction } = setup({ ...blocked, status: "unsubmitted" });
    await recordUnsubmittedDailyReport(firestore, userId, workDate);
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.create).not.toHaveBeenCalled();
  });

  it.each([
    { row: { ...blocked, status: "failed" }, reports: [], memos: [] },
    { row: { ...blocked, userId: "another-employee" }, reports: [], memos: [] },
    { row: blocked, reports: [{ status: "provisional" }], memos: [] },
    { row: blocked, reports: [{ status: "submitted" }], memos: [] },
    { row: blocked, reports: [], memos: [{ text: "後から保存された業務メモ" }] }
  ])("declines to record an ineligible day %#", async ({ row, reports, memos }) => {
    const { firestore, transaction } = setup(row, reports, memos);
    await expect(recordUnsubmittedDailyReport(firestore, userId, workDate)).rejects.toMatchObject({ code: "failed-precondition" });
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.create).not.toHaveBeenCalled();
  });
});
