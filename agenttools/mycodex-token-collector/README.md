# `mycodex-token-collector`

Codex `PostModelRequest` hookからtoken usageを記録する独立ツールです。mybox CLIとは別のGo moduleと実行ファイルで、mybox serverを起動せずにCodexから直接呼び出せます。session情報とtoken countのみをowner限定のJSONLに保存し、myboxは共通のversion付き形式をStats表示に利用できます。

## Install

myaitoolbox checkoutから:

```bash
cd agenttools/mycodex-token-collector
go install ./cmd/mycodex-token-collector
```

生成されたbinaryがCodex processの`PATH`に含まれている必要があります。hook登録は `~/home/agents/codex/config.toml` で別に管理します。

## Storage

Records are written under `${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/codex-token-usage/days/YYYY-MM-DD.jsonl`, using UTC dates. Directories use mode `0700`; the lock and daily files use `0600`. Concurrent invocations are serialized with a file lock. Files older than 30 days are removed on a later successful record.

Only the event name, timestamp, session/turn/agent identifiers, model, status, and token counts are kept. Prompt text, transcript paths, working directories, and error contents are discarded. Missing token usage remains missing rather than being written as zero.

## Index

| Path | Role |
| --- | --- |
| [`cmd/`](./cmd/) | Hook executable. |
| [`codextokenusage/`](./codextokenusage/) | Hook parser and versioned JSONL store shared with mybox through this Go module. |
| [`go.mod`](./go.mod) | Standalone module definition. |
| [`go.sum`](./go.sum) | Checksums for module dependencies. |
