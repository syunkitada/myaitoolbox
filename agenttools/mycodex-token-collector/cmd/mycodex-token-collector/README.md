# `mycodex-token-collector`

Entry point for the Codex `PostModelRequest` hook executable. It reads the JSON event from stdin, ignores other event types, and writes valid usage records through [`codextokenusage`](../../codextokenusage/README.md).

## Index

| Path | Role |
| --- | --- |
| [`main.go`](./main.go) | Hook event parsing and record append entry point. |
| [`main_test.go`](./main_test.go) | Executable integration tests. |
