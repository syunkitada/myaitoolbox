# myjira

ローカルのAI開発実験向けJira風アプリです。Goの単一プロセスでReact Web UI、Jira Cloud REST API風エンドポイント、Streamable HTTP MCPを提供し、SQLiteでデータを共有します。認証・権限はありません。

## Index

| パス | 役割 |
| --- | --- |
| [`cmd/`](./cmd/) | myjiraサーバーの起動コマンド。 |
| [`web/`](./web/) | React/Vite Web UI。 |
| [`go.mod`](./go.mod) | Goモジュールと依存関係。 |
| [`README.md`](./README.md) | 起動方法とAPI/MCPの説明。 |

## 起動

```bash
cd web && npm install && npm run build
cd .. && go run ./cmd/myjira -addr :8788 -db myjira.db
```

`http://localhost:8788` を開きます。初期プロジェクトは `DEMO` です。`-addr` と `-db` で待受先とSQLiteファイルを指定できます。

## APIとMCP

Jira Cloud風APIは `/rest/api/3` 以下で提供します。プロジェクト一覧・作成、課題作成・取得・更新、JQL風検索、コメント一覧・作成、遷移一覧・実行、ユーザー検索・作成、課題タイプ・優先度メタデータ、課題リンク作成・参照を実装しています。課題のJSONにはproject、summary、description、status、assignee、issuetype、priority、labels、duedateを含みます。

Streamable HTTP MCP endpointは `/mcp` です。MCP toolsは `search_issues`、`create_issue`、`update_issue`、`comment_issue`、`transition_issue`、`link_issues` です。REST APIとMCPは同じSQLiteデータを参照します。

### JQL検索の対応範囲

`/rest/api/3/search` と MCP の `search_issues` は同じJQL部分集合を使います。`project = DEMO`、`status = "In Progress"`、`assignee = local-agent`、`text ~ "keyword"`、`summary = "exact summary"`、`summary ~ "phrase"` を `AND` で組み合わせられます。REST検索は `startAt` と `maxResults` に対応し、1回の最大取得件数は100件です。未対応フィールドや不正な条件はRESTで400、MCP tool errorとして返します。
