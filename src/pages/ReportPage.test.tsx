import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ReportPage } from "./ReportPage";
import type { GmailDailyReportItem, PrivateGmailDailyReports } from "../services/api";

const apiMocks = vi.hoisted(() => ({
  addWorkLog: vi.fn().mockResolvedValue("work-log-1"),
  generateReportDraft: vi.fn(),
  getDailyReportGmail: vi.fn().mockResolvedValue(null),
  makeLinkAttachment: vi.fn(),
  removeWorkLog: vi.fn(),
  saveWorkTag: vi.fn(),
  submitReport: vi.fn(),
  updateWorkLog: vi.fn().mockResolvedValue(undefined),
  watchWorkLogs: vi.fn((_userId: string, _date: string, _callback: (rows: unknown[]) => void) => () => undefined),
  watchWorkTags: vi.fn((_userId: string, _callback: (rows: unknown[]) => void) => () => undefined)
}));
const i18n = vi.hoisted(() => ({ locale: "ja" }));

vi.mock("../auth", () => ({
  useAuth: () => ({
    profile: {
      uid: "employee-1",
      displayName: "テスト社員",
      email: "employee@example.com",
      role: "employee",
      locale: "ja",
      active: true
    }
  })
}));

vi.mock("../i18n", () => ({
  useI18n: () => ({ locale: i18n.locale, t: (key: string) => key })
}));

vi.mock("../services/api", () => apiMocks);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  i18n.locale = "ja";
});

function gmailReport(source: GmailDailyReportItem["source"], text: string): GmailDailyReportItem {
  return {
    id: source, source, subject: `送信件名 ${source}`, kind: "report", sentAt: "2026-12-08T01:00:00Z",
    text, commonText: "", dates: ["2026-12-07"], needsDateReview: false, superseded: false
  };
}

function gmailResult(items: GmailDailyReportItem[], status: PrivateGmailDailyReports["status"] = "connected"): PrivateGmailDailyReports {
  return { status, lastSuccessfulAt: "2026-12-08T02:00:00Z", items, unassigned: [] };
}

describe("ReportPage private Gmail reports", () => {
  it("shows all three imported texts and includes them only when the owner adds them to the draft", async () => {
    const rows = [gmailReport("chatgpt", "社内の作業"), gmailReport("muse", "個人の記録"), gmailReport("claude_code", "開発の作業")];
    apiMocks.getDailyReportGmail.mockResolvedValueOnce(gmailResult(rows));
    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} initialDate="2026-12-07" onDone={vi.fn()} notify={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Gmail日報の取り込み状況" })).toBeVisible();
    expect(apiMocks.getDailyReportGmail).toHaveBeenCalledWith("2026-12-07");
    expect(within(screen.getByRole("list", { name: "AI別の取り込み状況" })).getAllByText("取り込み済み")).toHaveLength(3);
    const activities = screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください");
    fireEvent.change(activities, { target: { value: "手入力の作業" } });
    const add = screen.getByRole("button", { name: "正式日報の本文にまとめて追加" });
    expect(activities).toHaveValue("手入力の作業");

    fireEvent.click(add);
    const result = (activities as HTMLTextAreaElement).value;
    for (const text of ["手入力の作業", "社内の作業", "個人の記録", "開発の作業"]) expect(result).toContain(text);
    fireEvent.click(add);
    expect(activities).toHaveValue(result);
    expect(apiMocks.submitReport).not.toHaveBeenCalled();
  });

  it("keeps the draft intact while late messages change the status of the selected day", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    onTestFinished(() => { visibility.mockRestore(); });
    const chatgpt = gmailReport("chatgpt", "夕方のまとめ");
    const muse = gmailReport("muse", "翌朝のまとめ");
    const claude = gmailReport("claude_code", "起動後のまとめ");
    apiMocks.getDailyReportGmail
      .mockResolvedValueOnce(gmailResult([chatgpt]))
      .mockResolvedValueOnce(gmailResult([chatgpt, muse]))
      .mockResolvedValueOnce(gmailResult([chatgpt, muse, claude]));
    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} initialDate="2026-12-07" onDone={vi.fn()} notify={vi.fn()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const sources = within(screen.getByRole("list", { name: "AI別の取り込み状況" }));
    const rows = sources.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("ChatGPT取り込み済み");
    expect(rows[1]).toHaveTextContent("Muse未取り込み");
    expect(rows[2]).toHaveTextContent("Claude Code（cc_gmail）未取り込み");
    const activities = screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください");
    fireEvent.change(activities, { target: { value: "編集中の作業" } });

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(rows[1]).toHaveTextContent("Muse取り込み済み");
    expect(rows[2]).toHaveTextContent("Claude Code（cc_gmail）未取り込み");
    visibility.mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(apiMocks.getDailyReportGmail).toHaveBeenCalledTimes(2);

    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(rows[2]).toHaveTextContent("Claude Code（cc_gmail）取り込み済み");
    expect(activities).toHaveValue("編集中の作業");
    expect(apiMocks.getDailyReportGmail).toHaveBeenLastCalledWith("2026-12-07");
    expect(apiMocks.submitReport).not.toHaveBeenCalled();
  });

  it("distinguishes a message needing review from an unavailable Gmail connection", async () => {
    const item = { ...gmailReport("claude_code", "複数日分の記録"), needsDateReview: true };
    apiMocks.getDailyReportGmail.mockResolvedValueOnce(gmailResult([item], "reauthorize"));
    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} initialDate="2026-12-07" onDone={vi.fn()} notify={vi.fn()} />);

    const sources = within(await screen.findByRole("list", { name: "AI別の取り込み状況" }));
    expect(screen.getByText("Gmailの接続を確認してください。")).toBeVisible();
    expect(sources.getAllByText("状況未確認")).toHaveLength(2);
    expect(sources.getByText("要確認")).toBeVisible();
    expect(sources.queryByText("未取り込み")).not.toBeInTheDocument();
  });

  it("does not show imports for unconfigured users or reuse another date's messages", async () => {
    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} initialDate="2026-12-07" onDone={vi.fn()} notify={vi.fn()} />);
    await waitFor(() => expect(apiMocks.getDailyReportGmail).toHaveBeenCalledWith("2026-12-07"));
    expect(screen.queryByRole("heading", { name: "Gmail日報の取り込み状況" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("日報の日付"), { target: { value: "2026-12-06" } });
    await waitFor(() => expect(apiMocks.getDailyReportGmail).toHaveBeenCalledWith("2026-12-06"));
    expect(screen.queryByRole("heading", { name: "Gmail日報の取り込み状況" })).not.toBeInTheDocument();
  });
});

describe("ReportPage work log attachments", () => {
  it("keeps files selected in separate browser picker operations", async () => {
    const { container } = render(
      <ReportPage reports={[]} categories={[]} attendance={[]} editing={null} onDone={vi.fn()} notify={vi.fn()} />
    );
    const memo = screen.getByPlaceholderText("今行った仕事を短く入力（複数行可）");
    const fileButton = screen.getByRole("button", { name: "この報告に書類を添付" });
    const addButton = screen.getByRole("button", { name: "報告を追加" });
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    const firstFile = new File(["quotation"], "quotation.pdf", { type: "application/pdf", lastModified: 1 });
    const secondFile = new File(["minutes"], "minutes.pdf", { type: "application/pdf", lastModified: 2 });

    expect(fileButton.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fileInput).not.toBeNull();
    expect(fileInput).toHaveAttribute("multiple");

    fireEvent.change(memo, { target: { value: "見積書を受領した" } });
    fireEvent.change(fileInput!, { target: { files: [firstFile] } });
    fireEvent.change(fileInput!, { target: { files: [secondFile] } });
    expect(screen.getByText("quotation.pdf")).toBeInTheDocument();
    expect(screen.getByText("minutes.pdf")).toBeInTheDocument();

    fireEvent.click(addButton);

    await waitFor(() => expect(apiMocks.addWorkLog).toHaveBeenCalledWith(
      expect.objectContaining({ text: "見積書を受領した" }),
      expect.objectContaining({ uid: "employee-1" }),
      [firstFile, secondFile],
      []
    ));
  });

  it("edits an existing work report instead of creating a duplicate", async () => {
    const timestamp = {
      toDate: () => new Date("2026-07-25T01:00:00.000Z"),
      toMillis: () => 1
    };
    const existingAttachment = { id: "file-1", name: "既存資料.pdf", contentType: "application/pdf", size: 100, storagePath: "reports/employee-1/work-log-work-log-1/file.pdf", downloadUrl: "https://example.com/file.pdf" };
    apiMocks.watchWorkLogs.mockImplementationOnce((_userId, _date, callback) => {
      callback([{
        id: "work-log-1",
        userId: "employee-1",
        workDate: "2026-07-25",
        tagId: "market_research",
        tagLabel: "市場調査",
        text: "資料を確認した",
        attachments: [existingAttachment],
        createdAt: timestamp,
        updatedAt: timestamp
      }]);
      return () => undefined;
    });

    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} onDone={vi.fn()} notify={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "編集" }));
    const memo = screen.getByPlaceholderText("今行った仕事を短く入力（複数行可）");
    expect(memo).toHaveValue("資料を確認した");
    expect(screen.getByText("追加済みの報告を編集中です")).toBeInTheDocument();

    fireEvent.change(memo, { target: { value: "資料を確認し、条件を追記した" } });
    fireEvent.click(screen.getByRole("button", { name: "変更を保存" }));

    await waitFor(() => expect(apiMocks.updateWorkLog).toHaveBeenCalledWith(
      "work-log-1",
      expect.objectContaining({ tagId: "market_research", tagLabel: "市場調査", text: "資料を確認し、条件を追記した" }),
      expect.objectContaining({ uid: "employee-1" }),
      [],
      [existingAttachment]
    ));
    expect(apiMocks.addWorkLog).not.toHaveBeenCalled();
  });

  it("discloses attachment analysis and reports a cached draft without another API generation", async () => {
    const timestamp = {
      toDate: () => new Date("2026-07-25T01:00:00.000Z"),
      toMillis: () => 1
    };
    apiMocks.watchWorkLogs.mockImplementationOnce((_userId, _date, callback) => {
      callback([{
        id: "work-log-1",
        userId: "employee-1",
        workDate: "2026-07-25",
        tagId: "market_research",
        tagLabel: "市場調査",
        text: "資料を確認した",
        attachments: [{ id: "file-1", name: "資料.pdf", contentType: "application/pdf", size: 100, storagePath: "reports/employee-1/work-log-work-log-1/file.pdf" }],
        createdAt: timestamp,
        updatedAt: timestamp
      }]);
      return () => undefined;
    });
    apiMocks.generateReportDraft.mockResolvedValueOnce({
      category: "市場調査",
      area: "",
      destinations: "",
      activities: "【市場調査】資料を確認した。",
      findings: "",
      nextPlan: "",
      aiMeta: {
        cached: true,
        successfulGenerations: 1,
        analyzedAttachmentCount: 1,
        analyzedAttachmentNames: ["資料.pdf"],
        skippedLinkCount: 0
      }
    });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    const notify = vi.fn();

    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} onDone={vi.fn()} notify={notify} />);

    expect(screen.getByText(/保存した添付ファイルは.*OpenAI APIへ送信/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "AIでメモ・添付から日報を作成" }));

    await waitFor(() => expect(apiMocks.generateReportDraft).toHaveBeenCalled());
    expect(await screen.findByText("保存済み下書きを再利用")).toBeInTheDocument();
    expect(screen.getByText(/送信済み：資料.pdf/)).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith("success", expect.stringContaining("API再実行なし"));
  });

  it.each([
    ["ja", "functions/unauthenticated", "ログイン状態またはアプリ認証を更新できませんでした。通信状態を確認し、もう一度日報を作成してください。入力内容は保持しています。"],
    ["ja", "appCheck/fetch-network-error", "アプリ認証を確認できませんでした。通信状態を確認し、もう一度日報を作成してください。入力内容は保持しています。"],
    ["ja", "appCheck/initial-throttle", "アプリ認証の再試行が一時的に制限されています。ログインを繰り返すだけでは、この接続制限は解除されません。入力内容はこの画面に保持しています。未保存の内容を控えてからページを再読み込みし、改善しない場合は管理担当者へ連絡してください。"],
    ["ja", "appCheck/throttled", "アプリ認証の再試行が一時的に制限されています。ログインを繰り返すだけでは、この接続制限は解除されません。入力内容はこの画面に保持しています。未保存の内容を控えてからページを再読み込みし、改善しない場合は管理担当者へ連絡してください。"],
    ["zh-CN", "appCheck/initial-throttle", "应用验证暂时限制重试。仅反复登录无法解除此连接验证限制。输入内容仍保留在此页面。请先备份未保存的内容，再刷新页面；如仍未恢复，请联系管理员。"],
    ["zh-CN", "appCheck/throttled", "应用验证暂时限制重试。仅反复登录无法解除此连接验证限制。输入内容仍保留在此页面。请先备份未保存的内容，再刷新页面；如仍未恢复，请联系管理员。"]
  ])("preserves report input and attachments in %s after %s and allows another attempt", async (locale, code, message) => {
    i18n.locale = locale;
    const timestamp = {
      toDate: () => new Date("2026-09-07T01:00:00.000Z"),
      toMillis: () => 1
    };
    apiMocks.watchWorkLogs.mockImplementationOnce((_userId, _date, callback) => {
      callback([{
        id: "work-log-1",
        userId: "employee-1",
        workDate: "2026-09-07",
        tagId: "market_research",
        tagLabel: "市場調査",
        text: "会議資料を確認した",
        attachments: [{ id: "file-1", name: "会議資料.pdf", contentType: "application/pdf", size: 100, downloadUrl: "https://example.com/minutes.pdf" }],
        createdAt: timestamp,
        updatedAt: timestamp
      }]);
      return () => undefined;
    });
    apiMocks.generateReportDraft.mockRejectedValueOnce(Object.assign(new Error("Unauthenticated"), { code }));
    const notify = vi.fn();
    const { container } = render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} onDone={vi.fn()} notify={notify} />);
    const memo = screen.getByPlaceholderText(locale === "ja" ? "今行った仕事を短く入力（複数行可）" : "简短填写刚完成的工作（可多行）");
    const activities = screen.getByPlaceholderText(locale === "ja" ? "AI下書きを確認・修正するか、手入力してください" : "请确认并修改AI草稿，或手动填写");
    fireEvent.change(memo, { target: { value: "追記中の業務メモ" } });
    fireEvent.change(activities, { target: { value: "手入力した日報本文" } });
    fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"]')!, {
      target: { files: [new File(["notes"], "追加資料.pdf", { type: "application/pdf" })] }
    });

    const generateButton = screen.getByRole("button", { name: locale === "ja" ? "AIでメモ・添付から日報を作成" : "用AI根据备忘和附件生成日报" });
    fireEvent.click(generateButton);

    await waitFor(() => expect(notify).toHaveBeenCalledWith("error", message));
    expect(memo).toHaveValue("追記中の業務メモ");
    expect(activities).toHaveValue("手入力した日報本文");
    expect(screen.getByText("会議資料を確認した")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "会議資料.pdf" })).toHaveAttribute("href", "https://example.com/minutes.pdf");
    expect(screen.getByText("追加資料.pdf")).toBeInTheDocument();
    expect(generateButton).toBeEnabled();
    expect(apiMocks.removeWorkLog).not.toHaveBeenCalled();
  });

  it("opens and submits the saved draft for the calendar date", async () => {
    const timestamp = {
      toDate: () => new Date("2026-09-01T08:00:00.000Z"),
      toMillis: () => new Date("2026-09-01T08:00:00.000Z").getTime()
    };
    const provisional = {
      id: "auto-report-1",
      userId: "employee-1",
      userName: "テスト社員",
      reportDate: "2026-09-01",
      sourceLanguage: "ja",
      category: "社内業務",
      area: "",
      destinations: "",
      activities: "【社内業務】\n資料を整理した。",
      findings: "",
      nextPlan: "",
      attachments: [],
      status: "provisional",
      creationMethod: "auto_clock_out",
      translationStatus: "not_required",
      translationAttempts: 0,
      reviewStatus: "unreviewed",
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp
    } as const;
    apiMocks.submitReport.mockResolvedValueOnce({ id: provisional.id, translationStatus: "not_required" });
    const onDone = vi.fn();

    const { container } = render(<ReportPage reports={[provisional as never]} categories={[]} attendance={[]} editing={provisional as never} reviewFromCalendar onDone={onDone} notify={vi.fn()} />);

    expect(screen.getByText("自動作成済み・本人未確認")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "自動作成された日報を確認" })).toHaveFocus();
    expect(container.querySelector('input[type="date"]')).not.toBeInTheDocument();
    expect(screen.getByText("元の業務メモを表示").closest("details")).not.toHaveAttribute("open");
    expect(screen.queryByText("correctionReason")).not.toBeInTheDocument();
    const activities = screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください");
    expect(activities).toHaveValue(provisional.activities);
    expect(apiMocks.watchWorkLogs).toHaveBeenCalledWith("employee-1", provisional.reportDate, expect.any(Function), expect.any(Function));
    expect(apiMocks.generateReportDraft).not.toHaveBeenCalled();
    expect(apiMocks.submitReport).not.toHaveBeenCalled();
    fireEvent.change(activities, { target: { value: "資料の確認と整理を完了した。" } });

    fireEvent.click(screen.getByRole("button", { name: "内容を確認して正式提出" }));
    await waitFor(() => expect(apiMocks.submitReport).toHaveBeenCalledWith(expect.objectContaining({
      reportId: provisional.id,
      reportDate: provisional.reportDate,
      fields: expect.objectContaining({ activities: "資料の確認と整理を完了した。" }),
      correctionReason: undefined
    })));
    expect(onDone).toHaveBeenCalledOnce();
  });
});

describe("weekly To Do memo integration", () => {
  it("displays and edits imported work with its tag while preserving the report body", async () => {
    const timestamp = { toDate: () => new Date("2026-10-19T01:00:00Z"), toMillis: () => 1 };
    apiMocks.watchWorkLogs.mockImplementationOnce((_uid, _date, callback) => {
      callback([{ id: "todo-import", userId: "employee-1", workDate: "2026-10-19", tagId: "weekly_todo", tagLabel: "今週のTo Do", text: "【今週のTo Do】資料の確認\n今週の進捗：50％", attachments: [], createdAt: timestamp, updatedAt: timestamp }]); return () => undefined;
    });
    render(<ReportPage reports={[]} categories={[]} attendance={[]} editing={null} initialDate="2026-10-19" onDone={vi.fn()} notify={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください"), { target: { value: "手入力している日報本文" } });
    expect(screen.getByText(/今週の進捗：50％/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "編集" }));
    fireEvent.click(screen.getByRole("button", { name: "変更を保存" }));
    await waitFor(() => expect(apiMocks.updateWorkLog).toHaveBeenCalledWith("todo-import", expect.objectContaining({ tagId: "weekly_todo", tagLabel: "今週のTo Do" }), expect.anything(), [], []));
    expect(screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください")).toHaveValue("手入力している日報本文"); expect(apiMocks.submitReport).not.toHaveBeenCalled();
  });
});

describe("今日のTo Doの日報連携", () => {
  const log = { id: "daily_1", dailyTodoId: "one", userId: "employee-1", workDate: "2026-12-16",
    tagId: "daily_todo", tagLabel: "今日のTo Do", text: "請求書の確認", attachments: [] };
  const props = { reports: [], categories: [], attendance: [], initialDate: log.workDate, onDone: vi.fn(), notify: vi.fn() };
  it("reflects only the selected day's completed lines, without duplicate memo actions or overwriting edits", () => {
    let publish!: (rows: unknown[]) => void;
    apiMocks.watchWorkLogs.mockImplementation((_uid, _date, callback) => { publish = callback; return () => undefined; });
    render(<ReportPage {...props} editing={null} />);
    const body = screen.getByPlaceholderText("AI下書きを確認・修正するか、手入力してください");
    act(() => publish([log, { ...log, id: "daily_2", workDate: "2026-12-15", text: "前日の項目" }]));
    expect(body).toHaveValue(log.text);
    expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
    act(() => publish([]));
    expect(body).toHaveValue("");
    fireEvent.change(body, { target: { value: "手入力" } });
    act(() => publish([log]));
    expect(body).toHaveValue("手入力");
  });
  it("leaves a submitted report untouched", () => {
    apiMocks.watchWorkLogs.mockImplementationOnce((_uid, _date, callback) => { callback([log]); return () => undefined; });
    const report = { id: "r", userId: log.userId, reportDate: log.workDate, activities: "提出済みの本文", category: "社内業務", status: "submitted", sourceLanguage: "ja", area: "", destinations: "", findings: "", nextPlan: "" } as import("../types").DailyReport;
    render(<ReportPage {...props} editing={report} />);
    expect(screen.getByDisplayValue("提出済みの本文")).toBeVisible();
    expect(screen.getByText(log.text)).toBeVisible();
  });
});
