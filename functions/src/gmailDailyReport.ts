import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { z } from "zod";
import { jstDate } from "./domain.js";

export const gmailDailyReportSearch = '{subject:cc_gmail日報 subject:振り返り帳 subject:"今日の仕事の振り返り"}';

const dayToken = /(?:(20\d{2})[-年./])?(\d{1,2})[-月./](\d{1,2})日?/g;
const isoDate = z.iso.date();
const skippedMarkup = new Set(["head", "script", "style", "template", "noscript", "svg", "iframe"]);
const blockMarkup = new Set(["article", "blockquote", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "p", "pre", "section", "table", "tr", "ul", "ol"]);

type GmailPart = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
};

export type GmailMessage = {
  id: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: GmailPart;
};

type ReportSource = "chatgpt" | "muse" | "claude_code";
type MessageKind = "report" | "resend" | "addition";
type DatedSection = { date: string; text: string };

export type ImportedGmailReport = {
  id: string;
  source: ReportSource;
  series: string;
  kind: MessageKind;
  subject: string;
  sentAt: string;
  dates: string[];
  sections: DatedSection[];
  commonText: string;
  body: string;
  needsDateReview: boolean;
};

export type GmailDailyReportItem = {
  id: string;
  source: ReportSource;
  kind: MessageKind;
  subject: string;
  sentAt: string;
  dates: string[];
  text: string;
  commonText: string;
  needsDateReview: boolean;
  superseded: boolean;
};

function subjectDetails(subject: string): { source: ReportSource; series: string; kind: MessageKind } | null {
  const title = subject.normalize("NFKC").trim();
  const kind = /再送/.test(title) ? "resend" : /追加分|追記/.test(title) ? "addition" : "report";
  if (/^【cc_gmail日報(?:・要点)?】/.test(title)) {
    return { source: "claude_code", series: "claude_code", kind };
  }
  if (/^(?:📔\s*)?振り返り帳\s/.test(title)) {
    const period = title.match(/(昼|夜)の部/)?.[1] || "日次";
    return { source: "muse", series: `muse:${period}`, kind };
  }
  if (/^(?:20\d{2}[-年./])?\d{1,2}[-月./]\d{1,2}日?[^\n]*今日の仕事の振り返り/.test(title)) {
    return { source: "chatgpt", series: "chatgpt", kind };
  }
  return null;
}

function datedTokens(value: string, lastDay: string): string[] {
  return [...value.normalize("NFKC").matchAll(dayToken)].flatMap((match) => {
    const [, year, month, day] = match;
    const monthAndDay = `${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    const lastYear = Number(lastDay.slice(0, 4));
    const candidates = year ? [year] : [String(lastYear), String(lastYear - 1)];
    const date = candidates.map((candidate) => `${candidate}-${monthAndDay}`)
      .find((candidate) => candidate <= lastDay && isoDate.safeParse(candidate).success);
    return date ? [date] : [];
  });
}

function splitReportDates(body: string, dates: string[], lastDay: string): { sections: DatedSection[]; commonText: string } {
  if (dates.length < 2) return { sections: dates.map((date) => ({ date, text: body })), commonText: "" };
  const lines = body.split("\n");
  const sections = new Map<string, string[]>();
  const common: string[] = [];
  let current = common;
  for (const line of lines) {
    const heading = line.trim().replace(/^[■◆#【\s]+/u, "").normalize("NFKC");
    const headingDate = /^(?:20\d{2}[-年./])?\d{1,2}[-月./]\d{1,2}日?(?:\s*\([月火水木金土日](?:曜(?:日)?)?\))?\s*(?:分)?\s*(?:】)?$/.test(heading)
      ? datedTokens(heading, lastDay)[0]
      : undefined;
    if (headingDate && dates.includes(headingDate)) {
      current = sections.get(headingDate) || [];
      sections.set(headingDate, current);
    } else if (/^\s*[■◆]/u.test(line)) {
      current = common;
    }
    current.push(line);
  }
  if (sections.size !== dates.length) return { sections: [], commonText: "" };
  return {
    sections: dates.map((date) => ({ date, text: sections.get(date)!.join("\n").trim() })),
    commonText: common.join("\n").trim()
  };
}

function textFromHtml(html: string): string {
  const text: string[] = [];
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ("value" in node) {
      text.push(node.value);
      return;
    }
    const tag = "tagName" in node ? node.tagName : "";
    if (skippedMarkup.has(tag)) return;
    if (tag === "br" || tag === "hr") text.push("\n");
    if (blockMarkup.has(tag)) text.push("\n");
    if (tag === "li") text.push("・");
    const start = text.length;
    if ("childNodes" in node) node.childNodes.forEach(visit);
    if (tag === "a" && "attrs" in node) {
      const url = node.attrs.find(({ name }) => name === "href")?.value;
      if (url && /^https?:\/\//i.test(url) && !text.slice(start).join("").includes(url)) text.push(` (${url})`);
    }
    if (blockMarkup.has(tag)) text.push("\n");
    if (tag === "td" || tag === "th") text.push("\t");
  }
  visit(parse(html));
  return text.join("");
}

function messageBody(part: GmailPart | undefined): string {
  if (!part || part.filename || part.headers?.some(({ name, value }) => /^content-disposition$/i.test(name) && /^attachment\b/i.test(value))) return "";
  if (part.body?.data && (part.mimeType === "text/plain" || part.mimeType === "text/html")) {
    const content = Buffer.from(part.body.data, "base64url").toString("utf8");
    return (part.mimeType === "text/html" ? textFromHtml(content) : content).replace(/\r\n?/g, "\n").trim();
  }
  const parts = part.parts || [];
  if (part.mimeType === "multipart/alternative") {
    const plain = parts.filter((item) => item.mimeType === "text/plain").map(messageBody).find(Boolean);
    return plain || parts.map(messageBody).find(Boolean) || "";
  }
  return parts.map(messageBody).filter(Boolean).join("\n\n");
}

function singleAddress(value: string): string {
  const addresses = value.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
  return addresses.length === 1 ? addresses[0].toLowerCase() : "";
}

export function parseGmailDailyReport(message: GmailMessage, mailboxEmail: string): ImportedGmailReport | null {
  if (!message.labelIds?.includes("SENT") || !/^[a-zA-Z0-9_-]{1,100}$/.test(message.id)) return null;
  const header = (name: string) => message.payload?.headers?.find((item) => item.name.toLowerCase() === name)?.value || "";
  if (singleAddress(header("from")) !== mailboxEmail || singleAddress(header("to")) !== mailboxEmail) return null;
  const subject = header("subject").trim();
  const details = subjectDetails(subject);
  if (!details) return null;
  const instant = new Date(Number(message.internalDate || NaN));
  if (!Number.isFinite(instant.getTime())) throw new Error("gmail_missing_message_date");
  const body = messageBody(message.payload);
  if (Buffer.byteLength(body) > 256 * 1024) throw new Error("gmail_report_body_too_large");
  const sentAt = instant.toISOString();
  const lastDay = jstDate(instant);
  const dates = [...new Set(datedTokens(subject, lastDay))];
  const { sections, commonText } = splitReportDates(body, dates, lastDay);
  return { id: message.id, ...details, subject, sentAt, dates, sections, commonText, body, needsDateReview: !dates.length || sections.length !== dates.length };
}

function comparableText(body: string): string {
  return body.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function projectGmailDailyReports(reports: ImportedGmailReport[], date: string): GmailDailyReportItem[] {
  const newestFirst = [...reports].sort((a, b) => b.sentAt.localeCompare(a.sentAt) || a.id.localeCompare(b.id));
  const replaced = new Set<string>();
  const seenTexts = new Set<string>();
  return newestFirst.map((report) => {
    const section = report.sections.find((item) => item.date === date);
    const text = section?.text ?? report.body;
    const commonText = section ? report.commonText : "";
    const archiveKey = `${report.series}:${report.dates.includes(date) ? date : report.dates.join(",")}`;
    const textKey = JSON.stringify([archiveKey, comparableText(text), comparableText(commonText)]);
    const superseded = seenTexts.has(textKey) || (report.kind !== "addition" && replaced.has(archiveKey));
    seenTexts.add(textKey);
    if (report.kind === "resend" && section && !report.needsDateReview) replaced.add(archiveKey);
    return {
      id: report.id,
      source: report.source,
      kind: report.kind,
      subject: report.subject,
      sentAt: report.sentAt,
      dates: report.dates,
      text,
      commonText,
      needsDateReview: report.needsDateReview,
      superseded
    };
  });
}
