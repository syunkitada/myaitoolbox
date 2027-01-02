# `web/src/pages/`

ルーターから表示する画面単位のコンポーネントです。ページ内部の再利用部品は [`../components/README.md`](../components/README.md) にあります。

## Index

| パス | 役割 |
| --- | --- |
| [`AgentCronsPage.tsx`](./AgentCronsPage.tsx) / [`AgentCronsPage.test.tsx`](./AgentCronsPage.test.tsx) | 全プロジェクト横断のAgent cron設定・次回実行・run履歴を表示する。runごとのCodex token usageとアカウント全体のquota使用率を区別して表示する。初回読み込み中は状態を表示し、実行状態を日本語化する。プロジェクト遷移とcron詳細展開をアイコン・下線・操作名で示す。狭い画面ではカード形式、広い画面ではテーブル形式で一覧を表示する。archive済みsessionは読み取り専用で確認でき、「会話を開く」操作では明示的にunarchiveしてCodexチャットへ移動する。 |
| [`CronSessionHistoryDialog.tsx`](./CronSessionHistoryDialog.tsx) | Agent Cronのarchive済みsessionを読み取り専用で表示し、会話履歴をページ単位で読み込む。コマンド実行結果、作業ディレクトリ、変更ファイル差分、その他tool結果を展開表示する。 |
| [`BrowserPage.tsx`](./BrowserPage.tsx) / [`BrowserPage.test.tsx`](./BrowserPage.test.tsx) | ドラッグで幅を調整・保存できるファイルエクスプローラー、最近開いたファイルタブとプロジェクトをまたいで移動できるお気に入りの追加・削除モーダル、Favoritesの隣で切り替えるGraph表示、フォルダ展開状態の共有・保存、メイン選択を切り替えても維持され同じファイルも表示できる参照ペイン付き2ペインビュー、`_tasks/<id>/task.md` のステータス変更と確認付きアーカイブ、ファイル名・本文検索、最大1GiBのファイルアップロード、実行中も継続して右サイドバーから再表示できるスクリプト実行状態と結果ダイアログ、エディタ、Markdownの形式選択コピー・非Markdownテキストの生コピー・PDFの読み取り専用ブラウザ標準ビューア表示・JavaScriptを実行するsandbox付きHTMLプレビューと新しいタブでのページ単体表示・テキストとして非対応の形式はダウンロードに対応したファイルプレビュー。3,000行または20万文字を超えるテキストはソース表示に切り替え、Markdown・HTMLなどのリッチ表示、構文色付け、アウトライン、行ハイライト、タスクのメタデータと進捗表示を省略する。親タスクフォルダのmetadata.jsonから登録済みプロジェクトを横断してCodex会話を開くボタン。現在のプロジェクト配下に会話がある場合は親のプロジェクトを優先する。各ペインを独立スクロールできるGit差分の左右比較表示とそのテスト。 |
| [`WebBrowserPage.tsx`](./WebBrowserPage.tsx) | Playwright browser sessionの開始、JPEGライブ映像、WebSocket切断時の自動再接続と最新フレームの再表示、ユーザーのTake over、AIへの制御返却、戻る・進む操作と現在ページに同期するURL欄、semantic観測、手動・安全操作自動承認のセッション設定、side-effect承認、worker異常終了時の状態表示と再起動、セッション終了、プロファイルリセット、プロジェクト内の秘匿値を含まない監査ログの期間・セッション・結果フィルタとページング。 |
| [`CodexDiagnosticsPage.tsx`](./CodexDiagnosticsPage.tsx) / [`CodexDiagnosticsPage.test.tsx`](./CodexDiagnosticsPage.test.tsx) | Codex CLIの読み取り専用診断画面。Codex runtime・Config・Instructions・Skills・MCP・Statsのタブ、Runtimeのプロジェクト名・作業ディレクトリ・異なる場合のGitルート、runtimeのwarning/error理由、設定・AGENTS.md・Skills・MCPの状態表示、Config・Instructions本文の選択表示、初期状態で折りたたまれSkillごとに展開するディレクトリツリーとファイル選択時の本文表示、Config・Instructions・Skillのシンボリックリンク明示、Skills一覧の切り詰め表示、手動更新を担当する。 |
| [`Dashboard.tsx`](./Dashboard.tsx) | プロジェクトダッシュボード。 |
| [`GitPage.tsx`](./GitPage.tsx) / [`GitPage.test.tsx`](./GitPage.test.tsx) | Git状態、remote同期判定、fetch、差分、ログ、ブランチ操作と、worktreeの一覧・作成・削除を提供する。HTTPS pushの認証入力と再試行、選択した変更ファイルのdiffを確認しながらの編集・保存、コミットメッセージ入力中の `Ctrl+Enter` 確定とそのテストを含む。 |
| [`HerdrPage.tsx`](./HerdrPage.tsx) / [`HerdrPage.test.tsx`](./HerdrPage.test.tsx) | HerdrワークスペースのTabs/Panes操作画面。表示中のpaneの端末出力を自動更新し、Enter送信後も入力欄のフォーカスを維持する。Agent一覧・操作はプロジェクト共通の右サイドバーへ移設している。Herdrのタブ・ペイン操作とテストを担当する。 |
| [`KanbanBoard.tsx`](./KanbanBoard.tsx) / [`KanbanBoard.test.tsx`](./KanbanBoard.test.tsx) | タスクのGTDボード。カードの表示名をtaskディレクトリ名・task.md本文の最初の`#`見出し（なければタイトル）で切り替え、設定をブラウザに保存する。カードにタスクに紐づくエージェント状態、Codexチャットの作業ディレクトリと会話状態を表示する。チャット作業ディレクトリは会話ごとの保存済み設定があれば優先する。パスをクリックすると、最長一致する登録Project上で同じ会話を開く。Codex会話がないカードではエージェントの作業ディレクトリを表示し、プロジェクトと一致しないパスはクリックできない。Chatボタンはタスクmetadataに紐づく会話を開き、セッションがなければ作成して紐づける。チャット状態と作業ディレクトリは5秒ごとに更新し、全プロジェクト横断表示でも所属プロジェクトの状態を使う。Done列から未アーカイブカードをまとめてArchiveできる。カードからtask.mdをMarkdownモーダルで開く。`jira_url` と `slack_url` があるカードは各サービスを別タブで開くリンクを表示する。 |
| [`ProjectsPage.tsx`](./ProjectsPage.tsx) | プロジェクト一覧・登録・削除。 |
| [`ProjectStatsTab.tsx`](./ProjectStatsTab.tsx) | 選択中プロジェクトの `_project/stats.json` にある指標と `_project/stats.md` のMarkdown補足を表示し、30秒間隔の更新と手動更新を提供する。 |
| [`StatsPage.tsx`](./StatsPage.tsx) / [`StatsPage.test.tsx`](./StatsPage.test.tsx) | ホスト統計画面（System / Process / Codex usageタブ）。 |
| [`StatsCodexTab.tsx`](./StatsCodexTab.tsx) | Codex usageタブ。クォータウィンドウ、クレジット、Activity insights（Lifetime tokens・Peak tokens・Longest turn・Current / Longest streak）、日次トークン利用量の棒グラフを表示する。 |
