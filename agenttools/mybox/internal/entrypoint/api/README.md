# `internal/entrypoint/api/`

[`../../../openapi.yaml`](../../../openapi.yaml) を入力として生成されるHTTP APIの型とサーバーインターフェースです。API仕様を変更した場合は `make generate` で再生成します。生成ファイルを直接編集しないでください。

## Index

| パス | 役割 |
| --- | --- |
| [`server.gen.go`](./server.gen.go) | OpenAPI定義から生成されたEchoサーバーの型・ルーティング補助。Codex会話のフォークAPIを含む。 |
| [`types.gen.go`](./types.gen.go) | OpenAPI定義から生成されたリクエスト・レスポンス型。Codex会話のフォークAPIを含む。 |
| [`generate.go`](./generate.go) | `openapi.yaml` から上記生成ファイルを再生成する `go generate` 定義。 |
