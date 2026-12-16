import type { Firestore } from "firebase-admin/firestore";
import { describe, expect, it, vi } from "vitest";
import { readGmailDailyReportConfig, readPrivateGmailDailyReports, syncGmailDailyReports } from "./gmailDailyReportSync.js";

const mailbox = "mailbox@example.com";
const config = readGmailDailyReportConfig(JSON.stringify({
  ownerEmail: "owner@example.com", mailboxEmail: mailbox, clientId: "client",
  clientSecret: "secret", refreshToken: "refresh", startDate: "2026-12-07"
}))!;
const firstSync = Date.parse("2026-12-08T08:07:00+09:00");
const secondSync = Date.parse("2026-12-08T10:37:00+09:00");

function database() {
  const docs = new Map<string, Record<string, unknown>>();
  function collection(path: string) {
    return {
      doc: (id: string) => document(`${path}/${id}`),
      where: (field: string, operation: "array-contains" | "==", expected: string | boolean) => ({
        async get() {
          const children = [...docs.keys()].filter((key) => key.slice(0, key.lastIndexOf("/")) === path).map(document);
          const candidates = await Promise.all(children.map((ref) => ref.get()));
          return { docs: candidates.filter((item) => {
            const value = item.data()?.[field];
            return operation === "array-contains" ? Array.isArray(value) && value.includes(expected) : value === expected;
          }) };
        }
      })
    };
  }
  function document(path: string) {
    return {
      async get() { return { data: () => docs.get(path), exists: docs.has(path), ref: document(path), id: path.split("/").at(-1) }; },
      async set(value: Record<string, unknown>) { docs.set(path, value); },
      collection: (name: string) => collection(`${path}/${name}`)
    };
  }
  return { docs, db: { collection, getAll: (...refs: ReturnType<typeof document>[]) => Promise.all(refs.map((ref) => ref.get())) } as unknown as Firestore };
}

function sentMessage(id: string, subject: string, body: string, sentAt: string) {
  return {
    id, labelIds: ["SENT"], internalDate: String(Date.parse(sentAt)),
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "From", value: mailbox }, { name: "To", value: mailbox }, { name: "Subject", value: subject }],
      body: { data: Buffer.from(body).toString("base64url") }
    }
  };
}

describe("private Gmail report synchronization", () => {
  it("checks the mailbox, reads all pages, imports late arrivals once, and limits readback to the owner's records", async () => {
    const { db } = database();
    const messages = new Map([
      ["m1", sentMessage("m1", "2026年12月7日 今日の仕事の振り返り", "仕事の記録", "2026-12-07T17:58:00+09:00")],
      ["m2", sentMessage("m2", "📔 振り返り帳 12月7日（月）・昨日の振り返り", "個人の記録", "2026-12-08T07:43:00+09:00")]
    ]);
    const reads: string[] = [];
    const queries: string[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const request = new URL(String(url));
      if (request.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "access" });
      if (request.pathname.endsWith("/profile")) return Response.json({ emailAddress: mailbox });
      if (request.pathname.endsWith("/messages")) {
        expect(request.searchParams.get("labelIds")).toBe("SENT");
        queries.push(request.searchParams.get("q") || "");
        if (!request.searchParams.get("pageToken")) return Response.json({ messages: [{ id: "m1" }], nextPageToken: "next" });
        return Response.json({ messages: [...messages.keys()].slice(1).map((id) => ({ id })) });
      }
      const id = request.pathname.split("/").at(-1)!;
      reads.push(id);
      expect(request.searchParams.get("format")).toBe("full");
      return Response.json(messages.get(id)!);
    });
    await syncGmailDailyReports(db, "owner-id", config, firstSync, fetcher);
    messages.set("m3", sentMessage("m3", "【cc_gmail日報・要点】2026-12-07（月）分", "開発の記録", "2026-12-08T10:06:00+09:00"));
    await syncGmailDailyReports(db, "owner-id", config, secondSync, fetcher);
    expect(reads).toEqual(["m1", "m2", "m3"]);
    expect(queries.every((query) => query.includes(`from:${mailbox} to:${mailbox}`) && query.includes("振り返り帳"))).toBe(true);
    const owner = await readPrivateGmailDailyReports(db, "owner-id", "2026-12-07");
    expect(owner?.items.map((item) => item.text)).toEqual(["開発の記録", "個人の記録", "仕事の記録"]);
    expect(owner?.lastSuccessfulAt).toBe(new Date(secondSync).toISOString());
    expect((await readPrivateGmailDailyReports(db, "owner-id", "2026-12-08"))?.items).toEqual([]);
    expect(await readPrivateGmailDailyReports(db, "other-employee", "2026-12-07")).toBeNull();
    expect(await readPrivateGmailDailyReports(db, "other-manager", "2026-12-07")).toBeNull();
  });

  it("stops for a different mailbox before reading messages and keeps the prior checkpoint", async () => {
    const { db, docs } = database();
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("oauth2.googleapis.com")) return Response.json({ access_token: "access" });
      if (String(url).endsWith("/profile")) return Response.json({ emailAddress: mailbox });
      return Response.json({ messages: [] });
    });
    await syncGmailDailyReports(db, "owner-id", config, firstSync, fetcher);
    fetcher.mockClear();
    fetcher.mockImplementation(async (url) => String(url).endsWith("/profile")
      ? Response.json({ emailAddress: "other@example.com" })
      : Response.json({ access_token: "access" }));
    await expect(syncGmailDailyReports(db, "owner-id", config, secondSync, fetcher)).rejects.toThrow("gmail_mailbox_mismatch");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(docs.get("privateGmailDailyReports/owner-id")).toMatchObject({ status: "reauthorize", lastSuccessfulAt: firstSync });
  });
});
