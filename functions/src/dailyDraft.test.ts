import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MAX_DAILY_DRAFT_BYTES,
  MAX_DAILY_DRAFT_CACHE_ENTRIES,
  appendDailyDraftCache,
  assertDailyDraftAttachmentLimits,
  dailyDraftAttachmentContent,
  findDailyDraftCache,
  prepareDailyDraftSource
} from "./dailyDraft.js";

describe("daily report draft sources", () => {
  const settings = { reportDate: "2026-07-25", sourceLanguage: "ja" as const, hasTravel: false };

  it("creates a stable fingerprint source and associates files with each memo", () => {
    const source = prepareDailyDraftSource(settings, [
      {
        id: "later",
        tagLabel: "商談",
        text: "見積条件を確認",
        createdAtMillis: 20,
        attachments: [
          { id: "b", name: "見積書.pdf", contentType: "application/pdf", size: 1200, storagePath: "reports/u/work-log-later/b.pdf" },
          { id: "c", name: "商品画像.png", contentType: "image/png", size: 900, storagePath: "reports/u/work-log-later/c.png" }
        ]
      },
      { id: "first", tagLabel: "調査", text: "市場を確認", createdAtMillis: 10, attachments: [{ id: "link", name: "参考", linkUrl: "https://example.com" }] }
    ]);

    expect(source.memoSources.map((item) => item.sourceRef)).toEqual(["workLog:first", "workLog:later"]);
    expect(source.memoSources[1].attachmentRefs).toEqual(["attachment:later:b", "attachment:later:c"]);
    expect(source.files.map((item) => item.name)).toEqual(["見積書.pdf", "商品画像.png"]);
    expect(source.skippedLinkCount).toBe(1);
    expect(prepareDailyDraftSource(settings, [
      { id: "first", tagLabel: "調査", text: "市場を確認", createdAtMillis: 10, attachments: [{ id: "link", name: "参考", linkUrl: "https://example.com" }] },
      {
        id: "later",
        tagLabel: "商談",
        text: "見積条件を確認",
        createdAtMillis: 20,
        attachments: [
          { id: "b", name: "見積書.pdf", contentType: "application/pdf", size: 1200, storagePath: "reports/u/work-log-later/b.pdf" },
          { id: "c", name: "商品画像.png", contentType: "image/png", size: 900, storagePath: "reports/u/work-log-later/c.png" }
        ]
      }
    ]).fingerprintJson).toBe(source.fingerprintJson);
  });

  it("rejects more than the daily file and byte limits", () => {
    const file = { sourceRef: "a", workLogId: "l", tag: "調査", id: "a", name: "a.pdf", contentType: "application/pdf", size: 1, storagePath: "a" };
    expect(() => assertDailyDraftAttachmentLimits(Array.from({ length: 11 }, (_, index) => ({ ...file, id: String(index) })))).toThrow("1日10件");
    expect(() => assertDailyDraftAttachmentLimits([{ ...file, size: MAX_DAILY_DRAFT_BYTES + 1 }])).toThrow("20MB");
  });

  it("sends a saved PDF at high image detail and keeps the other attachment formats", () => {
    const bytes = Buffer.from("sample");
    expect(dailyDraftAttachmentContent({ name: "資料.pdf", contentType: "application/pdf", bytes })).toEqual({
      type: "input_file",
      filename: "資料.pdf",
      file_data: "data:application/pdf;base64,c2FtcGxl",
      detail: "high"
    });
    expect(dailyDraftAttachmentContent({ name: "写真.png", contentType: "image/png", bytes })).toEqual({
      type: "input_image",
      image_url: "data:image/png;base64,c2FtcGxl",
      detail: "low"
    });
    const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(dailyDraftAttachmentContent({ name: "資料.docx", contentType: word, bytes })).toEqual({
      type: "input_file",
      filename: "資料.docx",
      file_data: `data:${word};base64,c2FtcGxl`
    });
  });

  it("regenerates old PDF drafts without invalidating caches for work logs without PDFs", () => {
    const memo = { id: "log", text: "資料を確認" };
    const photo = { id: "photo", name: "写真.png", contentType: "image/png", size: 10, storagePath: "reports/u/work-log-log/photo.png" };
    const pdf = { id: "pdf", name: "資料.pdf", contentType: "application/pdf", size: 20, storagePath: "reports/u/work-log-log/pdf.pdf" };
    const withoutPdf = prepareDailyDraftSource(settings, [{ ...memo, attachments: [photo] }]);
    expect(withoutPdf.fingerprintJson).toBe(JSON.stringify({ ...settings, memoSources: withoutPdf.memoSources, files: withoutPdf.files }));

    const withPdf = prepareDailyDraftSource(settings, [{ ...memo, attachments: [photo, pdf] }]);
    const legacyFingerprint = JSON.stringify({ ...settings, memoSources: withPdf.memoSources, files: withPdf.files });
    const legacyHash = createHash("sha256").update(legacyFingerprint).digest("hex");
    const highDetailHash = createHash("sha256").update(withPdf.fingerprintJson).digest("hex");
    const cached = { contentHash: legacyHash, draft: { category: "調査" }, analyzedAttachmentCount: 2, skippedLinkCount: 0, generatedAt: "2026-07-25T00:00:00.000Z" };
    expect(findDailyDraftCache([cached], highDetailHash)).toBeNull();
    const regenerated = { ...cached, contentHash: highDetailHash };
    expect(findDailyDraftCache(appendDailyDraftCache([cached], regenerated), highDetailHash)).toEqual(regenerated);
  });

  it("finds an existing cached result for identical content", () => {
    const cached = { contentHash: "same", draft: { category: "調査" }, analyzedAttachmentCount: 1, skippedLinkCount: 0, generatedAt: "2026-07-25T00:00:00.000Z" };
    expect(findDailyDraftCache([cached], "same")).toEqual(cached);
    expect(findDailyDraftCache([cached], "different")).toBeNull();
  });

  it("keeps a bounded cache without limiting how many new drafts can be generated", () => {
    const entries = Array.from({ length: MAX_DAILY_DRAFT_CACHE_ENTRIES + 3 }, (_, index) => ({
      contentHash: `hash-${index}`,
      draft: { category: `category-${index}` },
      analyzedAttachmentCount: 0,
      skippedLinkCount: 0,
      generatedAt: `2026-07-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`
    }));
    const cache = entries.reduce((current, entry) => appendDailyDraftCache(current, entry), [] as typeof entries);
    expect(cache).toHaveLength(MAX_DAILY_DRAFT_CACHE_ENTRIES);
    expect(cache.at(-1)?.contentHash).toBe(`hash-${entries.length - 1}`);
  });
});
