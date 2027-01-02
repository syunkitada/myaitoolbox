# `internal/infrastructure/agentcron/`

プロジェクト内の `_agent_crons/<name>/cron.yaml` からCodex cron定義を読み書きします。名前は必須で、ディレクトリ名をcronの識別子として使います。定義の作成・削除とsession startをcron名単位のlockで直列化します。実行状態、履歴、scheduler lockはXDG state directory内のproject nameディレクトリに保存し、別checkoutでも同じproject nameなら共有します。cron sessionだけapp-serverのトークン通知を追跡し、run履歴にスレッド累積量を保存します。scheduler復旧時はthreadをresumeしてトークン量を再取得します。完了runにはCodex sessionのarchive時刻またはarchive失敗を記録し、失敗時はschedulerが1分間隔で再試行します。旧SHA-256ディレクトリがある場合はscheduler lock解放後に移行し、旧パスを互換symlinkとして残します。

## Index

| パス | 役割 |
| --- | --- |
| [`store.go`](./store.go) | 定義の検証・作成・一覧・削除、cron名単位のlock、run履歴とstateの保存、次回実行時刻の計算、scheduler lock。 |
| [`store_test.go`](./store_test.go) | run履歴のarchive状態と失敗状態の永続化テスト。 |
