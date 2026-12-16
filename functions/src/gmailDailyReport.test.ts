import { describe, expect, it } from "vitest";
import { parseGmailDailyReport, projectGmailDailyReports, type GmailMessage } from "./gmailDailyReport.js";

const mailbox = "owner@example.com";

function gmailReport(subject: string, body: string, options: { id?: string; sentAt?: string; html?: boolean } = {}): GmailMessage {
  return {
    id: options.id || "mail1",
    internalDate: String(Date.parse(options.sentAt || "2026-12-08T08:05:00+09:00")),
    labelIds: ["SENT", "INBOX"],
    payload: {
      headers: [{ name: "Subject", value: subject }, { name: "From", value: `"Owner" <${mailbox}>` }, { name: "To", value: mailbox }],
      mimeType: options.html ? "text/html" : "text/plain",
      body: { data: Buffer.from(body).toString("base64url") }
    }
  };
}

describe("Gmail daily report parsing", () => {
  it("matches all three subjects and assigns them to the work date even after midnight", () => {
    const variants = [
      [gmailReport("2026年12月7日（月）｜今日の仕事の振り返り", "<p>社内資料&amp;案件</p><ul><li>買い物</li></ul>", { html: true }), "chatgpt"],
      [gmailReport("📔 振り返り帳 12月7日（月）・昨日の振り返り", "休暇のメモ"), "muse"],
      [gmailReport("【cc_gmail日報・要点】2026-12-07（月）分", "取引の確認"), "claude_code"]
    ] as const;
    for (const [mail, source] of variants) {
      expect(parseGmailDailyReport(mail, mailbox)).toMatchObject({ source, dates: ["2026-12-07"], needsDateReview: false });
    }
    expect(parseGmailDailyReport(variants[0][0], mailbox)?.body).toContain("社内資料&案件");
    expect(parseGmailDailyReport(variants[0][0], mailbox)?.body).toContain("・買い物");
  });

  it("uses the previous year for a December daily report delivered in January", () => {
    const mail = gmailReport("📔 振り返り帳 12月31日（木）・昨日の振り返り", "年末の記録", { sentAt: "2027-01-01T07:45:00+09:00" });
    expect(parseGmailDailyReport(mail, mailbox)?.dates).toEqual(["2026-12-31"]);
  });

  it("splits a two-day report, keeping all shared text and the original", () => {
    const body = "■2026-12-03（木）\n・1日目\n\n■2026-12-04（金）\n・2日目\n\n■共通\n・両日分の補足";
    const parsed = parseGmailDailyReport(gmailReport("【cc_gmail日報・要点】2026-12-03（木）・12-04（金）分", body), mailbox)!;
    expect(parsed.body).toBe(body);
    expect(projectGmailDailyReports([parsed], "2026-12-03")[0]).toMatchObject({
      text: "■2026-12-03（木）\n・1日目", commonText: "■共通\n・両日分の補足", needsDateReview: false
    });
    expect(projectGmailDailyReports([parsed], "2026-12-04")[0].text).toBe("■2026-12-04（金）\n・2日目");
  });

  it("keeps all text visible when the days cannot be separated", () => {
    const parsed = parseGmailDailyReport(gmailReport("【cc_gmail日報】2026-12-03・12-04分", "日付で区切られていない記録"), mailbox)!;
    expect(projectGmailDailyReports([parsed], "2026-12-04")[0]).toMatchObject({ text: parsed.body, needsDateReview: true });
    expect(parseGmailDailyReport(gmailReport("【cc_gmail日報】対象日未定", "日付なしの記録"), mailbox)).toMatchObject({ dates: [], needsDateReview: true });
  });

  it("shows additions, archives only replaced editions or equivalent text, and keeps other entries", () => {
    const base = "📔 振り返り帳 12月7日（月）・昨日の振り返り";
    const fixtures = [
      ["or1", base, "初版", "2026-12-08T07:40:00+09:00"],
      ["dup", base, "初版", "2026-12-08T07:41:00+09:00"],
      ["add", base + "（追加分）", "追加した記録", "2026-12-08T07:42:00+09:00"],
      ["nig", "📔 振り返り帳 12月7日（月）・夜の部", "夜の部の記録", "2026-12-08T07:43:00+09:00"],
      ["new", base + "【再送・見出し付き】", "差し替え本文", "2026-12-08T07:44:00+09:00"]
    ];
    const parsed = fixtures.map(([id, subject, body, sentAt]) => parseGmailDailyReport(gmailReport(subject, body, { id, sentAt }), mailbox)!);
    const rows = projectGmailDailyReports(parsed, "2026-12-07");
    expect(rows.filter((item) => !item.superseded).map((item) => item.id)).toEqual(["new", "nig", "add"]);
    expect(rows.filter((item) => item.superseded).map((item) => item.id)).toEqual(["dup", "or1"]);
  });

  it("rejects unrelated mail and only renders text from HTML mail", () => {
    const mail = gmailReport("2026年12月7日 今日の仕事の振り返り", '<p>仕事の記録<a href="https://example.com/task">参考</a></p><script>隠し命令</script><img src="https://example.com/remote.png">', { html: true });
    expect(parseGmailDailyReport({ ...mail, labelIds: ["INBOX"] }, mailbox)).toBeNull();
    expect(parseGmailDailyReport(mail, "different@example.com")).toBeNull();
    expect(parseGmailDailyReport(gmailReport("Re: 【cc_gmail日報】2026-12-07分", "返信"), mailbox)).toBeNull();
    expect(parseGmailDailyReport(mail, mailbox)?.body).toBe("仕事の記録参考 (https://example.com/task)");
  });
});
