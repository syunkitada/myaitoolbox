# myjira

ローカルのAI開発実験向けJira風アプリです。Goの単一プロセスでReact Web UI、Jira Cloud REST API風エンドポイント、Streamable HTTP MCPを提供し、SQLiteでデータを共有します。認証・権限はありません。

## Index

| パス | 役割 |
| --- | --- |
| [`.gitignore`](./.gitignore) | ローカルの生成物やデータファイルを Git 管理対象から除外する設定。 |
| [`cmd/`](./cmd/) | myjiraサーバーの起動コマンド。 |
| [`web/`](./web/) | React/Vite Web UI。 |
| [`go.mod`](./go.mod) | Goモジュールと依存関係。 |
| [`go.sum`](./go.sum) | Go依存関係のチェックサム。 |
| [`README.md`](./README.md) | 起動方法とAPI/MCPの説明。 |

## 起動

```bash
WEB_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps/myjira/web/dist"
npm --prefix web install
npm --prefix web run build -- --outDir "$WEB_DIR" --emptyOutDir
go run ./cmd/myjira -addr 127.0.0.1:8788 -web-dir "$WEB_DIR"
```

既定では `127.0.0.1:8788` のみで待ち受けます。ブラウザで `http://localhost:8788` を開きます。初期プロジェクトは `DEMO` です。既定のSQLiteファイルは `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/data/myjira/myjira.db` です。`-addr`、`-db`、`-web-dir` で待受先、SQLiteファイル、Web UI成果物のディレクトリを指定できます。リポジトリ全体の起動管理には [`../../scripts/manage-local-apps.sh`](../../scripts/manage-local-apps.sh) を使えます。

## 開発時の反映

myjira の Web UI または Go サーバーを変更した後は、リポジトリルートから次を実行します。

```bash
./scripts/manage-local-apps.sh restart myjira
./scripts/manage-local-apps.sh status myjira
```

`restart` は Web UI をビルドし、Go サーバーをインストールしてから `myjira` の systemd user service を再起動します。`status` でサービスが `active/running` になったことを確認します。起動ログを追う場合は `./scripts/manage-local-apps.sh logs myjira` を使います。

起動時に `tailscale service list --json` から `svc:myjira` のHostnameを取得します。Tailscale Service URLを固定する場合は `-public-base-url https://myjira.<tailnet-name>.ts.net` を指定できます。REST APIのissue `self` はAPI endpoint、`web_url` はWeb UIで課題を開くURLです。MCPの課題検索・作成・更新・遷移・コメント結果は `web_url` を返し、API endpointは返しません。リンク先は `https://myjira.<tailnet-name>.ts.net/#/issue/DEMO-1` の形式です。サービスを検出できない場合は、URLは相対パスになります。

## APIとMCP

Jira Cloud風APIは `/rest/api/3` 以下で提供します。プロジェクト一覧・作成、課題作成・取得・更新、JQL風検索、コメント一覧・作成、遷移一覧・実行、ユーザー検索・作成、課題タイプ・優先度メタデータ、課題リンク作成・参照を実装しています。課題のJSONにはproject、summary、description、status、assignee、issuetype、priority、labels、duedateを含みます。

Streamable HTTP MCP endpointは `/mcp` です。MCP toolsは `search_issues`、`create_issue`、`update_issue`、`comment_issue`、`transition_issue`、`link_issues` です。REST APIとMCPは同じSQLiteデータを参照します。

### JQL検索の対応範囲

`/rest/api/3/search` と MCP の `search_issues` は同じJQL部分集合を使います。`project = DEMO`、`status = "In Progress"`、`assignee = local-agent`、`text ~ "keyword"`、`summary = "exact summary"`、`summary ~ "phrase"` を `AND` で組み合わせられます。REST検索は `startAt` と `maxResults` に対応し、1回の最大取得件数は100件です。未対応フィールドや不正な条件はRESTで400、MCP tool errorとして返します。
