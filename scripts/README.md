# `scripts/`

リポジトリ全体から実行する運用補助スクリプトを置きます。myboxの再インストールとバックグラウンド起動管理、myjira・myconfluence・myslackの起動管理、myntfyのtopic確認を扱います。

mybox関連の運用スクリプト名は `mybox-` で始めます。

myboxの起動スクリプト名の末尾は待ち受けポートを表します。通常は `1111` をプライマリとして使い、`1112` は障害時にプライマリを復旧するためのセカンダリとして利用できます。セカンダリの起動は必須ではありません。`start` と `restart` は `nohup` で独立した管理プロセスに渡してから現在のmyboxを停止するため、同じmyboxのWeb UIターミナルから実行しても端末切断後に処理を続けます。mybox終了後は監視プロセスが1秒後に再起動します。PIDとログは `${XDG_STATE_HOME:-$HOME/.local/state}/myaitoolbox/mybox/` に保存します。

`mybox-manage.sh` は `1111` または `1112` と、`start`・`restart`・`stop`・`status`・`logs` を受け付けます。起動スクリプトは `restart` を実行します。`start` / `restart` の完了確認とログ表示には `status` / `logs` を使います。

管理処理と常駐監視処理の分岐、再起動ループの詳細は [`mybox-manage.md`](./mybox-manage.md) を参照してください。

`myntfy-show-topic.sh`は、myboxでこのリポジトリを開いているときに実行し、保存済みのntfy topicを確認するためのスクリプトです。

`manage-local-apps.sh`は、myjira・myconfluence・myslackのSQLiteデータベースを `${XDG_DATA_HOME:-$HOME/.local/share}/myaitoolbox/data/<app>/<app>.db` に保存します。DBファイルはリポジトリ外に置かれ、サービスの停止・再起動後も保持されます。

## Index

| パス | 役割 |
| --- | --- |
| [`manage-local-apps.sh`](./manage-local-apps.sh) | myjira・myconfluence・myslackをsystemd user serviceで管理。 |
| [`mybox-manage.sh`](./mybox-manage.sh) | 1111/1112番のmyboxをnohupで起動・停止・確認する共通ヘルパー。 |
| [`mybox-manage.md`](./mybox-manage.md) | `mybox-manage.sh`の管理フローと監視プロセスの再起動ループを解説。 |
| [`mybox-reinstall.sh`](./mybox-reinstall.sh) | `git pull`、Web UIビルド、mybox再インストール。 |
| [`mybox-start-or-restart-1111.sh`](./mybox-start-or-restart-1111.sh) | 1111番ポートのプライマリmyboxを起動・再起動。 |
| [`mybox-start-or-restart-1112.sh`](./mybox-start-or-restart-1112.sh) | 1112番ポートのセカンダリmyboxを起動・再起動。 |
| [`myntfy-show-topic.sh`](./myntfy-show-topic.sh) | 保存済みのmyntfy topicを表示。 |
| [`README.md`](./README.md) | scriptsの構成と使い方。本文書。 |
