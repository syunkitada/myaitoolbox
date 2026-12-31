# myconfluence

AI開発の連携実験向けConfluence風ローカルアプリです。Go単一プロセスでSQLiteを共有し、Web UI、HTTP API、Streamable HTTP MCPを提供します。認証・権限管理はありません。

## Index

| パス | 役割 |
| --- | --- |
| [`cmd/`](./cmd/) | サーバー起動コマンド。 |
| [`web/`](./web/) | React/Vite Web UI。 |
| [`go.mod`](./go.mod) | Goモジュールと依存関係。 |
| [`README.md`](./README.md) | 起動方法とAPI/MCPの説明。 |

## 起動

通常の開発・利用では、リポジトリのルートからsystemd user serviceを起動します。

```bash
./scripts/manage-local-apps.sh start myconfluence
./scripts/manage-local-apps.sh status myconfluence
```

サービスは `127.0.0.1:8789` で待ち受けます。ブラウザで `http://localhost:8789` を開きます。初期スペースは `DEMO` です。既定のSQLiteファイルは `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/data/myconfluence/myconfluence.db` です。

## UI開発と反映

`web/src/` またはGoサーバーを変更したら、リポジトリのルートでビルドとサーバー再起動を行います。

```bash
./scripts/manage-local-apps.sh restart myconfluence
./scripts/manage-local-apps.sh status myconfluence
```

`restart` はWeb UIを `${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/myconfluence/web/dist` にビルドし、Goサーバーをインストールして、myconfluenceのsystemd user serviceを再起動します。`status` でサービスが `active/running` になったことを確認し、`http://localhost:8789` で変更を確認します。依存パッケージが未インストールの場合は、restart時に `npm ci` も実行されます。

## 単体起動

systemd user serviceを使わず、個別にGoサーバーを起動して動作を切り分ける場合は、リポジトリのルートでサービスを止めてから、`agenttools/myconfluence/` で次を実行します。

```bash
./scripts/manage-local-apps.sh stop myconfluence
```

```bash
WEB_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/myconfluence/web/dist"
npm --prefix web install
npm --prefix web run build -- --outDir "$WEB_DIR" --emptyOutDir
go run ./cmd/myconfluence -addr 127.0.0.1:8789 -web-dir "$WEB_DIR"
```

単体起動では起動したGoプロセスを停止してから同じコマンドで再起動してください。通常の開発手順へ戻るときはGoプロセスを止めてから、リポジトリのルートで `./scripts/manage-local-apps.sh start myconfluence` を実行します。`-addr`、`-db`、`-web-dir` で待受先、SQLiteファイル、Web UI成果物のディレクトリを指定できます。

起動時に `tailscale service list --json` から `svc:myconfluence` のHostnameを取得します。Tailscale Service URLを固定する場合は `-public-base-url https://myconfluence.<tailnet-name>.ts.net` を指定できます。Page APIの `self` はAPI endpoint、`web_url` はWeb UIでページを開くURLです。MCPの検索・取得・作成・更新・コメント結果は `web_url` を返し、API endpointは返しません。リンク先は `https://myconfluence.<tailnet-name>.ts.net/#/page/2` の形式です。サービスを検出できない場合は、URLは相対パスになります。

## APIとMCP

- `GET/POST /api/spaces`: スペース一覧・作成
- `GET/POST /api/pages`: ページ一覧・作成。作成JSONは `space`, `title`, `body`, `parentId`
- `GET/PUT /api/pages/{id}`: ページ取得・更新
- `GET/POST /api/pages/{id}/comments`: コメント一覧・作成
- `GET /api/search?q=...`: タイトルと本文を検索
- `/mcp`: Streamable HTTP MCP。`search_pages`、`get_page`、`create_page`、`update_page`、`add_comment` ツールを提供

ページ作成・更新・コメント追加はAPIからも利用できます。MCPクライアントにはHTTP transportで `http://localhost:8789/mcp` を登録してください。
