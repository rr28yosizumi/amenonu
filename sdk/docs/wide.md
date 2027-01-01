# QGIS の広域地図を SDK で開く

[広域アプリ](../apps/wide/) は [広域インデックス](../../spec/scene/wide.md) から表示対象の区画だけを読み込む。地図ごとに 1 区画を表示する。全景から最大 8×8 の詳細段階に切り替えて、遠隔地の地形、背景、地物を机上で見比べる用途に向く。隣接区画を連続した地表として同時に並べる機能や、現在位置を使った自動追跡はこの画面には含まない。

## 配信とアプリ

1. QGIS で公開する地図の ID、版、背景・DEM、区画数、表示する原形地物を指定し、広域用のフォルダーを書き出す。公開許可と書き出し結果を確認する。ここでは ID を city、版を 1 とする。
2. [配信ツール](../../tools/scene-delivery/README.md) で公開する。通常の Scene とは公開コマンドが異なる。生成される版付きフォルダーと city.json を HTTPS サイトの /maps/ に配置する。非公開配信ではサーバー側の認証を親と子の両方に適用し、静的ファイルへの直接アクセス経路を残さない。
3. sdk で `pnpm build:hello` を実行し、build-hello の内容を同じサイトへ配置する。PC または HMD のブラウザーで `/apps/wide/` を開き、`/maps/city.json` を入力する。非公開地図は配信先を確かめてから閲覧用トークンを入力し、「地図を開く」を押す。
4. 「拡大」「縮小」で詳細段階を切り替える。番号は北西から東向きに並ぶ。番号を押して移動し、地図をドラッグして斜面を確認する。中央の標高は強調前の値。「閉じる」で表示を解除し、保持していた地図とトークンへの参照を解放する。

```sh
cd tools/scene-delivery
cargo build --release --locked
target/release/amenonu-delivery publish-wide /path/to/city-r1-wide ./public
```

## SDK への組み込み

[Scene の例](scene-loader.md) と同様に固定の MapObject を用意する。広域版の初回は全景、2 回目は指定した地点の区画を表示する。呼び出し時の center は区画の選択に使う。模型の中心は区画の中心にそろう。

```ts
import { openWideScene, wideCenter } from "amenonu/delivery";

const wide = await openWideScene("/maps/city.json");
await wide.show(map, { preset: "overview" });
const focus = wideCenter(wide.overview);
const view = await wide.show(map, {
  center: focus,
  zoom: wide.overview.zoom + 1,
  preset: "overview",
});
console.log(
  view.tile.id,
  view.elevation(focus),
  view.downloaded,
  view.handle.credits,
);
wide.dispose();
```

- `select({center,zoom})` は通信せず 1 区画を選ぶ。zoom が詳細段階の中間の場合は細かい方を優先する。全域外の座標はエラー。`tilesFor(bounds,zoom)` は領域と重なる区画を返す。bounds は [南西, 北東]、各点は [経度, 緯度]。
- `show(map, options)` は [通常の mount](scene-loader.md) と同じプリセットや端末機能を指定できる。新しい要求が同じ地図の処理中の要求を取り消す。失敗しても以前の表示は維持される。アプリ例では、認証失効が次の区画取得で判明した場合は表示を閉じる。サーバーの失効操作が端末に取得済みのデータを消去することはない。
- `wide.loadTile(wide.select({center,zoom}), signal)` で子を個別に取得できる。この場合は呼び出し元で `result.scene.dispose()` を実行する。`show` で載せたものは `wide.release(map)` で個別解除、`wide.dispose()` で一括解除する。
- 最新版は `openWideScene` を呼び直して取得する。開いた後は親の版に固定し、異なる版、範囲、中心、zoom の子は拒否する。`downloaded` と `reused` は設定と資産のバイト数を示し、インデックスは含まない。
- 認証付きの場合は `openWideScene(url, {token})` とし、URL や地図定義には記録しない。認証付きのキャッシュ、オフライン読み込み、ZIP 書き出しは無効。公開地図を持ち出す場合のみ Cache を渡し、必要な段と範囲を事前に取得する。

```ts
const cache = await caches.open("public-wide-city");
const online = await openWideScene("/maps/city.json", { cache });
await online.prefetch(online.index.bounds, online.overview.zoom);
await online.prefetch(online.index.bounds, online.overview.zoom + 1);
online.dispose();

const saved = await openWideScene("/maps/city.json", { cache, offline: true });
await saved.show(map, { preset: "overview" });
```

事前取得は区画を順に読み、検査済みのデータを保存する。未保存・欠損時に自動でオンラインへ切り替えない。アプリ本体のオフライン配布と保存容量の管理はホストが行う。

## 試験

sdk で `pnpm test`、`pnpm build:hello`、`pnpm test:browser wide`。ブラウザー試験は QGIS 書き出し関数の合成地形を Rust で公開し、ローカルの Chrome で未認証時の拒否、全景 144 m、南東 4,144 m、北西 1,144 m、失効後の拒否を確認する。実際の XR 入力は次の手順で確認する。

1. 信頼済み HTTPS の配信先を HMD で開く。PC と中央標高と選択番号を比較する。非公開地図では権限のない利用者で地図が開かないことも確かめる。
2. 「VR 卓上で見る」を操作して開始する。QGIS の model プリセットに保存した机上幅・方位・強調倍率、左右の目の地形と地物の位置、ヘッドアップ表示の出典を照合する。
3. 右スティックを上へ倒して拡大し、中立に戻す。左スティックで隣接区画へ移動する。端の区画から外へ移動しないことと、長押しで何区画も飛び越さないことを確認する。右スティックを下へ倒すと広い段階に戻る。
4. 低速回線や切断を試す。取得中に旧表示が消えないこと、失敗が表示されること、復帰後に再度切り替えられることを確認する。権限を失効させ、次の要求が拒否されることも確認する。
5. 端末のメニューで終了する。通常表示に戻ってから再度開き、前の視点やコントローラー入力を引き継がないことを確認する。機種・ブラウザー・配信版・区画番号・エラー・所要時間を記録する。
