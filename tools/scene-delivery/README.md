# Amenonu Scene の版管理と配信

QGISの[「HTTPS掲載用」出力](../../qgis/SCENE.md)から版別の静的ファイルと最新の版を指すJSONを作る。安定版 Rust、Cargo を使用する。公開済みの静的ファイルは単独で配信できる。認証と共同作業を利用する場合は `serve-private` を稼働させる。

## ローカル確認

リポジトリのルートで次を実行する。例の city は書き出したシーンIDに置き換える。出力先はScene公開専用の空のディレクトリから始める。

```sh
cd tools/scene-delivery
cargo build --release --locked
target/release/amenonu-delivery --help
target/release/amenonu-delivery publish /path/to/city-r1 ./public
target/release/amenonu-delivery serve ./public 8090
```

`http://127.0.0.1:8090/city.json` は最新の版、scene.jsonと資産のSHA-256を返す。版別のURLは `/city-r1/scene.json`。サーバーはローカルの確認用で、読み取り専用のGETだけに応答する。QGISプロジェクト、原本、報告書は公開用ディレクトリに置かない。サーバーとアプリを別ポートに置くとクロスオリジンになるため、ブラウザーでの試験には下記の同一オリジン構成か自動試験を使う。

## 公開地図のHMDへの配布

1. QGISで配布権を確認した範囲をHTTPS掲載用に書き出す。公開ディレクトリと同じファイルシステム上で `publish` を実行する。マニフェストの対象ファイルだけをコピーする。マニフェスト上限4 MiB、合計64 MiB。大きな地域は事前に分割する。
2. `sdk/build-hello/` の内容を専用の静的HTTPSサイトに配置する。同じサイトの `/maps/` に上で作った public の中身を置く。最初に版別のフォルダーを転送し、最後に city.json を置換する。リバースプロキシなら下の例でRustのローカルポートに接続できる。開発用のQGISライブ同期ポートは外部に転送しない。
3. ヘッドセットで `/apps/ar/` を開き「配信・オフライン」に `https://配信先/maps/city.json` を入力する。「最新版を取得」で表示を確認する。「同梱 ZIP を保存」で持ち出し用パッケージを取得できる。
4. 修正した資産とシーンの版を上げ、同じIDで再度公開する。公開処理は同じIDで同時実行しない。既存版や降順は拒否される。以前の内容に戻すときも新しい版番号を使用する。city.json はキャッシュさせず、版別ファイルだけ長期キャッシュ可能。更新は利用者の取得操作またはアプリの load 呼び出しで行う。
5. 実機で「アプリをオフライン保存」の完了後、通信を切り、同じURLで再起動して「保存版を開く」。保存先はブラウザーのCache Storage。容量不足やサイトデータの削除に備えてZIPも保管する。

既存のHTTPS用 nginx server ブロックへ追加する構成例。

```nginx
location /maps/ {
    proxy_pass http://127.0.0.1:8090/;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
}
```

上の構成は匿名閲覧用。TLS証明書は配信先で用意する。ハッシュは破損や版の混在を検出するために使う。配信元の確認には信頼できるHTTPSを使う。

## SDK

```ts
import { createSceneChannel } from "amenonu/delivery";

const channel = createSceneChannel("/maps/city.json", await caches.open("city-v1"));
const release = await channel.load();
const view = await release.scene.mount(map, { preset: "overview" });
console.log(release.revision, release.downloaded, release.reused);
const zip = release.packageZip();
view.dispose();
release.scene.dispose();
const saved = await channel.load({ offline: true });
```

Cache を省略すると永続化しない。参照先URLに認証情報、クエリやフラグメントは指定できない。取得対象は選んだシーンの全資産で、同じハッシュのものは再利用する。ZIPにするためSDK内では同梱形式に変換する。全ファイルの検証とデコードが終わるまで保存版の参照は切り替えない。通信失敗後は明示的に保存版を開く。以前の資産が不要になったらアプリ専用キャッシュを削除できる。サーバーの古い版も運用側が保持期間を決める。

## 再現試験

```sh
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
cd ../../sdk
pnpm test
pnpm build:hello
pnpm test:browser delivery
```

Chromeとローカルポートを使用する。QGISの書き出し関数で合成データを作成し、2版を公開。Rustからの取得、地物の不透明度、ZIPの再検査、通信切断後の再読み込みを確認する。単体試験では破損資産、版の逆行、差分取得を検査する。

## 非公開地図・共同作業の運用（0.34）

運用者が配信ホストのCLIで発行する。地図置き場と権限・作図の保存先を静的サイトの外に分け、同じ保存先を複数プロセスから更新しない。次は都市ラボのルームだけでも起動できる例。

```sh
cd tools/scene-delivery
cargo build --release --locked
bin=target/release/amenonu-delivery
umask 077
mkdir -p private-maps vault
"$bin" grant vault city aki presenter 3600
"$bin" grant vault city kei editor 3600
"$bin" grant vault city nao reader 3600
"$bin" serve-private private-maps 8090 vault
```

各行の出力は本人だけに安全に渡す。コマンドのログに残さない。Scene ID と利用者名は英小文字で始め、英小文字・数字・ハイフン・アンダースコアで64文字以内。有効期間は秒で1〜31536000。保存するのはダイジェスト・期限・役割。同じ組の再発行で旧キーを無効化する。別端末のシェルから `target/release/amenonu-delivery revoke vault city kei` で次の要求から拒否する。期限切れと失効は401、権限不足は403、版競合は409。既に受信したデータを遠隔消去する機能はない。

| 役割 | 地図取得、入室、位置共有 | 作図・削除・分析条件 | 発表者視点の更新 |
| --- | --- | --- | --- |
| reader | 可 | — | — |
| editor | 可 | 可 | — |
| presenter | 可 | 可 | 可 |

HTTPSサイトで上の匿名用設定を次に置き換える。Rustの待受はループバックに限定。認証ヘッダーを記録せず、別経路から地図ファイルを直接取得できない構成にする。

```nginx
location /maps/ {
    proxy_pass http://127.0.0.1:8090/;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Cookie "";
    proxy_cache off;
    client_max_body_size 64k;
}
```

- 単体は `publish /path/to/city-r1 private-maps`、[広域](../../sdk/docs/wide.md)は `publish-wide /path/to/city-r1-wide private-maps` を上のバイナリで実行する。IDごとに発行する。広域サンプルZIPは展開先をそのまま private-maps に使い、IDを `terrain-test` にする。
- アプリ側で配信先を確認し、`/apps/ar/` または `/apps/wide/` でURLとキーを別々に入力する。SDK例は `createSceneChannel("/maps/city.json", undefined, { token })`。認証付き取得では永続キャッシュ、オフライン取得、再配布ZIPを無効化。URL、Scene、QGISプロジェクトへキーを書かない。
- [都市ラボ](../../sdk/docs/city-lab.md)は `POST /maps/rooms/city` を利用。Sceneごとに1室で版をまたいで作図を保持するため、用途や参加者の境界が変わる場合はIDを分ける。作図・分析条件・表示状態はvaultの.roomに残る。位置はメモリ内で約10秒で期限切れ。要求64 KiB、状態1 MiB以内。vaultの保管期限とバックアップは運用者が決める。
- 検証はSDKで `pnpm test:browser wide` と `pnpm test:browser collaboration`。運用先でもキーなし、別ID、期限切れ、失効後の未取得区画が401になることを確認する。
