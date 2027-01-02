# `agenttools/`

AIエージェントやMCPを利用するためのツール群をまとめたディレクトリです。

## Index

| パス | 役割 |
| --- | --- |
| [`mymcp/`](./mymcp/) | MCPツールの検索・情報表示・実行を行うCLI。 |
| [`mymcpserve/`](./mymcpserve/) | 複数のMCPサーバ実装を束ねて起動するGoランタイム。 |
| [`mybox/`](./mybox/) | ローカルプロジェクトのタスク・ファイル・Git・AIエージェントなどを管理するワークスペースツール。 |
| [`mycodex-token-collector/`](./mycodex-token-collector/) | Codex hookからtoken usageを記録する独立Goツール。 |
| [`mygit/`](./mygit/) | Git repositoryをmanifestとlockfileで管理する仕様・ツール。詳細は `mygit/docs/README.md` を参照。 |
| [`myntfy/`](./myntfy/) | 保存済みtopicでntfy通知を送受信するCLI。 |
| [`myslack/`](./myslack/) | Slack風のローカル会話環境。Web UI、Slack風API、MCPを提供。 |
| [`myconfluence/`](./myconfluence/) | Confluence風のローカルページ環境。Web UI、HTTP API、MCPを提供。 |
| [`myjira/`](./myjira/) | Jira風のローカル課題管理環境。Web UI、Jira Cloud風REST API、MCPを提供。 |
