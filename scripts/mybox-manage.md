# mybox-manage.sh のフローチャート

[`mybox-manage.sh`](./mybox-manage.sh) は、同じファイルを複数のプロセスとして起動して役割を分けます。通常の呼び出しがコマンドを受け付け、`start` / `restart` では処理を `__manage` の別プロセスへ渡します。`__manage` が停止・起動を管理し、`__run` を付けて同じスクリプトをもう一度起動します。この `__run` プロセスが常駐監視役で、`mybox serve` を子プロセスとして起動・再起動します。`__manage` と `__run` はスクリプト内部で使うモードです。

## 管理コマンドの流れ

```mermaid
flowchart TD
    Entry["mybox-manage.sh の起動"] --> Mode{"内部モードは __run か"}
    Mode -->|はい| SupervisorRole["同じスクリプトの__run実行<br/>監視プロセス"]
    Mode -->|いいえ| ControllerRole{"内部モードは __manage か"}
    ControllerRole -->|はい| DetachedController["切り離された管理処理"]
    ControllerRole -->|いいえ| UserController["利用者の管理コマンド<br/>省略時のactionはrestart"]

    SupervisorRole --> Port{"portは1111か1112か"}
    DetachedController --> Port
    UserController --> Port
    Port -->|無効| Usage["使い方を表示して終了"]
    Port -->|1111| Host1111["hostを127.0.0.1にする"]
    Port -->|1112| Host1112["hostを0.0.0.0にする"]
    Host1111 --> IsSupervisor{"監視プロセスか"}
    Host1112 --> IsSupervisor
    IsSupervisor -->|はい| RunSupervisor["run_supervisorを実行<br/>常駐してmybox本体を監視"]
    IsSupervisor -->|いいえ| Action{"action"}

    Action -->|logs| LogExists{"ログファイルがあるか"}
    LogExists -->|いいえ| LogError["エラーで終了"]
    LogExists -->|はい| Tail["末尾100行からログを追従"]
    Action -->|status| ReadPID["PIDファイルを読む"]
    ReadPID --> SupervisorAlive{"PIDのプロセスが監視役として稼働中か"}
    SupervisorAlive -->|はい| StatusRunning["監視プロセス稼働中と表示"]
    SupervisorAlive -->|いいえ| StatusStopped["監視プロセス停止中と表示"]
    Action -->|start / restart| ResolveBinary["myboxを確認<br/>通常の呼出しでは絶対パスを解決"]
    ResolveBinary --> IsDetached{"すでに__manage経由か"}
    IsDetached -->|いいえ| QueueManage["nohupで__manageを起動し、呼出元へ戻る"]
    IsDetached -->|はい| Prerequisites["nohup・ps・pgrepを確認"]
    Action -->|stop| Prerequisites
    Action -->|その他| Usage

    Prerequisites --> Lock["管理ロックを取得"]
    Lock --> StartAlreadyRunning{"action=startで監視役が稼働中か"}
    StartAlreadyRunning -->|はい| StopLegacyOnly["旧ランチャーを停止して終了"]
    StartAlreadyRunning -->|いいえ| StopSupervisor["管理対象の監視役を停止"]
    StopSupervisor --> StopLegacy["旧ランチャーを停止"]
    StopLegacy --> StopUnmanaged["同じportの未管理myboxを停止"]
    StopUnmanaged --> IsStop{"action=stopか"}
    IsStop -->|はい| Done["停止処理を終了"]
    IsStop -->|いいえ| StartNewSupervisor["監視役をnohupで起動"]
    StartNewSupervisor --> SupervisorStarted{"PIDファイルと監視役を約5秒確認できたか"}
    SupervisorStarted -->|はい| StartSucceeded["起動受付を表示"]
    SupervisorStarted -->|いいえ| StartFailed["エラーとログ末尾50行を表示"]
```

`start` と `restart` は、まず `__manage` モードの管理処理を `nohup` で切り離します。Web UIのターミナルから呼び出しても、呼出元の端末が切れてから停止・起動処理を続けられます。`stop` は呼び出した管理処理の中で同期的に進みます。

管理処理はポートごとにロックを取得し、同じポートへの並行操作を防ぎます。ロックのowner PIDがすでに動いていない場合は、残ったロックを取り除いて取得をやり直します。別の管理処理が約30秒間ロックを保持し続けると、エラーで終了します。`start` は監視役がすでに動いていれば既存のmyboxを維持し、旧ランチャーだけを停止します。`restart` は既存の監視役とmyboxを停止してから、新しい監視役を起動します。

監視役の起動確認は最大約5秒間行います。PIDファイルに新しいPIDが記録され、該当プロセスが監視役として動いていれば成功です。確認できない場合はエラーを返し、ログ末尾50行を表示します。

`1111` は `127.0.0.1`、`1112` は `0.0.0.0` で待ち受けます。プロセスIDとログは `${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/` 以下に保存します。状態ディレクトリの権限は `700`、ログファイルの権限は `600` です。

## 監視プロセスの再起動ループ

```mermaid
flowchart TD
    Start(["監視プロセス開始"])
    Start --> BinaryValid{"myboxバイナリが実行可能か"}
    BinaryValid -->|いいえ| StartupError["エラーをログに出して終了"]
    BinaryValid -->|はい| Prepare["状態ディレクトリを準備"]
    Prepare --> Traps["終了時とTERM・INT・HUP時のcleanupを設定"]
    Traps --> WritePID["監視プロセス自身のPIDを保存"]
    WritePID --> WorkingDir["HOMEディレクトリへ移動"]
    WorkingDir --> Launch["mybox serveを子プロセスとして起動"]
    Launch --> Wait["子プロセスの終了を待つ"]
    Wait --> ChildExited["終了をログに記録"]
    ChildExited --> Delay["1秒待つ"]
    Delay --> Launch

    Traps -. TERM・INT・HUP .-> Cleanup["cleanupを実行"]
    Wait -. 監視役への終了シグナル .-> Cleanup
    Cleanup --> ChildRunning{"子プロセスがまだ動いているか"}
    ChildRunning -->|はい| TerminateChild["子へTERMを送る"]
    TerminateChild --> GracefulExit{"約15秒以内に終了したか"}
    GracefulExit -->|いいえ| KillChild["子へKILLを送る"]
    GracefulExit -->|はい| RemovePID
    KillChild --> RemovePID["PIDファイルが自分のPIDなら削除"]
    ChildRunning -->|いいえ| RemovePID
    RemovePID --> Exit(["監視プロセス終了"])
```

監視役は起動時にバイナリの実行可否を確認し、自分のPIDをファイルへ保存します。その後、起動元のカレントディレクトリにかかわらず `$HOME` へ移動してから `mybox serve` を起動します。mybox本体はこの作業ディレクトリを引き継ぎます。mybox本体が終了すると、終了コードにかかわらずログを出し、1秒後に再起動します。

HOMEを基準にすることで、相対パスの入力補完が起動時の場所ではなくユーザーのホームディレクトリを基準に動きます。mybox自身の既定プロジェクトは引き続きmyboxの設定から選ばれ、カレントディレクトリでは決まりません。

停止操作では管理処理が監視役へ終了シグナルを送り、監視役のcleanupが子プロセスへTERMを送ります。子が約15秒以内に終了しなければKILLを送り、監視役自身のPIDファイルを削除します。`SIGKILL` ではシグナル処理やcleanupは実行されません。

## `status` と `logs` の確認対象

| コマンド | 確認するもの |
| --- | --- |
| `status` | PIDファイルに記録されたプロセスが存在し、コマンド行が該当portの監視プロセスと一致するか。監視役を確認し、HTTP応答や子プロセスの応答までは確認しません。 |
| `logs` | 対象portのログファイルがあれば、末尾100行から追従します。 |

このスクリプトはmybox本体のプロセス終了を監視します。プロセスが残ったまま応答しない状態を検出するヘルスチェックはありません。また、監視役自体が強制終了した場合に、さらに外側から起動し直す仕組みもこのスクリプトにはありません。
