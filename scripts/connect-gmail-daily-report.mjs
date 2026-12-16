import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

async function authorize({ clientId, mailboxEmail, verifier }) {
  const state = randomBytes(24).toString("base64url");
  const { promise, resolve, reject } = Promise.withResolvers();
  const server = createServer((request, response) => {
    const callback = new URL(request.url || "/", "http://127.0.0.1");
    const code = callback.searchParams.get("code");
    if (callback.pathname !== "/oauth2callback" || callback.searchParams.get("state") !== state) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(code ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end(code ? "Gmailの認証コードを受け取りました。ターミナルに戻って設定結果を確認してください。" : "Gmailの許可が完了しませんでした。");
    if (code) resolve(code);
    else reject(new Error("Gmailの許可が完了しませんでした。"));
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
      access_type: "offline",
      prompt: "consent",
      login_hint: mailboxEmail,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256"
    });
    const opened = spawnSync("open", [`https://accounts.google.com/o/oauth2/v2/auth?${params}`], { stdio: "ignore" });
    if (opened.status !== 0) throw new Error("Googleの認可画面を開けませんでした。");
    console.log("ブラウザーで対象のGmailアカウントを選び、読み取りを許可してください。");
    const timer = setTimeout(() => reject(new Error("Googleの認可を待つ時間が過ぎました。")), 5 * 60_000);
    try { return { code: await promise, redirectUri }; }
    finally { clearTimeout(timer); }
  } finally {
    server.close();
  }
}

async function connect([clientFile, ownerEmail, mailboxEmail, startDate, project]) {
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!clientFile || !email.test(ownerEmail || "") || !email.test(mailboxEmail || "")
    || !/^\d{4}-\d{2}-\d{2}$/.test(startDate || "") || !/^[a-z][a-z0-9-]{4,29}$/.test(project || "")) {
    throw new Error("使い方: node scripts/connect-gmail-daily-report.mjs <デスクトップOAuthのJSON> <勤怠のログインアドレス> <Gmailアドレス> <開始日 YYYY-MM-DD> <FirebaseプロジェクトID>");
  }
  const date = new Date(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== startDate) throw new Error("有効な開始日を指定してください。");
  const file = await readFile(clientFile, "utf8").then(JSON.parse).catch(() => null);
  const clientId = file?.installed?.client_id;
  const clientSecret = file?.installed?.client_secret;
  if (!clientId || !clientSecret) throw new Error("Google Cloudで作成したデスクトップアプリのOAuth JSONを指定してください。");

  const verifier = randomBytes(48).toString("base64url");
  const { code, redirectUri } = await authorize({ clientId, mailboxEmail, verifier });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(20_000)
  });
  const tokens = await response.json();
  if (!response.ok || !tokens.refresh_token || !tokens.access_token) throw new Error("Googleから継続読み取りの認証情報を取得できませんでした。");
  const profile = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { authorization: `Bearer ${tokens.access_token}` },
    signal: AbortSignal.timeout(20_000)
  });
  if (!profile.ok || (await profile.json()).emailAddress?.toLowerCase() !== mailboxEmail.toLowerCase()) {
    throw new Error("認可したGmailアカウントが指定と一致しないか、Gmail APIを利用できません。");
  }
  const config = JSON.stringify({ ownerEmail, mailboxEmail, clientId, clientSecret, refreshToken: tokens.refresh_token, startDate });
  const upload = spawnSync("firebase", ["functions:secrets:set", "GMAIL_DAILY_REPORT_CONFIG", "--project", project, "--data-file", "-", "--json", "--non-interactive"], {
    input: config,
    stdio: ["pipe", "inherit", "inherit"]
  });
  if (upload.status !== 0) throw new Error("FirebaseにGmail連携設定を登録できませんでした。");
  console.log("Gmailの読み取り設定を登録しました。");
}

try {
  await connect(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Gmail連携設定に失敗しました。");
  process.exitCode = 1;
}
