# `internal/infrastructure/config/`

ユーザー設定とWeb UI状態をXDG設定ディレクトリ配下のYAMLファイルへ保存します。cronの有効設定は `config.yaml` の `agent_cron.enabled` に保持し、隣接するロックファイルで設定切り替えとcron session startをプロセス間で直列化します。cronの実行状態と履歴はXDG state directoryに保存します。

## Index

| パス | 役割 |
| --- | --- |
| [`state.go`](./state.go) | お気に入り・最近開いたファイルを `state.yaml` に保存する実装。 |
| [`state_test.go`](./state_test.go) | 旧形式のお気に入りstateの読み込みとプロジェクト付き保存のテスト。 |
| [`scheduled_prompts.go`](./scheduled_prompts.go) | Herdr予約プロンプトを `scheduled-prompts.yaml` に永続化する実装。 |
| [`scheduled_prompts_test.go`](./scheduled_prompts_test.go) | 予約プロンプトの永続化、プロジェクト絞り込み、削除のテスト。 |
| [`store.go`](./store.go) | プロジェクト一覧、既定プロジェクト、既定で有効な `agent_cron.enabled` を `config.yaml` に保存する実装。 |
| [`browser.go`](./browser.go) | プロジェクト名から永続Playwright browser profileの安全な保存先を解決する実装。 |
| [`browser_audit.go`](./browser_audit.go) | 内部ブラウザの秘匿値を除いた監査イベントをowner-only JSONLへ追記・世代管理し、プロセス間ロックで全世代を安全に検索する実装。 |
| [`browser_audit_test.go`](./browser_audit_test.go) | 監査JSONLの追記、権限、入力検証、ページングと絞り込みのテスト。 |
| [`store_test.go`](./store_test.go) | 設定の読み書きと親ディレクトリ作成のテスト。 |
