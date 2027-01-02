# mybox 利用ガイド

`mybox`の主な機能、CLIとWeb UIの使い方、プロジェクト内のデータ配置と設定を説明します。概要とインストールは[プロジェクトREADME](../README.md)を参照してください。

## 機能

Markdownプレビュー、システム構成、内部ブラウザ、MCP連携の詳しい仕様は[ドキュメント一覧](./README.md)を参照してください。

- **タスク管理** — `_tasks/` 配下の Markdown ファイル（1 タスク＝1 ディレクトリ）で管理。タイトルはディレクトリ名（`YYYYMMDD_<slug>`）を使用し、ディレクトリ名全体をUnicode文字数で80文字以内に制限します。フロントマターにはステータス（todo / doing / awaiting_requester / awaiting_dependency / awaiting_review / done）・期限・保留情報・タグを保持します。以前の `blocked` は `awaiting_dependency`、`review` は `awaiting_review` として読み込みます。優先度・担当者・説明・Agent種別はTaskの正式メタデータとして扱わない。新規作成時は雛形や入力に残る旧キーを除去し、既存タスクの読み取り・更新時も `title` は使用・保存しない
  - CLI: 作成・一覧（アクティブタスクのみ。フィルタ / JSON 出力）・表示・編集・フィールド更新・アーカイブ
  - Web UI: GTD ボード（To do / In progress / Waiting / Done）。Waiting列は依頼者待ち・依存待ち・レビュー待ちに分かれ、ドラッグ＆ドロップで各ステータスを変更
  - 同じプロジェクト内では、アクティブ・アーカイブ済みを含めてタスクディレクトリ名を一意に管理
- **Codex agent CLIとcron** — CLIからCodexセッションを起動・確認・操作し、プロジェクトごとのcron定義で定期的に新規セッションを起動
  - セッション操作は `start`、`list`、`read`、`send`、`respond`、`stop`、`delete`
  - 定期実行は `agent cron create/list/runs/delete`、機能全体の切り替えは `agent cron enable/disable`
  - 旧 `mybox automation` と `_task_triggers` のtask起動は廃止。既存定義・履歴は削除せず、自動移行もしない
- **ファイル管理** — プロジェクトルート起点で任意のファイル / ディレクトリを操作。実行権限のあるファイルはFilesタブから実行でき、標準出力と標準エラーを実行中から逐次確認できます
  - CLI: 一覧・表示・作成（ファイル / ディレクトリ）・編集・移動・コピー・リネーム・削除
  - Web UI: Files タブ（ツリー・ファイルタブ・Monaco エディタ・Markdown プレビュー・Mermaidのモーダル拡大表示（スクロールで拡大・縮小、ドラッグで移動）・Vega-Lite・アウトライン・Markdownの `?plain=1` ソース表示・Markdown以外のテキストファイルの行番号付き表示・PDFのブラウザ標準ビューア表示（読み取り専用）・テキストとして非対応の形式はプレビューせずダウンロード・DnD・コンテキストメニュー・メインとReferenceの2ペイン表示（メインを切り替えてもReferenceを維持し、同じファイルも表示可能）・ファイルアップロード（1回あたり合計1GiBまで）・実行可能ファイルの実行と標準出力 / 標準エラーの逐次表示（大きな出力は最新部分を保持）、サーバー管理ジョブによるブラウザ再読み込み後も継続する実行、WebSocket切断後の自動再接続、同時実行上限16件、モーダルを閉じても継続する実行状態の右サイドバー表示・再表示・停止・Dismiss・完了済み履歴は直近20件・git 状態表示・変更ファイルの本文とGit差分の左右比較・プロジェクト付きのお気に入りの追加 / 削除ができ、プロジェクトをまたいで開けるモーダル / 最近開いたファイルタブ・タスクのステータス変更 / アーカイブ）。Favoritesボタンの右のGraphアイコンでMarkdownリンク構造図に切り替えられます。フォルダ展開状態を共有し、Graph表示と展開状態はプロジェクトごとに保存します。
- **Git** — ブランチ・ステージ / アンステージ・破棄・コミット（staged-only / amend 対応、コミットメッセージ入力中の `Ctrl+Enter` 確定）・checkout・pull / push・ログ・diff、remoteとの差分判定・fetch をディレクトリスコープ付きで操作。「Compare」では`origin/HEAD`が指すデフォルトブランチ、または指定したブランチと現在ブランチの分岐点以降にコミットされた差分を表示し、作業ツリーの未コミット差分はWorking treeで確認できる。比較時にfetchは行わない。変更ファイルはdiffを見ながら編集・保存できる。worktreeの一覧・作成・削除にも対応する
- **Herdr エージェント連携** — `herdr` CLI と連携し、タスクディレクトリに AI エージェント（opencode 等）を割り当て。プロジェクト共通のAgent右サイドバーには「Start agent」ボタンがあり、Agent kindとTab（初期値`main`、自由入力可）を指定して一般Agentを起動できます。指定TabがHerdr上に存在すれば同じTabを使い、なければ作成します。ボタンは文字を使わず、未起動、起動済み・パネル非表示、起動済み・パネル表示中の3状態を色と形状で示し、起動済みの場合はエージェント自身の `working` / `blocked` / `idle` / `done` などの状態を色付きドットとツールチップで確認できます。エージェントの停止・出力確認・操作はプロジェクト共通のAgent右サイドバーで行えます。端末出力は直近200行から表示し、「Load older output」で200行ずつ最大5,000行まで追加して遡れます。右サイドバーから、どのタブにいても `/new`・`/compact`・`/help`・`/resume`・`/plan`・`/status`、定型プロンプト「進めて」「次は何をするとよいですか？」「セルフレビューして」「振り返りをして」「Commitして」をボタンで送信可能。通常のSendに加えて、指定時刻の予約送信、予約一覧、キャンセルに対応し、予約はサーバー側へ永続化されるためブラウザを閉じてもmybox起動中なら送信されます。端末出力とプロンプト入力は縦方向に高さを調整できます
  - タスクフォルダにCodexのmetadata.jsonがある場合は、登録済みプロジェクトから既存のCodex会話を探してFilesから開く
  - Herdr タブでワークスペース / タブ / ペイン / エージェントを操作（プロンプト送信・出力参照・キー送信・フォーカス・分割・リサイズ）
- **Codex チャット** — 右AgentパネルをCodexモードに切り替えると、ローカルの `codex app-server` を介して現在のプロジェクトのCodex CLI / IDE会話を一覧・再開し、新しい会話を開始できます。選択中の会話ヘッダーにあるフォークボタンから現在の履歴を引き継いだ別の会話を作成でき、フォーク元を保ったまま分岐先で続けられます。会話一覧はCodex全体の更新日時順で最新300件までを走査し、その中からプロジェクトの会話を最大100件表示します。選択中会話のタイトル下には接続状態と会話の作業ディレクトリ名を表示し、マウスを重ねるとフルパスを確認できます。鉛筆ボタンから作業ディレクトリを編集すると、入力中のパスの親ディレクトリ直下だけを候補にし、候補ディレクトリを確定すると、その直下の候補へ順次進みます。手入力にも対応し、変更は次のCodexターンから適用されます。会話履歴は最新の50ターンから読み込み、古い履歴は50ターンずつ追加できます。入力欄は `Ctrl+Enter` で送信し、`Enter` で改行します。 画像を貼り付けてプレビュー・削除でき、画像のみでも送信できます。WebSocketメッセージが10 MiBを超える場合は送信前に警告します。選択した会話はヘッダーの鉛筆ボタンから名前を変更できます。履歴一覧のゴミ箱ボタンから会話を完全削除でき、一覧上部の「全削除」から現在のプロジェクトの会話をまとめて削除できます。どちらも削除前に確認し、派生会話も対象になります。一覧の全ページを走査し、アーカイブ済み会話も含めて削除します。メッセージ送信済みの選択中会話IDとパネルの開閉状態は、プロジェクトごとにlocalStorageへ保存します。閉じて再読み込みしても閉じた状態を維持し、再度開くと同じ会話を表示します。会話IDはURLに含めません。未送信の空会話は現在の接続中だけ保持します。会話表示中は左側に同じプロジェクトのセッション一覧と状態を表示し、選択・更新できます。左サイドバーのAgents欄にはHerdr Agentと全プロジェクトの作業中・承認待ちCodexセッションを並べます。Codexセッションは更新日時順で全体の最新1000件までを走査して検出し、プロジェクト欄には稼働中・未確認セッション数を表示します。稼働中のCodex会話が終了すると「完了・未確認」として保持し、会話タイトルをクリックして開くか、会話のステータスアイコンまたは確認ボタンをクリックすると確認済みとして非表示にします。未確認状態はブラウザー内に保存されます。 Codex会話のヘッダーにあるベルボタンからデスクトップ通知を有効にすると、選択中の会話の作業が完了または中断した際、myboxのタブが非表示でブラウザー通知が許可されている場合に通知します。通知をクリックするとmyboxに戻ります。会話一覧ではapp-serverが返す状態をドットとラベルで表示し、更新ボタンから状態を再取得できます。サイドバーの開閉ボタンにはHerdr AgentとCodexセッションの代表状態を優先順位で集約したステータスアイコンを表示し、折りたたみ時にもCodexの代表状態を確認できます。会話はMarkdown、折りたたみ可能なコマンド実行詳細、クリックでFilesに開けるプロジェクト内ファイルリンク（行番号付きリンクは該当行へ移動）、ファイル差分として表示し、作業中の追加指示（Steer）、クイック操作のコマンドパレット（`/compact` はapp-serverの会話圧縮操作）、停止、コマンド・ファイル変更・追加権限の確認、Codexからの質問への回答を行えます。Codexが構造化された非同期質問を送ると、スマートフォンでもタップしやすい選択肢または自由入力フォームを表示し、実行中ならそのターンへ、終了後なら新しいターンの入力として送信できます。通常の文章として書かれた選択肢は自動ではフォーム化されません。ユーザーの回答が必要なセッションは、ステータスアイコンを質問アイコンで示し、ラベルを「入力待ち」と表示します。実行許可などの確認が必要なセッションは赤い「確認待ち」として表示し、別のプロジェクトを表示中も状態を保ちます。Codexモデルはコマンドパレットからapp-serverのモデル一覧に基づいて選択でき、切替は次のターンから適用されます。Reasoning effortと承認モードも会話ごとにコマンドパレットから変更できます。Reasoning effortはLow・Medium・High・Extra highから選択でき、通常／Planモードを切り替えると各モードの設定値に同期します。入力欄の上にはモードセレクタを表示します。承認モードは会話ごとに「手動」「自動レビュー」「Guardian」を選択でき、新しい会話はGuardianが既定です。自動レビューではCodexが各承認要求を判断し、mybox側で一律に許可することはありません。Codex CLIのサンドボックス範囲はそのままで、Codexからの質問や入力要求は引き続き表示します。Planモードでは提案された計画と手順の進捗を表示し、完了後に同じ会話で実装するか、計画を引き継いで新しいコンテキストで実装するかを選べます。計画の引き継ぎではWebSocketの送信上限10 MiBを超える場合、元の会話で実装するよう案内します。応答のないターンも完了状態を表示します。接続中・接続失敗を表示し、送信エラーには操作・thread ID・app-server RPCメソッド・JSON-RPCエラー情報を表示します。別のCodexプロセスが会話を操作中の場合は履歴を読み取り専用で表示して、元のプロセス終了後に再接続できます。会話ヘッダーの「別のCodexへ委譲」からmyboxの接続と監視購読を明示的に解除し、同じ会話を別のCodexアプリで開けます。進行中のターンは中断せず、同じブラウザーの再読込後も自動再接続しません。別のCodexで作業した後、mybox側の再接続ボタンから接続を取り戻せます。委譲操作はこのmyboxサーバー上で開いている同じ会話の接続も切断します。ブラウザ接続がすべて切れると、メッセージ送信済みスレッドのapp-server購読を解除し、再接続時に購読し直します。未送信の空会話は接続中だけ購読し、切断時に解除して会話一覧から除外します。空会話の選択状態はURLやプロジェクト状態に保存せず、初回メッセージ送信後に保存します。購読解除済みの空会話を再度開いた場合は、新しい空会話へ切り替えます。Codex CLIの設定・認証・承認ポリシーを引き継ぎ、追加権限の許可はそのターンに限定します。サーバー上で `codex` コマンドを利用できる必要があります。
- **Project** — プロジェクトタブではCodex CLIのバージョン、認証設定の有無、モデル・実行ポリシー、設定ファイル、適用されるAGENTS.md、Skills、MCP設定を読み取り専用で確認できます。Agentの起動や操作は共通の右サイドバーで行います。Codex runtimeがwarning/errorの場合は、`codex doctor`の非OKチェックと安全な要約を表示します。Config・Instructionsは項目を選択して本文を確認できます。Skillsは一覧を初期表示し、Skillを展開するとディレクトリツリーを確認できます。ファイルを選択すると本文を読み込みます。Skillsが標準の列挙上限を超える場合は切り詰め状態を表示します。Configの秘匿値はマスクされます。Config・Instructions・Skillや配下のファイルがシンボリックリンク経由の場合は明示し、標準候補として検出されたリンク先の本文を表示します。MCPサーバーは起動せず、疎通確認も行いません。セッション履歴は表示しません
- **ターミナル** — プロジェクトディレクトリを cwd とする PTY シェルを WebSocket 経由で起動（リロード後も継続する永続セッション対応）
- **Stats** — ホストの CPU / メモリ / ディスク / ネットワーク / プロセスをリアルタイム表示。左サイドバーには CPU・RAM・Disk に加え、Codex の 5 時間／週次クォータ利用率も表示します。「Codex usage」タブでは `codex app-server` から取得したクォータのリセット時刻と残り時間、クレジット、Activity insights（Lifetime tokens / Peak tokens / Longest turn / Current streak / Longest streak）、日次トークン利用量の推移を確認できます。Codex Hookの `PostModelRequest` から記録した直近7日分のtoken usageも、quotaとは分けて日別・session別に表示します。hook設定と記録方法は[Codex token usage guide](./codex-token-usage.md)を参照してください。Codex に未ログインの場合はaccount usageを利用不可と表示します。各プロジェクトに `_project/stats.json` を配置すると、そのプロジェクトのProjectページにあるStatsタブでnumber/message型の指標を表示します。左サイドバーでは各プロジェクトの一覧項目の下にも表示します。任意の `_project/stats.md` はProjectページのStatsタブにMarkdown補足として表示します。myboxはこれらのファイルを読み取り専用で扱います。
- **HTTP API + Web UI** — `serve` コマンドで起動。OpenAPI スペック（`openapi.yaml`）から生成された REST API を提供
- **Internal browser** — プロジェクトごとに永続化されたPlaywright browser sessionを起動し、AIのアクセシビリティ観測・semantic reference操作と、ユーザーのライブ映像操作を同じセッションで切り替え可能。最新映像フレームはUI再接続時に再送し、AI操作後にも画面を更新する。承認はセッション単位で既定の手動確認と、UIからユーザーが有効化する「安全な操作を自動承認」から選択できる。自動モードはページ移動と判定上低リスクなリンク・メニュー操作に限り、送信・購入・削除などは引き続き承認対象。機密フィールドへの入力はユーザー専用。ページ上のラベル判定は完全ではないため、サイト側の予期しない副作用が起こる可能性があり、ユーザーはいつでも制御を引き取れる。public HTTPとHTTPSに対応し、localhost・プライベートネットワークは拒否する。ただし、ユーザーが指定したmybox Filesページでは、同一originの読み取りに加え、表示中のprojectでCodex会話を作成し、選択中threadのストリームへ接続するAPIだけを許可する。Codex WebSocketには、選択中threadに限ってユーザー操作による再接続用`take_back=1`も許可する。HTTPは暗号化されないため、機密情報にはHTTPSを使う。workerが異常終了した場合はセッションを`error`状態で保持し、UIから明示的に再起動できる。再起動時もプロファイルは保持するが、承認モードは手動に戻る。

## インストール

**前提:** Go 1.25+、Node.js 20+とnpm（Web UI・ブラウザworkerのセットアップに必要）、ripgrep（`rg`、Files本文検索に必要）

```bash
git clone https://github.com/syunkitada/myaitoolbox
cd myaitoolbox/agenttools/mybox

make install            # Web UIをビルドし、myboxとブラウザworkerをインストール
```
> [!NOTE]
> インストール先はGoの`GOBIN`です。未設定の場合は最初の`GOPATH/bin`を使います。インストール先が`PATH`に含まれていることを確認してください。Codex hook用collectorは独立moduleとして別途インストールします。手順は[Codex token usage guide](./codex-token-usage.md)を参照してください。
> インストール先を変更する場合は、絶対パスで`make install GOBIN=/path/to/bin`を指定してください。
> `make install`はworkerの依存関係を`npm ci`で導入し、Playwright用Chromiumもインストールします。ブラウザの保存先を変える場合は、`PLAYWRIGHT_BROWSERS_PATH`を指定してください。
> ブラウザworkerを使わずCLI/Web UIだけをインストールする場合は、`make web-build`の後に`go install ./cmd/mybox`を実行できます。`go install`だけではWeb UIとworkerは配置されません。
> `go install github.com/syunkitada/myaitoolbox/mybox/cmd/mybox@latest` のようなリモートからの直接インストールはWeb UIとブラウザworkerが配置されないため非推奨です。

Herdr タブ・AI エージェント連携を使う場合は `herdr` CLI が PATH 上にある必要があります（オプション）。

## 使い方

### プロジェクト登録

```bash
mybox project add ~/workspaces              # task list の既定プロジェクト
mybox project add ~/workspace/myproject   # ディレクトリをプロジェクトとして登録
mybox project list
mybox project remove myproject
```

初回に登録したプロジェクトがデフォルトになります。`--project <name>` フラグは全コマンドの共通オプションです。

### タスク

```bash
mybox task create --project proj --name "Design the login flow"
mybox task list                         # ~/workspaces のプロジェクト
mybox task list --project proj          # 指定プロジェクト
mybox task list --project proj --status doing --tag web
mybox task show --project proj 20260802_design-the-login-flow
mybox task set --project proj <task-id> --status awaiting_review --tags web,ux
mybox task edit --project proj <task-id>      # $EDITOR で編集
mybox task archive --project proj <task-id>
```

`mybox task list` は設定の `default_project` に関係なく、パスが `~/workspaces` の登録プロジェクトを既定で表示します。`~/workspaces` が未登録の場合は `mybox project add ~/workspaces` で登録してください。`--project` を指定した場合は指定プロジェクトを表示します。

通常のtask作成ではAgentは起動しません。既存の `_task_triggers/` 定義とautomation履歴は残りますが、myboxからタスクを起動しません。定期実行はCodex専用の `agent cron` で作成し直してください。

```bash
mybox task create --name "Plan the release"
```

親タスクフォルダの `metadata.json` に `agent_kind: "codex"` と `session_id` が記録されている場合は、Filesから既存会話を開けます。会話の作業ディレクトリが現在のプロジェクト配下であれば現在のプロジェクトで開き、見つからない場合は会話を持つ登録済みプロジェクトへ切り替えます。

### Codex agent CLI

`mybox serve` を起動している間、CLIからCodexセッションを一回のJSON要求で操作できます。既定の接続先は `http://127.0.0.1:8080` です。別のloopback URLを使う場合は `--server-url` または `MYBOX_SERVER_URL` を指定します。

```bash
mybox serve --no-browser
mybox --project proj agent start --prompt-file prompt.md
mybox --project proj agent list
mybox --project proj agent read <session_id>
mybox --project proj agent send <session_id> --text "次に進めて"
mybox --project proj agent respond <session_id> --request-id <request_id> --decision accept
mybox --project proj agent stop <session_id>
mybox --project proj agent delete <session_id>
```

`read` は会話履歴と、承認・質問への応答に必要な保留要求を返します。承認には `--decision`、質問には `--answers-json` を使います。セッション削除では派生セッションも対象になり、実行中や入力待ちのセッションが残る場合は削除できません。

cron定義はプロジェクトの `_agent_crons/<name>/cron.yaml` に保存されます。promptは登録時にファイルから読み込んで定義へ保存します。

```bash
mybox --project proj agent cron create --name daily-summary --prompt-file prompt.md --cron "0 9 * * 1-5" --timezone Asia/Tokyo
mybox --project proj agent cron list
mybox --project proj agent cron runs daily-summary
mybox --project proj agent cron delete daily-summary
mybox agent cron disable   # disable all scheduled runs
mybox agent cron enable    # enable scheduled runs again
```

`--timezone` を省略すると `mybox serve` を動かしているシステムのtimezoneを使います。cron機能全体は `mybox agent cron enable` / `disable` で切り替えます。設定は `MYBOX_CONFIG` の `agent_cron.enabled` に保存され、未設定時は有効です。同じ設定を使うcron有効な `mybox serve` は一つだけ起動してください。同一ユーザー・マシン・XDG state directory内ではproject name単位のlockで重複を抑止しますが、別ホスト・別ユーザー・別state directoryをまたいだ重複実行は防止しません。

サービス停止中に過ぎた実行時刻は再起動後に実行しません。起動に失敗したrunは自動再試行せず、次回の予定時刻まで待ちます。実行中runは保存したsession IDから状態を照合し、Codex側でsessionを参照できない場合は `failed` として履歴へ残します。

### ファイル

```bash
mybox files list                   # プロジェクトルート起点でファイル一覧
mybox files list docs --hidden     # 指定ディレクトリ配下のみ（隠しファイル含む）
mybox files show notes/arch.md
mybox files create notes/new.md
mybox files mkdir assets
mybox files edit notes/arch.md     # $EDITOR で編集
mybox files move old.md new.md
mybox files copy old.md copy.md
mybox files rename old.md renamed.md
mybox files delete notes/old.md
```

### Web UI

```bash
mybox serve --project proj
# http://127.0.0.1:8080 （ブラウザ自動起動）
```

リポジトリからインストールする場合、workerの依存関係とChromiumは`make install`が導入します。開発・E2E用にリポジトリ内のworkerをセットアップする場合は、次を実行します。

```bash
make browser-worker-install
```

`mybox`は既定でプロジェクトごとに`browser-worker/src/index.mjs`をNode.js workerとして起動します。別のworkerを使う場合は`MYBOX_BROWSER_WORKER`でパスを指定できます。workerは127.0.0.1だけで待ち受け、セッションごとのChromiumプロファイルはユーザー設定ディレクトリ配下に保存されます。workerは同時に最大4個まで起動し、`MYBOX_BROWSER_MAX_WORKERS`で変更できます（`0`は無制限）。workerが切断すると、myboxはそのプロジェクトの関連セッションの操作を停止し、UIに再起動操作を表示します。他のプロジェクトのworkerは継続します。再起動は新しいセッションを作成しますが、既存のプロファイルを自動的に再接続・自動操作することはありません。`MYBOX_BROWSER_IDLE_TIMEOUT`に正のduration（例:`30m`）を指定すると、AI操作、ユーザー操作権、承認待ち、接続中のUIがないセッションを自動終了します。既定値は無効です。タイムアウト後もブラウザプロファイルは保持されます。セッション作成、再起動、終了、takeover、control返却、承認、機密フィールド拒否、worker障害、AIコマンドの結果は、既定でユーザー設定ディレクトリの`browser-audit.jsonl`にowner-only権限で追記されます。既定では10MiBに達するとローテーションし、退避ファイルを5世代保持します（現行を含む最大6ファイル）。Browser画面のAudit logから、現在のプロジェクトについて全保持世代を最新順に確認できます。保存先は`MYBOX_BROWSER_AUDIT_LOG`、容量は`MYBOX_BROWSER_AUDIT_MAX_BYTES`（バイト、既定10485760。`0`でローテーション無効）、退避世代数は`MYBOX_BROWSER_AUDIT_BACKUPS`（既定5、0〜100）で変更できます。退避世代数を`0`にするとローテーション時に旧ログを保持しません。設定値が不正な場合は既定値を使います。監査ログにはURL、クエリ、フォーム値、入力値、token、password、エラー本文を記録しません。myboxをloopback以外で公開してMCPからagent操作を許可する場合は、myboxとmymcpserveの両方に同じ`MYBOX_BROWSER_AGENT_TOKEN`を設定してください。ユーザー向けのブラウザAPIはloopback接続を前提とし、外部から使う場合は認証済みのリバースプロキシ配下で運用してください。

監査ログの保存先に`.lock`を付けたowner-onlyファイルを同じディレクトリに作成し、複数プロセス間の検索・追記・ローテーションを調停します。このロックファイルはログとともに残ります。

#### 内部ブラウザの認証・リバースプロキシ方針

mybox HTTP API全体には組み込みのユーザー認証はありません。既定の`--host 127.0.0.1`でローカル利用するか、外部公開時はTLSとユーザー認証を終端するリバースプロキシを同じホストに置き、myboxへloopbackで転送してください。`--host 0.0.0.0`だけでは認証になりません。

- ユーザー向けbrowser APIとライブ映像は、TCP接続元がloopbackの場合だけ許可します。`X-Forwarded-For`などの転送ヘッダーは信頼しません。
- リバースプロキシは認証済みリクエストだけを`127.0.0.1:8080`へ転送し、`Host`を保持し、WebSocketのUpgradeを転送してください。`Host`を置き換えるとOrigin検査に失敗します。
- ユーザー向け経路では、クライアントからの`X-Browser-Actor`と`X-Browser-Agent-Token`を削除してください。agent tokenはブラウザへ渡さず、MCPなどの信頼済みagent経路だけで使用します。
- loopback以外からMCP agentを接続する場合は、myboxとmymcpserveに同じ`MYBOX_BROWSER_AGENT_TOKEN`を設定します。tokenなしのremote agentは拒否され、tokenはユーザー認証の代替にはなりません。

Nginxの構成例（TLS証明書とBasic認証の設定は環境に合わせてください）:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name mybox.example;

    location /mybox/ {
        auth_basic "mybox";
        auth_basic_user_file /etc/nginx/.htpasswd;
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header X-Browser-Actor "";
        proxy_set_header X-Browser-Agent-Token "";
    }
}
```

この例に対応してmyboxは`mybox serve --host 127.0.0.1 --port 8080 --base-path /mybox --no-browser`で起動します。MCPを同じホストで動かす場合は`MYBOX_URL=http://127.0.0.1:8080`を使い、別ホストから接続する場合は`MYBOX_URL=https://mybox.example`と、TLSで保護された認証済みのagent専用経路および`MYBOX_BROWSER_AGENT_TOKEN`を用意してください。MCPのbrowser toolは、session操作ごとに`project`と`session_id`を要求します。

オプション: `--host` `--port` `--no-browser` `--base-path`

#### Web UI の構成

- **グローバル（サイドバー）** — Projects（プロジェクト管理）/ Board（全プロジェクト横断のボード）/ Stats。各プロジェクトにgit状態・Herdr workspace状態・Codexセッション数を表示し、Agents欄にはHerdr Agentと作業中・承認待ちCodexセッションを並べます。Codexセッションをクリックすると対象プロジェクトの会話を右Agentパネルに開けます
- **Files（プロジェクトタブ）** — エクスプローラー（パスフィルタ / git 状態 / 実行 / DnD / コンテキストメニュー）と、フロントマターと本文を分けて編集できるエディタ、Markdown プレビュー（Mermaidのモーダル拡大表示（スクロールで拡大・縮小し、ドラッグで移動）・Vega-Lite・アウトライン・ローカルファイルリンクの `#L<n>` 行ジャンプ）と `?plain=1` のMarkdownソース表示、Markdown以外のテキストファイルの行番号付き表示、PDFのブラウザ標準ビューアを備えたファイルビューア。ビューア上部には最近開いたファイルのタブが並び、その左端の☆ボタンからプロジェクト名付きのお気に入りをモーダルで開いて、プロジェクトをまたいでファイルへ移動できます。ヘッダーの「New file」メニューからファイルまたはディレクトリを作成できます。`_tasks/<id>/task.md` を開くと、表示モードのステータス選択から即時にステータスを変更でき、ファイル操作メニューから確認付きでタスクをアーカイブできます。実行可能ファイルの実行中はモーダルを閉じても実行と出力収集を継続し、プロジェクト共通の右サイドバーから状態・結果を再表示、停止、Dismissできます。完了済み実行履歴は直近20件を保持します。親タスクフォルダの`metadata.json`にCodex session IDが記録されている場合、タスクフォルダ内のファイルを表示中に「Open Codex chat」ボタンから登録済みプロジェクトの既存会話を探して開けます。現在のプロジェクト配下に会話があれば現在のプロジェクトで開き、なければ会話を持つプロジェクトへ切り替えてCodex右サイドバーに表示します。git 状態は折りたたまれたディレクトリにも配下の変更を集約して表示します。変更があるファイルではGitボタンから本文とGit差分を左右に並べて確認でき、各ペインを独立してスクロールできます。旧task triggerの右クリック実行は廃止しました。ファイルタブ列のGraphアイコンでMarkdownリンク構造図へ切り替えられ、Filesのフォルダ展開状態を共有します。Graph中はReferenceペインを隠し、Files表示へ戻ると復元します
- **Board** — タスクの GTD ボード。To do / In progress / Waiting / Done の4列で表示し、Waiting列内で依頼者待ち・依存待ち・レビュー待ちを区別します。表示中はタスク一覧を5秒ごとに再取得し、タブを再表示したときも更新します。ドラッグ＆ドロップで各ステータスを変更（フロントマターに反映）し、Done列ではカードをまとめてアーカイブできます。アーカイブ時には各タスク内の`tmp/`も削除されることを確認します。紐づいたHerdr agentの稼働ステータスとCodexチャット状態も表示します。Codexチャット状態はカードの`metadata.json`に記録されたsession IDから取得します。session IDはタスクの追加・削除時に加えて30秒ごと・タブ再表示時に再確認し、チャット状態は5秒ごとに更新します
- **タスク作成** — 新規タスクモーダルから通常タスクを作成します。YAMLヘッダーを除く`task.md`本文はテンプレートを初期表示した編集欄で入力できます。旧`_task_triggers/`定義は保持しますが、作成や実行には使いません。スマートフォンではキーボード表示中もモーダルが表示領域に収まり、本文をスクロールしながら作成操作を行えます
- **Git** — リポジトリ初期化 / ステージ / アンステージ / 破棄 / コミット（staged-only・amend） / ブランチ / fetch / pull / push / ログ / diff。 HTTPS pushで認証が必要な場合は、画面からユーザー名とアクセストークンを入力して再試行できます。資格情報はそのpushだけに使われ、myboxには保存されません。push先が単一のHTTPS URLでない場合や、実行可能なpre-pushまたはreference-transaction hookがある場合は、フォームに入力した資格情報でのpushを拒否します。remoteとの差分から同期済み・Push必要・Pull必要・分岐を表示し、ディレクトリスコープにも対応。選択した変更ファイルのdiffを確認しながら編集・保存できます。Worktreesパネルではworktreeを一覧・作成し、worktreeごとの作業状態をFilesまたはGit画面で開けます。作成したworktreeは独立したmyboxプロジェクトとして登録されるため、Agentサイドバーのエージェントもworktreeごとに分かれます。既存worktreeも「Register & open」から登録できます。Codexチャットの絶対ファイルリンクは、同じGitリポジトリのworktreeを照合してFiles画面で開きます。未登録のworktreeはリンクを開くとmyboxプロジェクトに登録されます。worktree削除時はブランチを残し、未コミット変更がある場合は確認後に限り強制削除します。主worktreeと現在選択中のworktreeは削除できません。見つからないworktreeのmetadataをpruneすると、リポジトリ内の古いworktree metadataもまとめてpruneします。worktree管理APIはloopbackからのみ利用できます。認証済みのreverse proxy経由では、myboxへloopbackで転送してください
- **Herdr** — ワークスペース・タブ・ペインの一覧と操作（プロンプト送信・出力参照・キー送信・フォーカス・リネーム・分割・クローズ・リサイズ）。Agent一覧と操作はプロジェクト共通の右サイドバーで提供します。「Start agent」からkindとTabを指定した一般Agentの起動、`done`から`idle`への遷移、未確認完了状態、予約送信、タスクファイルへのリンクなどを利用できます。タスクのファイルからもエージェントを起動できます
- **ターミナル** — ヘッダーのターミナルボタンで開閉。プロジェクトごとの永続シェルセッションを提供し、タブの表示番号は現在開いているターミナル内で最小の未使用番号を再利用できます。タブはドラッグハンドルで並び替えられます

### ベースパス配下で公開する場合

リバースプロキシ配下などで `/mybox/` のような特定パス配下から Web UI を配信できます。

```bash
mybox serve --project proj --base-path /mybox
# http://127.0.0.1:8080/mybox/ 配下で表示（ブラウザ自動起動）
```

- アセットは相対パスで生成されるため、ビルド後の配置場所に依存しません。
- API は `{base-path}/api/...` にマウントされ、Web UI 側も自動で `{base-path}` を検出して呼び出します。
- プロジェクトは `/projects/{project}/` 配下のパスベースルーティングで提供されます（例: `/projects/proj/dashboard/files/notes/architecture.md`）。`--base-path` 指定時はその配下に自動的に前置されます。

## データ構造

```
myproject/
├── _archives/
│   └── _tasks/
├── _tasks/
│   └── 20260802_design-the-login-flow/
│       └── task.md          # フロントマターで status / due / pending_* / tags 等を保持。title はディレクトリ名から導出
├── _agent_crons/
│   └── daily-summary/
│       └── cron.yaml        # Codex cron式、timezone、prompt
├── _task_triggers/          # 廃止済み。既存定義は保持するが実行しない
├── notes/
│   ├── index.md
│   └── architecture.md
├── prompts/                 # 任意: プロンプトテンプレートの上書き
│   └── plan-the-task.md
└── templates/               # 任意: タスク雛形の上書き
    └── task/task.md
```

- タスク ID は `YYYYMMDD_<slug>` 形式（例: `20260802_design-the-login-flow`）で、常に `_tasks/<id>/task.md` に保存されます。
- タスク名には日本語などのUnicode文字を使用できます。タスクAgentの内部名はHerdrの制約に合わせてASCII化し、日本語を含むタスク同士の衝突を避ける決定的な識別子を使います。
- Herdrのタブ名にはタスクディレクトリ名を表示します。タブ名を変更するとタスクディレクトリ（タスクID）とAgent内部名も変更されます。
- タスクのメタデータはフロントマター、Markdown ファイル同士の関連付けは通常の Markdown リンクで記述します。
- myboxが管理する領域であることを示すため、タスクは `_tasks/`、アーカイブは `_archives/_tasks/` に保存されます。
- 完了後はアーカイブして `_archives/_tasks/<id>/` へ移動できます（`task archive`）。Archive時にGitコマンドやindex更新は行いません。移動に伴う差分はプロジェクトの`.gitignore`設定に応じて`git status`に表示され、必要なstage操作は利用者が行います。

### テンプレート

タスク作成時の雛形はリポジトリの `templates/task/task.yaml` としてバイナリに組み込まれています。プロジェクトの `templates/task/task.md` に同名の雛形を置くと上書きできます。プロンプトはリポジトリの `templates/prompts/*.yaml` が組み込みの既定値で、プロジェクトの `prompts/*.md` または既定プロジェクトの同名ファイルが優先されます。

### 設定ファイル

- `$XDG_CONFIG_HOME/mybox/config.yaml`（デフォルト `~/.config/mybox/config.yaml`）にプロジェクト一覧、デフォルトプロジェクト、cron有効設定 `agent_cron.enabled` を保存します。`MYBOX_CONFIG` 環境変数でパスを変更できます。cron有効設定がない場合は有効です。
- お気に入り・最近開いたファイルなどの状態は同じディレクトリの `state.yaml` に保存され、最近開いたファイルはプロジェクト単位で分離されます。ファイルまたはディレクトリを削除すると、対応するお気に入りも自動的に削除されます。
- cronの状態、実行履歴、scheduler lockは `${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/agent-cron/<project-name>/` に保存します。projectのGitには入りません。旧SHA-256ディレクトリがある場合はscheduler lock解放後に移行し、旧パスを互換symlinkとして残します。
- cron agentの実行が終わるとCodex sessionをarchiveし、Agent Cronの実行履歴にはarchive時刻または最後のarchive失敗を記録します。失敗したarchiveはschedulerが1分間隔で再試行します。「ログを読む」ではarchive状態を保ったまま会話を読み取り専用で表示します。コマンド実行結果や変更ファイル差分も展開して確認できます。「会話を開く」ではsessionをunarchiveしてCodexチャットに表示します。
- runtimeの識別にはproject nameを使うため、プロジェクト名を変えると新しいstate領域になります。後で同じ名前を再利用すると、その名前の過去履歴も見えるようになります。

## 開発

```bash
make web-build    # Web UI をビルドして internal/webui/dist へコピー
make build        # ./mybox バイナリを生成（go install の代わりにローカル確認用）
make test         # インストール先ガードとGoのユニットテスト
make test-install # インストール先ガードのみ
make lint         # golangci-lint
make e2e          # CLI E2E + Playwright E2E
make web-dev      # Vite 開発サーバー（web/）
```

## テスト

- Go ユニットテスト: リポジトリ・ユースケース・HTTP API（httptest）
- インストール先ガード: `make test-install`（GOBIN、シンボリックリンク、既存ディレクトリの拒否を検証）
- Web テスト: Vitest（`cd web && npm test`）
- Playwright E2E: Files（Graph表示を含む）/ Board / Git / Herdr / Terminal / 埋め込みブラウザ / プロジェクト管理ほか
- CLI E2E: `tests/cli_e2e.sh`（一時プロジェクトで一連のコマンドを検証）
