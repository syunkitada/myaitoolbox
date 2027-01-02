# `internal/infrastructure/`

myboxのドメインインターフェースを、ローカルファイルと標準ライブラリで実装する層です。Codex hook token usageの保存層は独立moduleの [`../../mycodex-token-collector/codextokenusage/`](../../mycodex-token-collector/codextokenusage/) にあります。

## Index

| パス | 役割 |
| --- | --- |
| [`agentcron/README.md`](./agentcron/README.md) | `_agent_crons/<name>/cron.yaml` の定義、共有runtime state・履歴・scheduler lock。 |
| [`automation/`](./automation/) | 旧 `_task_triggers` の定義読み込みと実行台帳。新しいtask起動には接続しない。 |
| [`config/README.md`](./config/README.md) | `config.yaml`、`state.yaml`、`scheduled-prompts.yaml` の永続化。 |
| [`fsutil/README.md`](./fsutil/README.md) | アトミックなファイル書き込みなどの低レベル補助処理。 |
| [`markdown/README.md`](./markdown/README.md) | Markdown、フロントマター、タスク、テンプレートのリポジトリ実装。 |
