# Amenonu 0.12.0　地図上のUI

[複数配置](http://127.0.0.1:5173/?multi&ui) ｜ [両眼で交差表示](http://127.0.0.1:5173/?multi&ui&cross&stereo=2048) ｜ [公開型](../src/ui/types.ts) ｜ [使用例](xr-ui-example.ts) ｜ [サンプル実装](../apps/explorer/annotations.ts)

![東京駅のピンから開いた詳細と、同じ経路を別のスタイルで表示した地図](ui-live.jpg)

## 試す

1. 開発サーバーを `pnpm dev` で起動し、複数配置を開く。地図ごとに表示地点を選べる。同じ都市にすると経路データを共有する。表示は操作説明用の架空の経路で、道路に沿う経路探索や道案内は行わない。
2. 番号付きピンを選び、カードの「経路を強調」を押す。白い点をドラッグすると折れ線を編集できる。ピンを直接動かしても対応する頂点が動く。「進捗を変更」は同じ都市の全地図に反映される。経路を直接押すと押した区間までの概算距離を確認できる。
3. 「地点一覧・経路の操作」を開くと、TabとEnterで操作できる。一覧内でEscを押すとカードを閉じる。Alt＋マウス移動とホイールで指先の位置と高さを模擬できる。近接では接触で決定し、ドラッグ編集にはレイかポインターを使う。
4. 「ピンと経路」で全地図の表示を切り替える。従来の計測用URLで `cross` または `bench` がある場合は初期状態でオフ。そこに `ui` を加えるとオンで開始する。

## SDK

```ts
import { attachMapUI } from "amenonu"

const ui = attachMapUI(maps, { accessibleRoot: document.getElementById("places") ?? undefined })
const trip = ui.collection("trip", [
  { kind: "pin", id: "start", at: [139.7671, 35.6812], label: "東京駅", icon: "1", draggable: true },
  { kind: "polyline", id: "walk", label: "散策例", arrows: true,
    path: [[139.7671, 35.6812], [139.7655, 35.6813]], progress: 0.25 }
])
const view = ui.forMap(table, { mode: "table", labelLimit: 8 })
const binding = view.bind(trip, { pin: { color: "#085bc8" } })
view.on("activate", ({ target }) => {
  if ("panel" in target) {
    if (target.action === "route") view.select({ source: "trip", id: "walk" })
    return
  }
  view.message({ id: "info", anchor: target, title: trip.get(target.id)!.label,
    body: "経路の表示例", actions: [{ id: "route", label: "経路を強調" }] })
})
view.on("edit", ({ next, baseRevision }) => trip.commit({ put: [next] }, baseRevision))
```

- `maps` は createXRMapEngine の戻り値、`table` は maps.place の戻り値。通常どおり maps.update を render の前に呼ぶ。エンジンごとにUIサービスは1個。初回の attachMapUI で文字記号の辞書 icons と任意の読み上げ用コンテナ accessibleRoot を指定できる。DOMは textContent を使用する。ピンの icon は辞書のキーか3文字以内の記号。外部画像取得は行わない。
- 座標は経度・緯度の順。高さは surface の offsetM、ellipsoid の heightM、ピンでは roof の buildingId と ifMissing を指定できる。屋根はアンカーの直上で表示中の建物の gml_id を照合する。IDが得られない場合は surface または hide に従う。DEM読込中の高さは仮値。経路の進捗は0〜1、破線の dash は描画長と空白長の順でメートル指定。距離は球面上の概算で、標高差は含まない。
- 同一の collection を複数の view に bind する。選択、カード、スタイル、仮編集は地図ごとに独立する。binding.setStyle で表示を変更し、binding.unbind でその地図から外す。commit は同一バッチ内の重複ID、不正な座標、版不一致を反映前に拒否する。編集の確定はホストが行う。例ではピンと線は独立している。サンプルアプリでは両方を1回の commit で更新する。
- 操作は maps.pointerDown / pointerMove / pointerUp、maps.contact、maps.bindXR(controller, hand) に統合した。手とレイを対応付ける場合は同じインデックスの hand を渡す。UIが対象の場合は戻り値の MapHit.ui で判別できる。詳細は view.on の activate、focus、blur、edit、cancel、dismiss、error で受け取る。追跡喪失時は maps.cancelInput(id) を呼ぶ。音声や視線確定はアプリで認識し view.activate に渡す。自動で視線決定は行わない。
- 同じIDの message は更新扱い。未固定カードは地図に1枚。固定は pinned で指定する。本文は36文字ごとに右上のページ番号で切り替える。アクションは最大3個で、close と nextPage は予約ID。カードはピン、経路、座標に結び付けられる。地図の不透明度が0になると描画と操作を停止する。
- 地図削除で view を破棄する。trip.dispose で全ビューからデータを外せる。ui.dispose は地図とレンダラーを残す。各 dispose は複数回呼べる。

## 描画と負荷

ピンはインスタンス描画し、記号と短いラベルをエンジン内で共有する。アトラス1ページは32枠、1024×512のRGBA8で約2 MiB。空のページは解放される。詳細カードは768×384の個別テクスチャ。左右眼の共通姿勢で配置し、候補矩形の両眼への投影を検査する。地図と一緒に合成するピン・経路の範囲を含めて半透明合成領域を広げる。盤外へ出るカードは別に描画する。

大量のピンでは同じグループに `cluster: "poi"` を指定すると、表示範囲、視距離と地図上の格子で集約する。代表ピンの activate で members に全IDが入る。選択ピンと屋根指定は集約しない。密集点を全件表示する必要がある場合は未指定のまま使う。集約時の一覧や拡大操作はホストが決める。大規模なデータでは全件分のDOMボタンを生成する accessibleRoot の代わりに、検索・ページ分割した独自の一覧を推奨する。

## 測定

`pnpm build` の後に `pnpm test:ui` と `pnpm bench:ui` を実行する。[全30条件の測定値](ui-benchmark.jsonl)はローカルのヘッドレスChrome、1440×930、同一地点、静止視点、地形・建物なし、各90フレームでの単回測定。CPUは更新と描画発行、GPUはWebGLタイマークエリ。個別のp95の差には測定のばらつきを含む。UIなしと番号付きピン3件・経路1本を各地図に表示した場合を比較した。カードは閉じた状態。

|地図2枚・片眼|CPU p95 ms オフ→オン|GPU p95 ms オフ→オン|描画呼び出し オフ→オン|
|---|---:|---:|---:|
|1024²|0.7 → 1.1|0.62 → 0.60|10 → 38|
|1536²|0.6 → 1.0|1.43 → 1.46|10 → 38|
|2048²|0.5 → 0.9|2.39 → 2.41|10 → 38|

次は通常表示で1万件のピンと1万頂点の折れ線を各地図に表示した結果。ラベルとDOM一覧を無効にし、同じデータの全件表示と集約を比較した。初回はデータ作成と最初の更新までのCPU時間で、GPU転送完了は含まない。選択は中心への押下と取消25回のp95。

|地図数|初回 ms 全件→集約|GPU p95 ms 全件→集約|選択 ms 全件→集約|fps 全件→集約|
|---|---:|---:|---:|---:|
|1|33.5 → 32.4|7.02 → 0.83|0.2 → 0.1|60 → 60|
|2|65.8 → 36.7|8.93 → 0.77|0.4 → 0.2|60 → 60|
|4|85.6 → 20.9|19.46 → 1.14|0.8 → 0.3|60 → 60|
|8|133.5 → 31.8|63.56 → 0.84|1.1 → 0.4|34 → 60|

実機の頭部移動、手指追跡精度、実空間の遮蔽、長時間の発熱は未評価。候補に空きがないカードは重なることがある。交差する半透明面の背後にあるカードの透過順も完全には保証しない。屋根は模擬メッシュのテストで確認し、全国の建物IDやLOD間の対応は未検証。ARアンカーの取得、実空間の深度、現在地、範囲ポリゴン、計測ツールは本版の対象外。
