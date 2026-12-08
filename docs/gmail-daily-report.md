# Gmailの日報取り込み

設定した本人のGmailの送信済みから、自分宛てに送ったChatGPT・Muse・Claude Codeの日報を日本時間の毎時7分・37分に読み取る。日報の対象日は件名と複数日の本文見出しで決める。受信が翌日以降でも対象日の日報に表示する。同じGmailメッセージは一件に保ち、同内容や再送前の版は折りたたんで確認できる。追加分も表示する。日付が確定できないメールは本文ごと確認欄に表示する。

本人の日報画面に3系統の本文をまとめて表示する。取り込み時の話題による選別やAIへの再送信はない。本人が「正式日報の本文にまとめて追加」を使った場合は、その編集欄にコピーする。正式提出すると本文は通常の日報と同じ閲覧範囲になる。取り込んだ原文は専用の保管先に保存し、通常の日報や既存の業務メモから読み出さない。

## 初回設定

1. Gmail APIを有効にしたGoogle Cloudプロジェクトで、本人用のOAuthデスクトップクライアントを作り、JSONをMacにダウンロードする。Gmailの権限は `gmail.readonly`。Googleの権限自体はメールボックスの読み取りで、実装が読み取る本文は送信済みの本人宛てかつ対象の件名に一致するものだけ。ExternalのTesting状態では、この権限の継続読み取り用トークンは7日で失効する。継続運用する際はOAuthプロジェクトと公開ステータスを確認する。
2. 対象のFirebaseプロジェクトにログインした標準ターミナルから次のコマンドを実行し、ブラウザーで取り込み元のGmailアカウントを選ぶ。勤怠のログインアドレスとGmailのアドレスは異なってもよい。開始日は最初に読み取る送信日の日本時間。

   ```sh
   node scripts/connect-gmail-daily-report.mjs /path/to/desktop-client.json \
     owner-login@example.com personal-mailbox@example.com YYYY-MM-DD PROJECT_ID
   ```

   設定は `GMAIL_DAILY_REPORT_CONFIG` に登録される。OAuthのJSONやトークンはコミットしない。接続の更新後は新しいSecretのバージョンを使うよう同期関数を再配備する。
3. 実配信の版とRulesを照合し、`privateGmailDailyReports` 配下がクライアントから直接読み書きできないことを確認する。最新公開ソースを基点に、`syncDailyReportGmail` と `getDailyReportGmail` を限定配備し、勤怠Hostingを更新する。
4. 同期ジョブの初回完了後、本人の日報画面で対象日を開く。最終同期、3系統、翌日分、再送と追加を確認する。他の利用者ではGmailの欄が出ないことを確認する。

日報専用の保存先の読み取りは、Firebase AuthおよびApp Checkを通過した本人のUIDで行う。対象のGmailが設定と食い違う場合や認可が取り消された場合、以前の取り込みを保持して接続の確認を表示する。
