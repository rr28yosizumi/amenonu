# 地理データを持ち込む · SDK 0.35

[API一覧](api.md) ｜ [実機試験票](input-devices.md) ｜ [DM試料](dm.md)

## QGISを使わず2層を確認する

1. sdk で `pnpm install --frozen-lockfile`、`pnpm dev`。表示されたURLの `/apps/import/` を開く。WebGL 2が必要。配布時は `pnpm build:hello` の出力全体を配信する。
2. 「合成データを2層追加」を押す。図郭・等高線・注記と標高点などの2層が重なる。地物を指すか一覧で選び、P01 と P02 の元の高さ 5 と 55、U01 の欠測と未知分類を比較する。標高の補正は未指定なので地表に重なる。
3. 自分の GeoJSON と CSV は1件ずつファイルまたは公開HTTP(S) URLで追加。拡張子で判別し、UTF-8で各8 MiBまで。CSV の列名を例の `lon,lat,z,id` に合わせる。高さがない場合は `lon,lat`。引用符内の改行・カンマ・二重引用符に対応する。属性は文字列。必須列・重複ヘッダー・欠測XYを確認する。小規模データの確認用で、検査と描画はそれぞれ全件を変換する。
4. PMTiles v3 の MVT を選び、アーカイブ内のレイヤー名を入力。これは背景地図の差し替えで、属性一覧は追加したGeoJSON・CSVが対象。ヘッダー検査はタイル内容、レイヤー名や全域の正常性を保証しない。配信時に地図の利用条件に合わせた出典を表示する。サンプルは外部へファイルを送信しない。指定URLにはブラウザーが接続する。

## 検査から選択まで

```ts
import { inspectSource, csvPoints } from "amenonu/input"
import { createGeoLayer } from "amenonu/geo"

const data = csvPoints("lon,lat,z,id\n139,35,5,A\n139,35,55,B",
  {x:"lon", y:"lat", z:"z", id:"id"})
const options = {sourceCRS:4326, axisOrder:"xy",
  zMode:"preserve", verticalDatum:"ellipsoid", heightUnit:"m"} as const
const report = inspectSource(data, {...options,
  horizontalUnit:"degrees", expectedBounds:[138,34,140,36]})
if (!report.ok || !report.verticalResolved) throw Error(JSON.stringify(report.issues))
const layer = createGeoLayer(app.engine, "survey", data, options)
layer.addTo(app.maps[0])
app.engine.attachUI().forMap(app.maps[0]).on("activate", ({target}) => {
  if ("source" in target && target.source === layer.id)
    console.log(layer.origin(target.id), layer.properties(target.id))
})
```

- `ok` は表示可能か、`verticalResolved` は保持モードで欠測なく表示用の高さを決定できたかを示す。精度保証には基準点による別の検証が必要。水平範囲は西、南、東、北の順で変換後の度。日付変更線をまたぐ範囲は分けて検査する。軸の推測は提案のみ。経度緯度が両順とも有効なときは既知範囲を与える。未宣言は EPSG:4326。日本の平面直角座標は[系番号とXY順](30-tiles.md)を確認。epoch と correctionModel は記録用で元期補正は実行しない。
- 既定の zMode は ignore。2次元の互換表示を維持し、Zのある頂点数を Z_IGNORED で返す。reject は有効なZで Z_REJECTED。preserve は元単位 m/ft と頂点順、閉点を含む環ごとの長さを origin.z に保持する。2次元または noDataZ に一致した値は null。欠測がある成分は全体を地表表示する。null や数値以外の座標は不正。精密表示では検査失敗と警告を区別する。
- ellipsoid は楕円体高、surface は地表からの相対値。orthometric（標高）と local（局所高）は `toEllipsoidOffsetM` を明示した場合のみ m 換算後に加算。unknown や補正未設定では VERTICAL_UNRESOLVED を返し地表表示する。定数補正は適用可能な狭域に限る。ジオイド・元期・測地成果の変換は別途行う。描画時は地図の高さ原点もそろえる。
- 複合地物は成分ごとに展開する。元IDは origin.id、配列の添字列は origin.part。内部キーの文字列を分解しない。IDなしは0始まりの行番号で generated が true。数値と同じ表記の文字列IDは重複扱い。永続参照にはデータセットID、元IDと成分列を保存する。属性は元のまま。null形状は除外し件数を返す。
- 独自アダプターは正規化した座標と必要に応じて origin を返す。点、折れ線、ポリゴンは同じ[索引条件](31-geo-performance.md)。非対応形状が混ざり索引が要求された場合は全件表示に戻し、layer.warnings.TILING_UNSUPPORTED に非対応数を返す。getTile の幾何は2D。Zは元の地物を参照する。独自関数はメインスレッドで実行。

## PMTilesの切り分け

```ts
import { inspectPMTiles } from "amenonu/input"
const source = "roads" // MapLibre style.sources のキー
const check = await inspectPMTiles(archive, {style, source})
if (!check.ok) throw Error(JSON.stringify(check.issues))
// createMapScene に source: { style, archive, source, attribution } を渡す
```

既定の openmaptiles がなく roads のみなら STYLE_SOURCE と候補を返す。source-layer はタイル内部の名前で別指定。既定は先頭127バイトのみ要求し、206 を確認する。200 では応答を中止する。プロキシで Range を保持し、Content-Range を公開する。401/403 は閲覧権限・期限、通信失敗はURL・CORS・HTTPSを確認。ブラウザーで通信障害とCORS拒否を確実に区別することはできない。持ち込み画面は metadata: true で追加の範囲を取得し、レイヤー候補と出典を表示する。メタデータは非圧縮または gzip、取得1 MiB・展開後4 MiBまで。署名URLをログや試験票に残さない。
