# Amenonu Spatial 0.8.0 時空間集計とVoxel

固定時間幅、固定高度幅、または両方で点を分類し、観測のあった組だけを集計する。水平面は正方形・標準地域メッシュ・H3。高さ方向に積み重ねた各柱をVoxelとして扱う。水平寸法と高度幅は独立に指定できる。集計方法は count / sum / mean / min / max。

[Cubeの例](examples/cube.json) ｜ [JSON Schema](../cube-v1.schema.json) ｜ [Grid 1.0](../grid/README.md) ｜ [WASM・Pythonの準備](../../spatial/docs/bindings.md)

## まず試す

```sh
cargo build -p amenonu-spatial --release --locked
target/release/amenonu-spatial cube examples/time.json examples/points.geoparquet
target/release/amenonu-spatial cube examples/voxel.json examples/observations.csv
target/release/amenonu-spatial cube examples/cube.json examples/observations.ndjson --output target/cube.json
target/release/amenonu-spatial validate-cube target/cube.json
target/release/amenonu-spatial slice target/cube.json 0 0 > target/grid.json
target/release/amenonu-spatial validate target/grid.json
target/release/amenonu-spatial frame target/cube.json 0 > target/frame.geojson
```

cube の出力は標準出力または --output に指定した新規JSONファイル。既存ファイルは置換しない。入力に - を指定するとテキストを標準入力から読める。--format は入力形式を選ぶ。実行時の --threads、--memory-mib、--max-cells、--no-spill などは[並列集計](../../spatial/docs/pipeline.md)と共通。slice、frame、validate-cube の入力も - を指定できる。

## 設定と境界

[時間のみ](../../spatial/examples/time.json)、[高度のみ](../../spatial/examples/voxel.json)、[両方](../../spatial/examples/cube.json) の3種類を用意した。

|設定|意味|
|---|---|
|dataset|cells が空のGrid 1.0設定。水平格子、指標、任意の対象期間を指定する|
|timeStepMs|正の整数ミリ秒。dataset.time が必須。startMs から一定幅で区切る。省略時も dataset.time があれば期間で絞る|
|vertical|高度を区切る場合に指定する。minM、maxM、stepM、reference が必須|
|minM / maxM / stepM|下限・上限・幅をメートルで指定。設定は小数点以下3桁まで、絶対値10億m以内。負の高度に対応。minM < maxM、stepM > 0|
|reference|空白以外を含む基準名。例では ground が地表からの相対高を示す。入力と同じ基準を指定する。標高補正や地形変換は行わない|

timeStepMs と vertical の少なくとも一方を指定する。両軸とも下限を含み上限を除く。最終区間は設定の上限で切り詰める。カレンダーや夏時間に依存せず、UTC Unixミリ秒で計算する。各軸の区間数は最大4,294,967,295。未使用の軸はインデックス0。

[観測例](../../spatial/examples/observations.ndjson)は同じ地点に7点ある。UTC 2025-01-01 00時から1時間を15分ずつ、高度−10mから25mを10mずつに分割すると、期間外1件と高度外1件を除いて次の結果になる。

|timeIndex|zIndex|UTC|高さ（m）|合計|
|---:|---:|---|---|---:|
|0|0|00:00～00:15|−10～0|5|
|0|1|00:00～00:15|0～10|0|
|1|1|00:15～00:30|0～10|null|
|3|3|00:45～01:00|20～25|8|

0、値がすべて欠損の区間、観測のない区間を区別する。count は欠損も数える。他の集計は欠損値を除外し、全件欠損なら null を出す。観測がない組は配列に追加しない。outside は水平範囲外または高度範囲外、out_of_time は期間外を示す。両方に該当する場合は期間外を優先する。

## 入力

- NDJSONは lon、lat、任意の value、期間指定時の timeMs、高度指定時の altitudeM を使用する。CSV・Parquetでは高度列名を altitudeM に固定する。
- GeoJSONはPointの第3座標、GeoParquetはWKB Point Zまたはネイティブpointの z を優先する。2次元の場合は properties.altitudeM または altitudeM 列を読む。座標系の条件は[ファイル入力](../../spatial/docs/inputs.md)と共通。基準の異なるデータを混ぜないこと。
- 高度の欠落・非有限値、期間指定時の時刻欠落はエラー。高度0への補完は行わない。
- CLIのPostGIS・MySQL入力は時間帯別の集計に利用できる。既存DBコネクタは2次元POINT用で、高度帯付きの入力にはファイルを使用する。Cube全体のDB保存は未対応。

## Amenonu Cube 1.0

schemaVersion は atlas-cube/1.0。config に設定、cells に id、timeIndex、zIndex、value を持つレコードを格納する。id は水平セルのGrid 1.0 ID。主キーは (timeIndex, zIndex, id)。時間・高度のインデックスは0始まりで、出力順は時間、高度、水平IDの文字列順。JSON Schemaは同じディレクトリの grid-v1.schema.json を参照する。オフラインではこのファイルをスキーマの基底URIに対して登録する。区間数、ミリメートル精度、インデックス範囲、重複、格子とIDの整合は validate-cube で確認する。

- slice CUBE TIME_INDEX Z_INDEX で対象の時間・高度だけをGrid 1.0に戻す。時間は選択区間に更新する。高度情報はGrid 1.0には含まれない。範囲内で観測のない組は cells が空になる。XRの parseSpatialGrid に渡す際はスライスごとに1,024セル以下、正方形は rings が15以下になるようにする。
- frame CUBE TIME_INDEX は対象時刻の全高度帯をGeoJSON FeatureCollectionにする。Polygon / MultiPolygonの水平境界と、properties の baseM、topM、reference、value、cellId、timeIndex、zIndex を出力する。表示側では底面を baseM、高さを topM − baseM に設定する。時刻と指標は atlas:time、atlas:metric にある。垂直軸のある設定が必要。
- CLI集計時は観測のあるキーだけを保持し、必要に応じてSQLiteへ退避する。validate-cube、slice、frame は結果全体をメモリに読む。WASMとPythonの逐次APIは maxCells / max_cells を全時間・全高度の組数に対して適用する。超過時はエラー。Pythonの aggregate_file はネイティブの並列・退避処理を使う。

## Python・WASM

```python
import json
from pathlib import Path
import amenonu_spatial as amenonu

config = json.loads(Path("examples/cube.json").read_text())
cube = amenonu.aggregate_file(config, "examples/observations.csv", threads=4)
amenonu.validate_cube(cube)
layer = amenonu.slice_cube(cube, 0, 0)
frame = amenonu.cube_frame(cube, 0)
```

```js
import init, { aggregate, validateCube, sliceCube, cubeFrame } from "/amenonu/index.js";
await init();
const config = await (await fetch("/examples/cube.json")).json();
const text = await (await fetch("/examples/observations.ndjson")).text();
const cube = aggregate(config, text, { maxCells: 20000 });
validateCube(cube);
const layer = sliceCube(cube, 0, 0);
const frame = cubeFrame(cube, 0);
```

両方とも既存の Aggregator にCube設定を渡して逐次処理できる。Web Workerの戻り値は従来と同じ data.grid に入る。Cubeの場合は先に sliceCube でGridへ変換する。

## 性能と再現手順

macOS arm64、release、H3解像度10、100万点のNDJSON。1,000地点 × 4時間帯 × 4高度帯で16,000個の結果、合計100万。CLIは各1回で、起動とJSON出力を含む。キャッシュ条件は統一していない。

|スレッド|集計予算|実時間|最大RSS|退避回数|
|---:|---:|---:|---:|---:|
|1|64 MiB|0.65秒|13.66 MiB|0|
|4|64 MiB|0.18秒|13.81 MiB|0|
|4|4 MiB|1.43秒|11.19 MiB|136|

集計予算はプロセス全体の上限ではない。3条件で出力はバイト単位で一致。PythonとChromium 159のWeb Workerでも全セルが一致した。

```sh
mkdir -p target/bench08
cargo run --release --locked -p amenonu-spatial-core --example cube_points > target/bench08/points.ndjson
target/release/amenonu-spatial cube examples/cube.json target/bench08/points.ndjson --threads 4 --memory-mib 64 > target/bench08/4.json
target/release/amenonu-spatial cube examples/cube.json target/bench08/points.ndjson --threads 4 --memory-mib 4 --max-cells 8000 > target/bench08/spill.json
cmp target/bench08/4.json target/bench08/spill.json
```
