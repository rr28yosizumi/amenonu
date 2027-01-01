# Amenonu Spatial

Rust 2024 / stable の空間集計基盤。0.9.0 では経緯度付きの点を正方形グリッド、標準地域メッシュ、H3へ割り当て、件数・合計・平均・最小・最大を集計する。並列セル判定と一時退避に対応。入出力は [Grid 1.0](../spec/grid/README.md) と互換。

[0.9.0 のAPI・移行方法・性能比較](docs/api.md) ｜ [時空間集計・Voxel](../spec/cube/README.md) ｜ [WASM・Python連携](docs/bindings.md) ｜ [集計結果のファイル・DB保存](docs/outputs.md) ｜ [CSV・GeoJSON・Parquet・GeoParquet入力](docs/inputs.md) ｜ [並列実行・メモリ設定と共通コネクタ](docs/pipeline.md) ｜ [集計の使い方と仕様](docs/aggregation.md) ｜ [100万点の計測](docs/benchmark.md) ｜ [PostGIS・MySQL入力](docs/databases.md)

## GeoParquetを地図表示向けに並べ替える

`amenonu-spatial optimize-geoparquet input.parquet --output output.parquet` で地物をHilbert順に並べ、128行ずつRow Groupを作ります。点・線・面に対応し、フォルダー単位でも処理できます。[オプション・QGISでの使い方・制約](docs/optimize-geoparquet.md)

## 0.9.0 の名称変更

CLIとPython配布名は `amenonu-spatial`、Pythonのインポート名は `amenonu_spatial`、WASMパッケージは `amenonu-spatial-wasm`。Rustの各クレートは `amenonu-spatial-*` を使う。既存のビルド設定、スクリプト、依存関係では新しい名前を指定する。

Grid 1.0 と Cube 1.0 のデータ変換は不要。互換性のため、Cube の `atlas-cube/1.0`、出力メタデータの `atlas:grid`・`atlas:time`・`atlas:metric`、DB保存先の `atlas_datasets`・`atlas_cells` は維持する。DB接続例の環境変数は `AMENONU_` で始まる。既存の接続設定は従来どおり `urlEnv` で指定した名前を参照する。

## 構成

|場所|役割|
|---|---|
|crates/core|amenonu-spatial-core。Dataset、Grid、Metric、Interval、Cell の型と検証、Point、Aggregator|
|crates/pipeline|amenonu-spatial-pipeline。並列実行、メモリ管理、入出力コネクタ|
|crates/files|amenonu-spatial-files。ファイル入出力と列指定、形式判定|
|crates/db|amenonu-spatial-db。PostGIS・MySQLの読み込みとトランザクション保存|
|crates/wasm|WebAssembly・ESモジュール・Web Worker・型定義|
|crates/python|PyO3拡張とPython API、ファイル集計|
|crates/cli|amenonu-spatial。点の集計、JSONの検証と再出力|
|../spec|仕様書、JSON Schema、3形式の架空データ|

## 使い方

rustup を用意してリポジトリ直下で実行する。初回は依存クレートの取得が必要。

```sh
cargo build --release --locked
target/release/amenonu-spatial cube examples/cube.json examples/observations.ndjson | target/release/amenonu-spatial slice - 0 0
target/release/amenonu-spatial aggregate examples/h3.json examples/points.ndjson
target/release/amenonu-spatial aggregate examples/h3.json examples/points.geoparquet
target/release/amenonu-spatial aggregate examples/h3.json examples/points.csv --output target/cells.geojson
cargo run --locked -- validate ../spec/grid/examples/jis-mesh.json
cargo run --locked -- normalize - < ../spec/grid/examples/h3.json
```

validate は成功時に版と入力件数を標準出力に書く。normalize は検証後の1件のJSON文書を標準出力に書く。空白や数値表記が変わる場合がある。どちらも入力ファイルを変更しない。終了コードは成功0、データ・入出力エラー1、引数エラー2。診断は標準エラー出力に書く。

```rust
use amenonu_spatial_core::Dataset;
let data = Dataset::read(include_bytes!("../spec/grid/examples/square.json").as_slice())?;
assert_eq!(data.cells[0].value, Some(42.0));
data.write(std::io::stdout().lock())?;
```

アプリケーションの入出力では検証を含む Dataset::read / Dataset::write を使う。Serdeを直接使う場合は Dataset::validate を別途呼ぶ。JSON読込と重複チェックはセル数に比例するメモリを使う。

## 検証と開発

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

Amenonuを隣に置く場合は、そのリポジトリから `pnpm run test:spatial-interop` を実行する。Amenonu Spatial単体のビルド・テストにはAmenonuを必要としない。サンプル更新時にはAmenonuの tests/fixtures/spatial-v1 も更新し、両側で検証する。

時空間集計とVoxelには Amenonu Cube 1.0 を使う。指定した時間帯・高度帯を Grid 1.0 に切り出せる。

配布設定は未公開。各クレートの publish は false。ライセンスは未決定。
