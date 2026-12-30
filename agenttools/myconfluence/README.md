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

```bash
WEB_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/myconfluence/web/dist"
npm --prefix web install
npm --prefix web run build -- --outDir "$WEB_DIR" --emptyOutDir
go run ./cmd/myconfluence -addr 127.0.0.1:8789 -db myconfluence.db -web-dir "$WEB_DIR"
```

既定では `127.0.0.1:8789` のみで待ち受けます。ブラウザで `http://localhost:8789` を開きます。初期スペースは `DEMO` です。`-addr`、`-db`、`-web-dir` で待受先、SQLiteファイル、Web UI成果物のディレクトリを指定できます。リポジトリ全体の起動管理には [`../../scripts/manage-local-apps.sh`](../../scripts/manage-local-apps.sh) を使えます。

## APIとMCP

- `GET/POST /api/spaces`: スペース一覧・作成
- `GET/POST /api/pages`: ページ一覧・作成。作成JSONは `space`, `title`, `body`, `parentId`
- `GET/PUT /api/pages/{id}`: ページ取得・更新
- `GET/POST /api/pages/{id}/comments`: コメント一覧・作成
- `GET /api/search?q=...`: タイトルと本文を検索
- `/mcp`: Streamable HTTP MCP。`search_pages`、`get_page`、`create_page`、`update_page`、`add_comment` ツールを提供

ページ作成・更新・コメント追加はAPIからも利用できます。MCPクライアントにはHTTP transportで `http://localhost:8789/mcp` を登録してください。
