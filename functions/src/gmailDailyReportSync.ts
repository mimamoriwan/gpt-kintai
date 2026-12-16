import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import { gmailDailyReportSearch, parseGmailDailyReport, projectGmailDailyReports, type GmailMessage, type ImportedGmailReport } from "./gmailDailyReport.js";

const gmailApi = "https://gmail.googleapis.com/gmail/v1/users/me";
const lookbackMs = 2 * 24 * 60 * 60 * 1000;
const gmailConfigSchema = z.strictObject({
  ownerEmail: z.email(),
  mailboxEmail: z.email(),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  refreshToken: z.string().min(1),
  startDate: z.iso.date()
});

type GmailConfig = z.infer<typeof gmailConfigSchema>;
type ImportStatus = "syncing" | "connected" | "reauthorize" | "error";
type ImportState = {
  mailboxKey: string;
  status: ImportStatus;
  lastSuccessfulAt: number | null;
};

class GmailImportError extends Error {
  constructor(readonly status: ImportStatus, code: string) { super(code); }
}

export function readGmailDailyReportConfig(raw: string): GmailConfig | null {
  try {
    const config = gmailConfigSchema.parse(JSON.parse(raw));
    return { ...config, ownerEmail: config.ownerEmail.toLowerCase(), mailboxEmail: config.mailboxEmail.toLowerCase() };
  } catch {
    return null;
  }
}

function ownerRef(firestore: Firestore, uid: string) {
  return firestore.collection("privateGmailDailyReports").doc(uid);
}

async function refreshGmailAccess(config: GmailConfig, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token"
    }),
    signal: AbortSignal.timeout(20_000)
  });
  const result = await response.json() as { access_token?: string; error?: string };
  if (response.ok && result.access_token) return result.access_token;
  if (result.error === "invalid_grant" || result.error === "invalid_client") {
    throw new GmailImportError("reauthorize", "gmail_oauth_access_rejected");
  }
  throw new GmailImportError("error", "gmail_oauth_unavailable");
}

export async function syncGmailDailyReports(
  firestore: Firestore,
  uid: string,
  config: GmailConfig,
  startedAt = Date.now(),
  fetcher: typeof fetch = fetch
): Promise<void> {
  const owner = ownerRef(firestore, uid);
  const mailboxKey = createHash("sha256").update(config.mailboxEmail).digest("hex");
  const current = (await owner.get()).data() as ImportState | undefined;
  const lastSuccessfulAt = current?.mailboxKey === mailboxKey ? current.lastSuccessfulAt : null;
  const earliest = Date.parse(`${config.startDate}T00:00:00+09:00`);
  const after = Math.max(earliest, (lastSuccessfulAt ?? earliest) - lookbackMs);
  const messages = owner.collection("mailboxes").doc(mailboxKey).collection("messages");
  await owner.set({ mailboxKey, status: "syncing", lastSuccessfulAt } satisfies ImportState);
  try {
    const accessToken = await refreshGmailAccess(config, fetcher);
    async function get<T>(path: string, allowMissing = false): Promise<T | null> {
      const response = await fetcher(`${gmailApi}/${path}`, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(20_000)
      });
      if (allowMissing && response.status === 404) return null;
      if (response.status === 401 || response.status === 403) throw new GmailImportError("reauthorize", "gmail_read_access_rejected");
      if (!response.ok) throw new GmailImportError("error", "gmail_read_unavailable");
      const data = await response.json();
      if (!data || typeof data !== "object") throw new GmailImportError("error", "gmail_invalid_response");
      return data as T;
    }
    const profile = await get<{ emailAddress?: string }>("profile");
    if (profile?.emailAddress?.toLowerCase() !== config.mailboxEmail) {
      throw new GmailImportError("reauthorize", "gmail_mailbox_mismatch");
    }
    const query = `after:${Math.floor(after / 1000) - 1} from:${config.mailboxEmail} to:${config.mailboxEmail} ${gmailDailyReportSearch}`;
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ labelIds: "SENT", q: query, maxResults: "100" });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await get<{ messages?: { id: string }[]; nextPageToken?: string }>(`messages?${params}`);
      const ids = [...new Set(page?.messages?.map(({ id }) => id) || [])];
      if (ids.some((id) => !/^[a-zA-Z0-9_-]{1,100}$/.test(id))) throw new GmailImportError("error", "gmail_invalid_message_id");
      const refs = ids.map((id) => messages.doc(id));
      const newMessages = refs.length ? (await firestore.getAll(...refs)).filter((snapshot) => !snapshot.exists) : [];
      for (let offset = 0; offset < newMessages.length; offset += 8) {
        await Promise.all(newMessages.slice(offset, offset + 8).map(async ({ ref, id }) => {
          const message = await get<GmailMessage>(`messages/${id}?format=full`, true);
          if (!message) return;
          if (message.id !== id) throw new GmailImportError("error", "gmail_invalid_message_response");
          const parsed = parseGmailDailyReport(message, config.mailboxEmail);
          if (!parsed || Date.parse(parsed.sentAt) < earliest) return;
          // A retry uses the same Gmail ID and can never generate a second record.
          await ref.set({ ...parsed, unassigned: parsed.dates.length === 0 });
        }));
      }
      pageToken = page?.nextPageToken;
      if (pageToken && tokens.has(pageToken)) throw new GmailImportError("error", "gmail_repeated_page_token");
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
    await owner.set({ mailboxKey, status: "connected", lastSuccessfulAt: startedAt } satisfies ImportState);
  } catch (error) {
    const status = error instanceof GmailImportError ? error.status : "error";
    await owner.set({ mailboxKey, status, lastSuccessfulAt } satisfies ImportState);
    // Do not put Gmail data or credentials in Cloud Logging.
    throw new Error(error instanceof GmailImportError ? error.message : "gmail_report_sync_failed");
  }
}

export async function readPrivateGmailDailyReports(firestore: Firestore, uid: string, reportDate: string) {
  const owner = ownerRef(firestore, uid);
  const state = (await owner.get()).data() as ImportState | undefined;
  if (!state) return null;
  const messages = owner.collection("mailboxes").doc(state.mailboxKey).collection("messages");
  const [dated, unassigned] = await Promise.all([
    messages.where("dates", "array-contains", reportDate).get(),
    messages.where("unassigned", "==", true).get()
  ]);
  return {
    status: state.status,
    lastSuccessfulAt: state.lastSuccessfulAt ? new Date(state.lastSuccessfulAt).toISOString() : null,
    items: projectGmailDailyReports(dated.docs.map((item) => item.data() as ImportedGmailReport), reportDate),
    unassigned: projectGmailDailyReports(unassigned.docs.map((item) => item.data() as ImportedGmailReport), reportDate)
  };
}
