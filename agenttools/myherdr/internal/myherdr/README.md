# `internal/myherdr/`

コマンドライン、Herdr CLI実行、名前解決とprefix判定、Skillの表示・配置を実装します。

## Index

| パス | 役割 |
| --- | --- |
| [`cli.go`](./cli.go) | CobraコマンドとHerdrオプションの受け渡し。 |
| [`herdr.go`](./herdr.go) | Herdrプロセスの起動、JSON応答の処理、prefix付き一覧の生成。 |
| [`resources.go`](./resources.go) | 名前解決、作成・rename、pane操作とclose時の保護。 |
| [`skill.go`](./skill.go) | Skill表示とagent別インストール・アンインストール。 |
| [`SKILL.md`](./SKILL.md) | インストール可能なmyherdr用agent Skill。 |
