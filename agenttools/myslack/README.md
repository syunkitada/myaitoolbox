# myslack

ローカルのAI開発実験向けSlack風アプリです。GoサーバーがReact Web UI、Slack風HTTP API、Streamable HTTP MCPを提供し、SQLiteデータを共有します。

## Index

| パス | 役割 |
| --- | --- |
| [`cmd/`](./cmd/) | myslackサーバーの起動コマンド。 |
| [`web/`](./web/) | React/Vite Web UI。 |
| [`go.mod`](./go.mod) | Goモジュールと依存関係。 |
| [`README.md`](./README.md) | 起動方法とAPI/MCPの説明。 |

## 起動

```bash
WEB_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/myslack/web/dist"
npm --prefix web install
npm --prefix web run build -- --outDir "$WEB_DIR" --emptyOutDir
go run ./cmd/myslack -addr 127.0.0.1:8787 -web-dir "$WEB_DIR"
```

既定では `127.0.0.1:8787` のみで待ち受けます。ブラウザで `http://localhost:8787` を開きます。初期ユーザーはAlice (`xoxb-alice-local`) とBob (`xoxb-bob-local`)、チャンネルはgeneralとrandomです。ユーザー追加時に発行されたトークンはローカルAPI/MCP用です。既定のSQLiteファイルは `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/data/myslack/myslack.db` です。`-addr`、`-db`、`-web-dir` で待受先、SQLiteファイル、Web UI成果物のディレクトリを指定できます。リポジトリ全体の起動管理には [`../../scripts/manage-local-apps.sh`](../../scripts/manage-local-apps.sh) を使えます。

## 開発後の反映

myslackのWeb UIまたはGoサーバーを変更したら、リポジトリルートから次を実行してローカル環境へ反映します。

```bash
./scripts/manage-local-apps.sh restart myslack
./scripts/manage-local-apps.sh status myslack
```

`restart` はWeb UIを再ビルドし、Goサーバーを再インストールしてから `myaitoolbox-myslack.service` を再起動します。`status` でサービスが `active/running` になったことを確認してください。SQLiteデータベースはリポジトリ外に保存され、再起動後も保持されます。

起動時に `tailscale service list --json` から `svc:myslack` のHostnameを取得します。Tailscale Service URLを固定する場合は `-public-base-url https://myslack.<tailnet-name>.ts.net` を指定できます。Slack APIの `auth.test` の `url` はWeb UIのトップページです。MCPの `list_channels` は各チャンネルのWeb UI URLを、投稿・検索・リアクション結果は該当メッセージのWeb UI URL (`web_url`) を返します。リンク先は `https://myslack.<tailnet-name>.ts.net/#/channel/CGENERAL?message=1234567890.123456` の形式です。サービスを検出できない場合は、URLは相対パスになります。

## APIとMCP

Slack風のフォームPOST APIとして `auth.test`、`users.list`、`conversations.list`、`conversations.history`、`chat.postMessage`、`reactions.add`、`reactions.remove`、`search.messages` を提供します。書き込み操作にはBearer tokenが必要で、投稿者を識別します。MCPはStreamable HTTPで、ユーザーごとに `/mcp?user_id=UALICE` のようなendpointを設定し、同じユーザーのBearer tokenをAuthorization headerに指定してください。そのMCP接続では `list_channels`、`post_message`、`add_reaction`、`remove_reaction`、`search_messages` を使えます。投稿者はendpointのユーザーに固定され、各toolで `user_id` を渡す必要はありません。Web UIにはSSE `/events` で更新を配信します。
