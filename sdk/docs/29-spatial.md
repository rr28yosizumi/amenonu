# Amenonu Spatialとの連携

Amenonu SpatialのGrid 1.0は、1つの格子に対する1つの統計指標を表すJSON形式。仕様の正本は[Grid仕様](../../spec/grid/README.md)と[JSON Schema](../../spec/grid-v1.schema.json)。このSDKには[サンプル](../../tests/fixtures/spatial-v1/)と、検証しながら表示用の入力に変換する `parseSpatialGrid` を含める。RustはSDKの実行に不要。

## 利用例

入力はJSONをパースしたオブジェクト。SDKでの読み込み例を示す。デモの「JSON入力」欄は従来のセルIDと数値の対応表用。

```ts
import { parseSpatialGrid, analyzeGrid, type GeoItem } from "amenonu";

const { spec, values, metric, time } = parseSpatialGrid(JSON.parse(text));
const result = analyzeGrid(spec, values, {
  unit: metric.unit,
  maxHeightM: 100
});
const layer = engine.createGeoLayer(
  "visits", result.items, (items: GeoItem[]) => items
);
layer.addTo(map);
console.log(metric.name, metric.aggregation, time, result.legend);
// 利用後に layer.dispose() を呼ぶ。
```

[複数レイヤーを比較する場合](28-grid-stack.md)は layer.addTo の代わりに stack.add(layer) を使う。

- schemaVersion は文字列 1.0、crs は OGC:CRS84、座標は経度・緯度順。time は省略可能で、UTCのUnixミリ秒による開始を含み終了を含まない期間。
- 正方形は center、size、rings を保持して全区画を復元する。未掲載のセルは欠損。JISとH3は指定されたIDのみを表示する。ゼロと null を区別する。
- XR向けの上限は1,024件、正方形は15周まで。超過は SPATIAL_XR_LIMIT。H3の極域など地図の投影範囲を超える頂点は analyzeGrid でエラーになる。
- 不明な版や項目、重複したセルID、区画サイズや解像度と合わないID、不正な時刻や値は例外になる。

## 再現テスト

`pnpm test` は保存したサンプルでSDK単体を確認する。SDKのビルド後に `pnpm run test:spatial-interop` でRust CLIの実出力をSDKへ渡して照合する。別の場所に置く場合はSDKビルド後に `node ../tests/integration/spatial-interop.mjs /path/to/amenonu-spatial` を実行する。サンプル間の差異も検出する。
