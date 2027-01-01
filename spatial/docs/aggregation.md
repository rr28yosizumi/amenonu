# Amenonu Spatial 0.4.0 空間集計

[並列処理・メモリ予算・入出力コネクタ](pipeline.md)

[Grid 1.0](../../spec/grid/README.md) の空のデータセットを設定として使用し、各点を1つのセルに割り当てる。出力もGrid 1.0で、Amenonuの parseSpatialGrid へ渡せる。

## CLI

```sh
cargo build --release --locked
target/release/amenonu-spatial aggregate examples/square.json examples/points.ndjson
target/release/amenonu-spatial aggregate examples/jis-mesh.json - < examples/points.ndjson
target/release/amenonu-spatial aggregate examples/h3.json examples/points.ndjson > target/result.json
target/release/amenonu-spatial validate target/result.json
```

第1引数の設定ファイルには `cells: []` を指定する。既存集計結果の二重加算を避けるため、非空の配列は受け付けない。第2引数はファイルまたは標準入力を表す `-`。[4種類のファイル入力](inputs.md)にも対応する。NDJSONではUTF-8の1行1オブジェクトで、空白行は無視する。

```json
{"lon":139.767125,"lat":35.681236,"value":12,"timeMs":1735689600000}
```

- lon と lat は WGS 84 の度数（経度 ±180、緯度 ±90）。value は有限数で絶対値は 2⁵³−1 以下。省略と null は欠損。timeMs はUTCのUnixミリ秒整数。設定に time がある場合は必須。
- サンプルは東京駅で 12 + 30 = 42。欠損1件と終了時刻ちょうどの1件を含む。正方形は 0,0、250 mメッシュは 5339461132、H3解像度10は 8a2f5a32d95ffff に集計される。
- 成功時は標準出力にJSON文書、標準エラーに included（範囲内の点数）、outside（期間内・格子外）、out_of_time（期間外）、missing（included中の値欠損数）、cells（出力セル数）を出す。期間外と格子外の両方に該当する場合は期間外に数える。
- 不正な座標、型、未知の項目、期間指定時の時刻欠損は該当行で停止する。入力不正や集計値の上限超過時には部分JSONを出さない。終了コードは成功0、入力・集計・入出力エラー1、引数エラー2。

## 集計規則

|metric.aggregation|結果|
|---|---|
|count|座標と期間が有効で対象範囲にある全点数。値が欠損でも1件|
|sum|欠損を除いた合計|
|mean|欠損を除いた合計 ÷ 有効値数|
|min / max|有効値の最小 / 最大|

0 は有効値。count以外で全値欠損のセルは null。点がないセルは出力しない。入力中の重複点は別の観測として扱う。出力順はIDの文字列昇順。sum と mean は Neumaier の補償和を使い、出力がGrid 1.0の表現範囲を超える場合はエラーとする。

- square は正規化Webメルカトル上で中心緯度の縮尺を使う。日付変更線の最短差を採用。西・南を含み、東・北を含まない。正規化座標の 10⁻¹⁵ 以内は境界に丸める。ringsの外と投影範囲外は除外。
- jis-mesh は約1 km、500 m、250 m。計算対象は東経100°以上180°未満、北緯0°以上200/3°未満。Amenonuと同じく区画単位で 10⁻¹⁰ の丸め誤差を補う。陸域の判定は行わない。
- h3 は h3o で解像度0〜15のセルに変換する。極付近など、集計可能でもXRで表示できない領域がある。表示件数の上限は[仕様書](../../spec/grid/README.md)を参照。

## Rust API

```rust
use amenonu_spatial_core::{Aggregator, Dataset, Point};
fn main() -> Result<(), String> {
    let config = Dataset::read(include_bytes!("examples/h3.json").as_slice())?;
    let mut agg = Aggregator::new(config)?;
    agg.push(Point {
        lon: 139.767125, lat: 35.681236,
        value: Some(12.0), time_ms: Some(1735689600000)
    })?;
    let result = agg.finish()?;
    result.write(std::io::stdout().lock())
}
```

単一地点の確認には `grid.cell_id(lon, lat)` を使用する。正常な範囲外は Ok(None)、無効な座標や格子定義は Err。連続入力には Aggregator を再利用する。push のエラーは状態を変更しない。NDJSONは1行ずつ処理し、数値のセルキーと集計状態を保持する。点数N、使用セル数Kに対し期待計算量は O(N + K log K)、メモリは O(K + 最大行長)。全点が異なるセルに入るとメモリも増える。この説明はcoreの逐次APIに適用する。0.4.0のCLIは並列実行と一時退避が可能なpipelineを使用する。
