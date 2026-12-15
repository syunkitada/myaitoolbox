# `myherdr`

Herdr CLIを呼び出し、AI操作対象として許可されたworkspace、tab、paneだけを扱うGo製ラッパーです。Herdrのコマンド実行とSkill管理を行います。内部では対象名に `my-` を付けて管理しますが、myherdrの表示や通常の引数ではこのprefixを省略します。

## インストール

```bash
go install ./cmd/myherdr
```

Herdr CLIがPATH上に必要です。Herdrのセッションや保存済みSSH machineを指定するときは、Herdrと同じ `--session`、`--machine` をmyherdrのコマンドより前に指定します。

## 使い方

workspace、tab、paneの名前は `my-` を除いた部分を表示・指定します。myherdrが内部でprefixを付けるため、通常は `my-` を入力する必要はありません。既存のHerdr名に合わせて `my-` 付きで指定しても利用できます。構造化された出力からworkspace、tab、paneなどのIDフィールドを除くため、表示された名前で操作してください。

```bash
myherdr workspace create --label api --cwd ~/src/api
myherdr workspace list
myherdr tab list --workspace api
myherdr pane list
myherdr pane read api-pane --source recent --lines 40
myherdr pane wait-output api-pane --match 'ready' --timeout 30000
myherdr pane run api-pane 'go test ./...'
```

ユーザーが使っているpaneをAIへ渡すときは、Herdr側でpane名に `my-` を付けてから、そのprefixを除いた名前をAIへ伝えます。判定はpane単位なので、親workspaceやtabの名前を変える必要はありません。許可されたpaneの出力はAIから読めます。Herdr CLIを直接呼ぶ操作にはmyherdrの制限が適用されません。

`pane focus` は対象paneを表示してzoomします。ユーザーがpaneを操作した後、会話で再開を指示してください。`pane read` と `pane wait-output` はHerdrのオプションと出力形式を使います。

## Skill

`myherdr skill` は同梱するmyherdr用Skillを表示します。`skill install --agent <agent>` と `skill uninstall --agent <agent>` で、ユーザー単位のSkillディレクトリへ追加・削除できます。対応agentは `codex`、`claude-code`、`opencode` です。既存の異なるSkillは `--force` を付けない限り上書きせず、編集済みSkillの削除にも `--force` が必要です。

## Index

| パス | 役割 |
| --- | --- |
| [`.gitignore`](./.gitignore) | ローカルビルドで生成する`myherdr`バイナリを除外。 |
| [`Makefile`](./Makefile) | ビルド、インストール、cleanコマンド。 |
| [`README.md`](./README.md) | 使い方と構成。本文書。 |
| [`cmd/`](./cmd/) | CLIエントリポイント。詳細は`cmd/README.md`を参照。 |
| [`go.mod`](./go.mod) | Goモジュールと依存関係の定義。 |
| [`go.sum`](./go.sum) | Go依存関係のチェックサム。 |
| [`internal/`](./internal/) | Herdr CLI連携、リソース制限、Skill管理。詳細は`internal/README.md`を参照。 |
