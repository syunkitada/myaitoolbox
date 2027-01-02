# `internal/infrastructure/agentcron/`

プロジェクト内の `_agent_crons/<name>/cron.yaml` からCodex cron定義を読み書きします。名前は必須で、ディレクトリ名をcronの識別子として使います。定義の作成・削除とsession startをcron名単位のlockで直列化します。実行状態、履歴、scheduler lockはproject nameのSHA-256を使ってXDG state directory内に保存し、別checkoutでも同じproject nameなら共有します。

## Index

| パス | 役割 |
| --- | --- |
| [`store.go`](./store.go) | 定義の検証・作成・一覧・削除、cron名単位のlock、run履歴とstateの保存、次回実行時刻の計算、scheduler lock。 |
