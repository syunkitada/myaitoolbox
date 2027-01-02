# `codextokenusage`

Public record schema, bounded PostModelRequest parser, and owner-only daily JSONL store. mybox imports this package to read the collector's records; the package does not depend on mybox.

## Index

| Path | Role |
| --- | --- |
| [`store.go`](./store.go) | Hook input validation, JSONL append/read and retention. |
| [`store_test.go`](./store_test.go) | Parser privacy, file permissions, concurrent append and date-range tests. |
