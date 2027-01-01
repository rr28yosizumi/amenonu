# Amenonu Cube 1.0 の表示と再生

[合成データのデモ](http://127.0.0.1:5173/apps/cube/)は `sdk/` で `pnpm dev` を実行して開く。地図データは取得しない。8 時間分の正方形格子を再生し、高度帯を切り替えたり、セルを選んで値を確認したりできる。[ソース](../apps/cube/main.ts) ｜ [Cube 仕様と CLI](../../spec/cube/README.md)

## 軽量昼光と同時に再生する

[街の光と人の流れ](http://127.0.0.1:5173/apps/cube-daylight/)（[ソース](../apps/cube-daylight/main.ts)）では、東京の夏至の 05:00 から 21:00 手前までを日本時間で繰り返す。開発サーバーのポートが異なる場合は、起動時に表示された URL の末尾に `apps/cube-daylight/` を付ける。

「再生」で実時間 1 秒につき 30 分進む。スライダーや朝・昼・夕・夜のボタンで指定した時刻に停止する。建物の光は 1 分ごとに更新し、日没後は環境光だけになる。区画の色と高さは 15 分ごとの通行量を表す。建物と通行量は合成データで、PLATEAU の取得は不要。

デモはローカルの建物に SDK 内部の軽量昼光マテリアルを適用する。全国 PLATEAU を使うアプリでは、[軽量昼光](api.md#軽量昼光の日時)を有効にした地図と Cube レイヤーに、同じ `MapTimeline` の時刻を渡す。再生でもシークでも、描画前に次の処理を呼ぶ。

```ts
function syncTime() {
  map.setBuildingSun({ time: new Date(clock.timeMs).toISOString() })
  layer.setTime(clock)
}
```

ブラウザー回帰テストは `sdk/` で `node tests/cube-daylight.mjs` を実行する。必要に応じて `CHROMIUM_EXECUTABLE` に Chromium の実行ファイルを指定する。

## 読み込み

`amenonu/grid` と `amenonu` から `parseSpatialCube` と `createCubeLayer` を使用できる。次の例では、既存の MapEngine と MapObject に [CLI の出力例](../../spec/cube/examples/cube.json) を JSON として読み込んだ `documentData` を渡す。

```ts
import { parseSpatialCube, createCubeLayer } from "amenonu/grid"
import { MapTimeline } from "amenonu/timeline"

const cube = parseSpatialCube(documentData)
const layer = createCubeLayer(engine, "samples", cube, {
  colors: ["#a6dbd5", "#168e94", "#504493"],
  missingColor: "#89969c",
  opacity: 0.85,
})
const binding = layer.addTo(map, cell => {
  console.log(cell.id, cell.value, cell.baseM, cell.topM, cube.vertical?.reference)
})
layer.setTimeIndex(0)
layer.setZIndex(1)
binding.select("8a2f5a32d95ffff@1") // 値 0
binding.select(null)
layer.setZIndex(null) // 全高度
layer.setOpacity(1)
layer.setScale({ colors: ["#ffe8a0", "#fb824a", "#9a2240"] })

const { startMs, endMs } = cube.time!
const clock = new MapTimeline(startMs, endMs)
clock.rate = 600
clock.loop = true
clock.play()

// ホストの描画ループで engine.update の前に呼ぶ
function advance(elapsedMs: number) {
  clock.advance(elapsedMs)
  layer.setTime(clock) // layer.setTime(clock.timeMs) も可
}

// 終了時はホストからの advance 呼び出しを止める
function dispose() {
  clock.pause()
  layer.dispose()
}
```

- `cube.timeIndexAt(ms)` は UTC の Unix ミリ秒を、開始を含み終了を含まない区間に対応させる。期間外では -1 となり、`layer.setTime` は表示を空にする。末尾で停止する場合も終了時刻は期間外。時間軸のない Cube はインデックス 0 を使い、対象期間だけがある場合はその期間で判定する。
- `timeIndex` と `zIndex` は 0 始まり。初期値は時刻 0、全高度（null）。生成時のオプションでも指定できる。`cube.timeCount` と `cube.zCount` は未使用の軸では 1。`cube.band(zIndex)` は最終帯を上限で切り詰める。
- `cube.slice(t, z)[id]` は値 0、全件欠損の null、観測なしの undefined を区別する。`cube.frame(t, z)` は観測のあるセルだけを返す。色は全期間・全高度の数値の最小値と最大値で固定し、欠損は別色にする。配色は 1〜12 色の `#rrggbb`。時間のみの場合、正の値を全体の最大値に比例させて `maxHeightM`（既定 100 m）まで押し出す。
- `layer.ids()` は表示中のキー（水平 ID と高度インデックスを @ で連結）を返す。`layer.properties(key)` で時刻、値、高度、色を取得できる。`binding.unbind()` はその地図への表示と選択通知を解除する。`layer.dispose()` は全地図から解除する。

## 検証と表示上の制限

版、未知の項目、格子と ID、重複キー、指標値、軸とインデックスを検査する。全期間のレコードが 65,536 件、異なる水平 ID が 4,096 件、正方形の rings が 31 を超える場合はエラーになる。Grid と同じ描画可能範囲を使う。全体をメモリに読み、水平形状は時刻間で共有するため、返されたリングは変更しない。

高度は表示面からのメートル単位のオフセットとして描画する。高さ基準の変換は行わない。表示に必要な基準名は `cube.vertical?.reference` で取得する。負の高度は地表に隠れる場合がある。QGIS ビューアも同じ検証、時刻判定、高度帯、形状、色分けを使い、再生操作と QGIS の時間コントローラーへの追従はビューアが担当する。
