# `web/src/lib/`

UI全体で使う依存の少ないライブラリ関数と、画面間ナビゲーションイベントを置きます。

## Index

| パス | 役割 |
| --- | --- |
| [`codex-session-events.ts`](./codex-session-events.ts) | Codex会話削除をUIの各領域へ通知するイベント。 |
| [`nav-actions.ts`](./nav-actions.ts) | サイドバーなどから発行するナビゲーションアクションの購読・配送。 |
| [`utils.ts`](./utils.ts) / [`utils.test.ts`](./utils.test.ts) | className結合、改行正規化などの共通処理とテスト。 |

