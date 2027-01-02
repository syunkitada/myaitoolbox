# `web/src/api/`

バックエンドのREST APIに接続する型定義、リクエスト処理、エラー処理をまとめます。

## Index

| パス | 役割 |
| --- | --- |
| [`client.ts`](./client.ts) | タスクテンプレート・タスク、ファイル実行ジョブ、Gitとworktree、Herdr Agent、Codex会話履歴・新規会話・フォーク・名前変更・削除・archive解除・ターン取得・WebSocketイベント・全プロジェクトの稼働中および指定時刻以降の終了/cron archive session、予約プロンプト、Stats、内部ブラウザの承認モードと監査ログなどのAPI型と呼び出し。 |
| [`client.test.ts`](./client.test.ts) | APIクライアントのリクエストとエラー処理のテスト。 |
