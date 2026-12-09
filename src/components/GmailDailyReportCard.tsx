import { useEffect, useState } from "react";
import { getDailyReportGmail, type GmailDailyReportItem, type PrivateGmailDailyReports } from "../services/api";
import type { Locale } from "../types";
import "./GmailDailyReportCard.css";

const names = { chatgpt: "ChatGPT", muse: "Muse", claude_code: "Claude Code" } as const;
const sources = Object.keys(names) as GmailDailyReportItem["source"][];
const refreshIntervalMs = 60_000;
const sourceStatuses = {
  imported: { ja: "取り込み済み", zh: "已导入", color: "green" },
  pending: { ja: "未取り込み", zh: "尚未导入", color: "amber" },
  review: { ja: "要確認", zh: "需确认", color: "amber" },
  unknown: { ja: "状況未確認", zh: "状态未确认", color: "soft" }
} as const;

function reportBlock(item: GmailDailyReportItem): string {
  return [`【${names[item.source]}】 ${item.subject}`, item.text, item.commonText].filter(Boolean).join("\n");
}

export function GmailDailyReportCard({ reportDate, locale, onAppend, disabled }: {
  reportDate: string;
  locale: Locale;
  onAppend: (texts: string[], superseded: string[]) => void;
  disabled: boolean;
}) {
  const [data, setData] = useState<PrivateGmailDailyReports | null>(null);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const ja = locale === "ja";
  const hasConnection = data !== null;

  useEffect(() => {
    let active = true;
    setLoading(true);
    void getDailyReportGmail(reportDate).then((result) => {
      if (active) {
        setData(result);
        setFailed(false);
      }
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [reportDate, version]);

  useEffect(() => {
    if (!hasConnection) return;
    function refreshVisibleCard() {
      if (document.visibilityState === "visible") setVersion((value) => value + 1);
    }
    const timer = window.setInterval(refreshVisibleCard, refreshIntervalMs);
    document.addEventListener("visibilitychange", refreshVisibleCard);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisibleCard);
    };
  }, [hasConnection]);

  if (!data) return null;
  const current = data.items.filter((item) => !item.superseded);
  const history = data.items.filter((item) => item.superseded);
  const accepted = current.filter((item) => !item.needsDateReview && (item.text || item.commonText));
  const readySources = new Set(accepted.map((item) => item.source));
  const receivedSources = new Set(current.map((item) => item.source));
  const hasConfirmedSync = !failed && data.status === "connected" && Boolean(data.lastSuccessfulAt);
  const lastSync = data.lastSuccessfulAt && new Intl.DateTimeFormat(ja ? "ja-JP" : "zh-CN", {
    timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(data.lastSuccessfulAt));
  const status = failed || data.status === "error"
    ? (ja ? "取り込み状況を確認できませんでした。" : "无法确认导入状态。")
    : data.status === "reauthorize"
      ? (ja ? "Gmailの接続を確認してください。" : "请检查 Gmail 连接。")
      : data.status === "syncing"
        ? (ja ? "Gmailと同期中" : "正在与 Gmail 同步")
        : lastSync ? (ja ? `最終同期 ${lastSync}` : `上次同步 ${lastSync}`) : "";

  function renderItem(item: GmailDailyReportItem) {
    return <details className="gmail-report-message" key={item.id}>
      <summary>
        <strong>{names[item.source]}</strong>
        <span>{item.subject}</span>
        {item.kind === "addition" && <small>{ja ? "追加分" : "补充"}</small>}
        {item.kind === "resend" && <small>{ja ? "再送" : "重发"}</small>}
        {item.needsDateReview && <small>{ja ? "対象日を確認" : "请确认日期"}</small>}
      </summary>
      <div className="gmail-report-message-body">
        {item.needsDateReview && item.dates.length > 1 && <small>{item.dates.join(" / ")}</small>}
        {item.text ? <p>{item.text}</p> : <p>{ja ? "本文を取得できませんでした。" : "未能获取正文。"}</p>}
        {item.commonText && <><strong>{ja ? "複数日分の共通記載" : "多日共用内容"}</strong><p>{item.commonText}</p></>}
      </div>
    </details>;
  }

  return <section className="card gmail-report-card" aria-labelledby="gmail-report-heading">
    <div className="gmail-report-header">
      <div>
        <h2 id="gmail-report-heading">{ja ? "Gmail日報の取り込み状況" : "Gmail 日报导入状态"}</h2>
        <small>{ja ? "本人のみ閲覧できます" : "仅本人可查看"}</small>
      </div>
      <button type="button" className="button ghost" disabled={loading} onClick={() => setVersion((value) => value + 1)}>
        {loading ? (ja ? "読み込み中…" : "正在读取…") : (ja ? "再読み込み" : "重新加载")}
      </button>
    </div>
    {status && <p className="gmail-report-status" role="status">{status}</p>}
    <ul className="gmail-report-sources" aria-label={ja ? "AI別の取り込み状況" : "各 AI 的导入状态"} aria-live="polite">
      {sources.map((source) => {
        const sourceStatus = sourceStatuses[readySources.has(source) ? "imported"
          : receivedSources.has(source) ? "review" : hasConfirmedSync ? "pending" : "unknown"];
        return <li key={source}>
          <strong>{source === "claude_code" ? "Claude Code（cc_gmail）" : names[source]}</strong>
          <span className={`tag ${sourceStatus.color}`}>{ja ? sourceStatus.ja : sourceStatus.zh}</span>
        </li>;
      })}
    </ul>
    {current.map(renderItem)}
    {history.length > 0 && <details className="gmail-report-extra">
      <summary>{ja ? "差し替え前・重複のメール" : "替换前或重复的邮件"} ({history.length})</summary>
      {history.map(renderItem)}
    </details>}
    {data.unassigned.length > 0 && <details className="gmail-report-extra">
      <summary>{ja ? "対象日を特定できなかったメール" : "未能确定日期的邮件"} ({data.unassigned.length})</summary>
      {data.unassigned.map(renderItem)}
    </details>}
    {accepted.length > 0 && <div className="gmail-report-actions">
      <button type="button" className="button secondary" disabled={disabled} onClick={() => onAppend(
        [...accepted].reverse().map(reportBlock),
        history.filter((item) => !item.needsDateReview).map(reportBlock)
      )}>
        {ja ? "正式日報の本文にまとめて追加" : "全部添加到正式日报正文"}
      </button>
      <small>{ja ? "追加した本文は、正式提出すると通常の日報と同じ範囲に共有されます。" : "添加的正文在正式提交后，按普通日报的范围共享。"}</small>
    </div>}
  </section>;
}
