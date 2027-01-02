# myaitoolbox

AIエージェント向けのツール、Go製のMCP実装、個人ワークスペース管理ツールをまとめたリポジトリです。

## このリポジトリについて

[`agenttools/`](./agenttools/) には、AIエージェントやMCPと連携するツールを置いています。

- [`mymcp`](./agenttools/mymcp/): MCPツールの検索・情報表示・実行を行うCLI。
- [`mymcpserve`](./agenttools/mymcpserve/): 複数のMCPサーバ実装を束ねて起動するランタイム。
- [`mybox`](./agenttools/mybox/): ローカルプロジェクトのタスク・ファイル・Git・AIエージェントなどを管理するワークスペースツール。
- [`mygit`](./agenttools/mygit/): Gitリポジトリをmanifestとlockfileで管理する仕様・ツール。
- [`myjira`](./agenttools/myjira/)、[`myconfluence`](./agenttools/myconfluence/)、[`myslack`](./agenttools/myslack/): Jira風、Confluence風、Slack風のローカル実験アプリ。
- [`myntfy`](./agenttools/myntfy/): 保存済みtopicでntfy通知を送受信するCLI。
- [`mycodex-token-collector`](./agenttools/mycodex-token-collector/): Codex hookからtoken usageを記録する独立Goツール。

設計・構成の参考資料は [`docs/`](./docs/) に、リポジトリ全体の運用スクリプトは [`scripts/`](./scripts/) にあります。

## mybox

このリポジトリで個人ワークスペースを管理するときは、[`agenttools/mybox/`](./agenttools/mybox/) を使います。複数のローカルプロジェクトを対象に、プロジェクト・ファイル・タスクの管理、Git操作、AIエージェント連携、ターミナル、Web UIをまとめて提供します。タスクはMarkdownファイルとして保存し、プロジェクト内の任意のファイルを扱います。

プライベートネットワーク内での利用を想定しており、認証機能はありません。スマートフォンなどから接続する場合は、TailscaleなどのVPN越しに利用してください。

### 実行環境

myboxを運用するには、次の実行環境・ツールを用意します。

- `herdr`: myboxのAIエージェント連携で使います。
- AIエージェント: `opencode`、`codex`、`antigravity`など。
- Bash、`nohup`、`ps`、`pgrep`: myboxのバックグラウンド起動と再起動に使います。

### 初回セットアップ

サーバー上のユーザーシェルで、更新・インストールとmyboxの起動を順に実行します。

```bash
./scripts/mybox-reinstall.sh
./scripts/mybox-start-or-restart-1111.sh
```

起動スクリプト名の末尾は待ち受けポートを表します。通常は `1111` をプライマリとして使い、`1112` は障害時にプライマリを復旧するためのセカンダリとして用意できます。セカンダリを常時起動しておく必要はありません。

### 更新・再起動

起動後の更新・再インストールは、myboxでこのリポジトリをプロジェクトとして開き、Web UIのターミナルから `./scripts/mybox-reinstall.sh` を実行できます。ブラウザだけで `git pull`、Web UIのビルド、myboxの再インストールまで行えます。

起動・再起動の要求は `nohup` で独立した管理プロセスに渡してから現在のmyboxを停止します。Web UIターミナルから同じmyboxを再起動しても、ターミナル切断で再起動処理が止まりません。myboxが終了すると監視プロセスが1秒後に再起動します。tmuxやsystemd user managerは必要ありません。

起動後の更新・再インストール後に `./scripts/mybox-start-or-restart-1111.sh` を実行すると、再起動処理を依頼してすぐターミナルに戻ります。処理状況は共通ヘルパーで確認できます。

```bash
./scripts/mybox-manage.sh 1111 status
./scripts/mybox-manage.sh 1111 stop
./scripts/mybox-manage.sh 1111 logs
```

PIDとログは `${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/` に保存します。OS再起動後の自動起動は設定しないため、再起動後は起動スクリプトをもう一度実行してください。

```bash
tail -f "${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/mybox-1111.log"
```

## ローカルアプリ

Jira風、Confluence風、Slack風のアプリは、[`agenttools/myjira/`](./agenttools/myjira/)、[`agenttools/myconfluence/`](./agenttools/myconfluence/)、[`agenttools/myslack/`](./agenttools/myslack/) にあります。起動管理には [`scripts/manage-local-apps.sh`](./scripts/manage-local-apps.sh) を使います。各アプリは `127.0.0.1` のみで待ち受けます。

### 起動と管理

対象は省略すると `all` になり、`myjira`、`myconfluence`、`myslack` を個別に指定できます。

```bash
./scripts/manage-local-apps.sh start
./scripts/manage-local-apps.sh status
./scripts/manage-local-apps.sh restart myjira
./scripts/manage-local-apps.sh stop all
./scripts/manage-local-apps.sh enable all
./scripts/manage-local-apps.sh disable myjira
./scripts/manage-local-apps.sh logs myjira
```

スクリプトはユーザー用systemd unitを `~/.config/systemd/user/`（`XDG_CONFIG_HOME` 設定時は `$XDG_CONFIG_HOME/systemd/user/`）に生成し、`daemon-reload` します。実行にはsystemdのユーザーマネージャーが利用可能である必要があります。

停止中のアプリを `start` または `enable` するとき、`restart` するとき、またはunit定義の変更を稼働中のサービスへ反映するときはWeb UIをビルドし、Goサーバーを `go install` します。Goバイナリは `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/bin/`、SQLiteデータベースは `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/data/<app>/<app>.db`、Web UI成果物は `${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/` に置きます。Web依存の `node_modules` がなければ `npm ci` も実行します。`enable` は今すぐ起動し、ユーザーマネージャーの次回起動時にも自動起動します。`disable` は停止して自動起動を解除します。

myjira、myconfluence、myslackは起動時に `tailscale service list --json` から各Tailscale ServiceのHostnameを取得します。JiraとConfluence REST APIの `self` はAPI endpointを示し、各項目の `web_url` とMCPの項目URLはWeb UIの該当課題・ページを開きます。SlackのMCP結果には該当チャンネルまたはメッセージを開くWeb UI URLが含まれます。Tailscale Serviceが見つからない場合は相対URLになり、Slackのworkspace URLは省略されます。個別のGoサーバーでは `-public-base-url` で上書きできます。

OS起動時、ログイン前から起動する場合は `loginctl enable-linger` を設定します。`logs` はjournalの末尾100行を表示して追従します。unitの状態やログはsystemdから直接確認できます。

```bash
systemctl --user status myaitoolbox-myjira.service
journalctl --user -u myaitoolbox-myjira.service -f
```

| アプリ | URL | systemd unit |
| --- | --- | --- |
| myjira | `http://localhost:8788` | `myaitoolbox-myjira.service` |
| myconfluence | `http://localhost:8789` | `myaitoolbox-myconfluence.service` |
| myslack | `http://localhost:8787` | `myaitoolbox-myslack.service` |

## Tailscale Serve

Tailscale Serveからmyboxとローカルアプリへ接続するため、サービス名とloopbackの転送先を次のように設定します。

```bash
sudo tailscale serve --service="svc:mybox" http://127.0.0.1:1111
sudo tailscale serve --service="svc:myslack" http://127.0.0.1:8787
sudo tailscale serve --service="svc:myjira" http://127.0.0.1:8788
sudo tailscale serve --service="svc:myconfluence" http://127.0.0.1:8789
```

Tailscale Service URLは各サービスのHostnameから動的に解決するため、tailnet DNS名をこのリポジトリへ固定しません。

## Index

| パス | 役割 |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | リポジトリ全体の作業とREADME整備に関するガイドライン。 |
| [`agenttools/`](./agenttools/) | MCPサーバやAIエージェントと連携するツール群。 |
| [`docs/`](./docs/) | Goプロジェクトで共有する設計・構成・技術スタックの参考資料。 |
| [`inbox/`](./inbox/) | 作業中の検証環境、提案、メモ。READMEは必須ではない領域。 |
| [`scripts/`](./scripts/) | mybox、myjira、myconfluence、myslack、myntfyの運用補助スクリプト。 |
| [`.gitignore`](./.gitignore) | リポジトリ共通の除外設定。 |
| [`README.md`](./README.md) | リポジトリ全体の入口。本文書。 |
