# Codex token usage の記録

`mycodex-token-collector` はCodexの `PostModelRequest` hookから呼ばれる独立コマンドです。モデル要求ごとに通知されるtoken usageをローカルへ保存し、mybox Statsの「Codex usage」タブで直近7日分を確認できます。Codex account quotaやapp-serverの日次Activityとは別のデータで、quota利用率には換算しません。

## 導入

独立したcollector moduleでインストールします。

```bash
cd ~/workspaces/myaitoolbox/agenttools/mycodex-token-collector
go install ./cmd/mycodex-token-collector
```

Codexを起動する環境の `PATH` にGoのbin directoryを含めてください。Codex hook設定は `~/home/agents/codex/config.toml` で管理します。`~/home/agents/setup.sh codex` を実行すると設定が `CODEX_HOME/config.toml` へ配置されます。Codexで `/hooks` を開き、新しいhookをreviewしてtrustしてください。Collectorはmyboxとは別のGo moduleとして `myaitoolbox/agenttools/mycodex-token-collector` で管理し、Codex hook設定は `home` が管理します。myboxは独立moduleが定義する保存形式を読み取って表示します。

## 保存データ

既定の保存先は次のとおりです。

```text
${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/codex-token-usage/
└── days/
    └── YYYY-MM-DD.jsonl
```

日付はUTCです。1レコードは `version`、`observed_at`、`session_id`、任意の `turn_id` / `agent_id` / `agent_type` / `model` / `status`、およびCodexが返したtoken countだけを持ちます。`error`、prompt、cwd、transcript pathは保存しません。ディレクトリは0700、ファイルは0600で作成し、同時hook呼び出しはlockで直列化します。30日を超えた日別ファイルは次のhook記録時に削除します。

`token_usage` が `null` または欠けるrequestも記録件数には含めますが、token countを0とは扱いません。`cached_input_tokens`、`cache_write_input_tokens`、`reasoning_output_tokens` はinput/outputの内訳なので、totalへ加算しません。Codexが `total_tokens` を省いた場合はinputとoutputの両方があるときだけ合計を導出します。

Hook登録が重複すると同じrequestが複数回記録されます。mybox hook設定にはcollector登録を一つだけ置き、他のCodex設定層に同じhookを追加しないでください。Collectorはhookの各呼び出しを保持し、turn単位で重複排除はしません。`PostModelRequest` は再試行もそれぞれ通知するため、それらは別requestとして集計されます。

## myboxで見る

myboxを起動し、Stats画面の「Codex usage」タブを開くとローカルhook記録が表示されます。期間は直近7つのUTC日付です。日別合計とsession / subagent / model別の上位100グループを確認できます。Codexのthread listでタイトルを解決できたsessionはタイトルとsession IDを表示します。タイトルを取得できないsessionはIDを表示します。件数にはtoken usageが取得できなかったrequest数も示します。

この記録はhookが有効で、collectorがCodexのPATHから起動できる状態になって以降だけを対象にします。hookがreview待ち、無効、または実行エラーの場合、その期間の記録は欠けます。hookの標準出力は空のまま、記録に失敗した場合は標準エラーへ出力します。

## 停止と保存データの削除

記録を止めるには、`~/home/agents/codex/config.toml` から `[[hooks.PostModelRequest]]` とそのhandlerを削除し、Codexを再起動します。既存レコードは残り、collectorが次に実行されたとき30日より古い日別ファイルを削除します。すべての記録をすぐ削除する場合は、hookを削除してCodexを再起動した後、`${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/codex-token-usage/` ディレクトリを削除します。Codexを再起動する前に削除すると、動作中のCodexからcollectorが再度呼ばれて記録ディレクトリが作られることがあります。削除は元に戻せません。

## Index

| パス | 役割 |
| --- | --- |
| [`codex-token-usage.md`](./codex-token-usage.md) | Codex hookの導入、保存形式、表示範囲。 |
