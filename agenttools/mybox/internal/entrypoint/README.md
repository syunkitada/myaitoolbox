# `internal/entrypoint/`

外部との境界を実装するパッケージです。CLIとHTTPサーバーを組み立て、アプリケーション層のユースケースをGit、PTY、Herdr、ホスト統計と接続します。

## Index

| パス | 役割 |
| --- | --- |
| [`api/README.md`](./api/README.md) | `openapi.yaml` から生成されたAPI型・サーバーコード。 |
| [`agent_api.go`](./agent_api.go) | CLI向けのCodexセッション操作・保留要求応答・cron管理API。 |
| [`agent_cli.go`](./agent_cli.go) | `mybox agent` のセッション・cron管理コマンドとJSON APIクライアント。 |
| [`agent_cron_scheduler.go`](./agent_cron_scheduler.go) / [`agent_cron_scheduler_test.go`](./agent_cron_scheduler_test.go) | プロジェクト設定と共通state lockを使うCodex cron worker。runのトークン利用量を保存し、完了sessionをarchiveして失敗時は再試行する。 |
| [`browser_audit.go`](./browser_audit.go) | 内部ブラウザの秘匿値を含まない監査ログのプロジェクトスコープ付き検索API。 |
| [`browser.go`](./browser.go) | Playwright browser workerの起動、プロジェクト単位セッション、worker同時数上限、アイドルタイムアウト、制御権、ユーザー専用のセッション承認モード、戻る・進むを含む操作の監査記録、プロファイル、最新映像フレームの保持とWebSocket再接続時の再送、worker異常終了時のエラー保持と明示的再起動。 |
| [`bootstrap.go`](./bootstrap.go) | 設定・リポジトリ・ユースケースを組み立てる初期化処理。 |
| [`cli.go`](./cli.go) | CobraベースのCLIコマンドとオプション。 |
| [`cli_test.go`](./cli_test.go) | CLIコマンドのテスト。 |
| [`codex.go`](./codex.go) | Codex CLIの読み取り専用診断、プロジェクトの作業ディレクトリとGitルート、設定メタデータ、Config・AGENTS.md・Skills本文、Skillディレクトリ一覧、MCP設定の収集。本文取得時のパス検証、Config・AGENTS.md・Skillのシンボリックリンク対応、上限、Config秘匿値マスクも担当する。 |
| [`codex_test.go`](./codex_test.go) | Codex診断のCLI出力解析、本文取得、Skillディレクトリ一覧、パス検証、秘匿値マスク、部分エラーのHTTPテスト。 |
| [`codex_appserver.go`](./codex_appserver.go) | ローカルCodex app-serverの起動・JSON-RPC/WebSocket中継、スレッド単位のトークン利用量取得、プロジェクト範囲内の読み取り専用履歴、会話のフォーク・名前変更・archive解除と派生会話を含む完全削除、全ページ・アーカイブ済み会話を含むプロジェクト内会話の一括削除、未送信スレッドの購読期限・切断時解放、解除結果が不確かな購読の再試行と再接続前の照合、別のCodexアプリへの明示的な委譲時に全mybox接続と監視購読を解除し、自動再購読を抑止する処理、プロセス終了時の購読状態・該当WebSocket接続解放、全登録プロジェクトの稼働中・指定時刻以降の終了セッションとcron archive sessionを取得するAPI、ターン操作と承認応答、Plan/Defaultモード切替とGoalの取得・設定・一時停止・再開・削除、他プロセスの書き込み競合通知。 |
| [`codex_thread_titles.go`](./codex_thread_titles.go) / [`codex_thread_titles_test.go`](./codex_thread_titles_test.go) | token usage session IDに対応するCodexタイトルを、通常・アーカイブ済みthread listから補完。 |
| [`codex_appserver_test.go`](./codex_appserver_test.go) | Codex会話パスのプロジェクト境界、要求の許可リスト、読み取り専用履歴、全ページ・アーカイブ済み会話を含む一括削除と部分失敗、書き込み競合イベント、JSON-RPC ID、新規スレッド購読と購読解除、承認再試行、会話圧縮操作のテスト。 |
| [`codex_usage.go`](./codex_usage.go) | Codex app-serverの `account/rateLimits/read` と `account/usage/read` からクォータウィンドウ・クレジット・トークン利用量を取得し、キャッシュと縮退表示を行うStats用コレクタ。 |
| [`codex_usage_test.go`](./codex_usage_test.go) | Codex利用量のJSON解析、キャッシュと失敗時縮退、`/api/stats` への包含のテスト。 |
| [`stats_recorded_token_usage.go`](./stats_recorded_token_usage.go) / [`stats_recorded_token_usage_test.go`](./stats_recorded_token_usage_test.go) | Hookが保存した全sessionの直近7日token usageを集計するStats API処理とテスト。 |
| [`project_stats.go`](./project_stats.go) | 指定プロジェクトの `_project/stats.json` と任意のMarkdownを読み取り、形式・サイズ・プロジェクト境界を検証するAPI。 |
| [`project_stats_test.go`](./project_stats_test.go) | プロジェクトStatsの正常系、欠落・上限・schemaエラー、外部symlink拒否のHTTPテスト。 |
| [`file_execute.go`](./file_execute.go) | Filesタブからの実行可能ファイル実行とWebSocket出力ストリーム。 |
| [`file_execute_test.go`](./file_execute_test.go) | Filesタブの実行ストリームの統合テスト。 |
| [`file_execution.go`](./file_execution.go) | ブラウザ切断後も継続するサーバー管理のファイル実行ジョブ、履歴、再接続、停止API。 |
| [`git.go`](./git.go) | Git状態、remote同期差分、fetch、差分、ブランチ、ステージ、コミットの処理。 |
| [`git_test.go`](./git_test.go) | Git操作のHTTPテスト。 |
| [`worktree.go`](./worktree.go) | worktree一覧、作成・登録、変更確認付き削除、古いworktree metadataのprune API。 |
| [`worktree_test.go`](./worktree_test.go) | worktree APIとプロジェクトコンテキスト、dirty・main・loopback境界のテスト。 |
| [`herdr.go`](./herdr.go) | Herdrワークスペース、タブ、ペイン、エージェントの連携。 |
| [`herdr_test.go`](./herdr_test.go) | Herdr連携のテスト。 |
| [`prompt_scheduler.go`](./prompt_scheduler.go) | 永続化されたHerdr予約プロンプトを指定時刻に送信するサーバーワーカー。 |
| [`prompt_scheduler_test.go`](./prompt_scheduler_test.go) | 予約ワーカーの送信、未到来、リトライのテスト。 |
| [`osc.go`](./osc.go) | PTY出力に含まれるOSCシーケンスの処理。 |
| [`osc_test.go`](./osc_test.go) | OSC処理のテスト。 |
| [`server.go`](./server.go) | Echo HTTPサーバー、ファイル・タスクAPI、WebSocket、Codex agent APIの登録。 |
| [`server_test.go`](./server_test.go) | HTTP APIとファイル操作のテスト。 |
| [`stats.go`](./stats.go) | CPU、メモリ、ディスク、ネットワーク、プロセス統計とCodex account / local hook usageを含む `GET /api/stats` レスポンスの組み立て。 |
| [`stats_test.go`](./stats_test.go) | Stats処理のテスト。 |
| [`terminal.go`](./terminal.go) | PTYシェルとWebSocketターミナルの管理。 |
| [`terminal_test.go`](./terminal_test.go) | ターミナル処理のテスト。 |
| [`vtmode.go`](./vtmode.go) | VT端末モードの追跡と再接続時の再適用。 |
| [`vtmode_test.go`](./vtmode_test.go) | VTモード処理のテスト。 |
