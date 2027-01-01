# Amenonu Spatial 0.9.0 のAPIと性能

## 互換性

0.9.x では、公開済みの集計引数と出力の意味を維持する。機能追加時は省略可能な引数や新しい関数を優先する。非互換変更が必要な場合は次のマイナー版以降で移行方法を示す。製品の版とデータの版は別に管理する。0.8.0 の [Grid 1.0](../../spec/grid/README.md) と [Cube 1.0](../../spec/cube/README.md) はそのまま使える。

|環境|対応機能の取得|逐次集計への追加|
|---|---|---|
|Rust|amenonu_spatial_core::api_info()|Session::push_batch_json(&str)|
|CLI|amenonu-spatial api-info|aggregate / cube のファイル入力|
|Python|amenonu_spatial.api_info()|Aggregator.push_batch(list または tuple)|
|WASM|初期化後の apiInfo()|Aggregator.pushBatch(Array)|

```json
{
  "version": "0.9.0",
  "gridSchemaVersion": "1.0",
  "cubeSchemaVersion": "atlas-cube/1.0",
  "grids": ["square", "jis-mesh", "h3"],
  "aggregations": ["count", "sum", "mean", "min", "max"]
}
```

利用側は必要なスキーマ版と機能名を確認し、未知の追加フィールドを無視する。JSONのキー順、診断文の字句、一時DBの内部形式、Pythonの _native、WASM生成コードは互換保証の対象外。CLIの終了コードは成功0、データ・入出力エラー1、引数エラー2。DB接続の可否はビルド時の機能と環境に依存する。

## 0.8.0 からの移行

既存の aggregate に配列を渡すと自動的に一括処理する。複数回に分けて読み込む場合は次の例のように追加できる。

```python
import json
from pathlib import Path
import amenonu_spatial as amenonu

config = json.loads(Path("examples/h3.json").read_text())
session = amenonu.Aggregator(config, max_cells=1024)
session.push_batch([{"lon": 139.767125, "lat": 35.681236,
                     "timeMs": 1735689600000, "value": 2}])
print(session.stats())
print(session.finish())
```

- PythonとJSは一度に最大1,024件をRustへ渡す。入力順を保ち、ジェネレーターは逐次処理する。Rustの push_batch_json は呼び出し側で分割する。空配列は何も追加しない。
- 追加時のエラー後は、言語側のJSON変換失敗も含めてセッションを閉じる。部分結果は取得できない。入力を修正し最初から再実行する。finish は1回だけ呼ぶ。
- stats の missing は included の内数。セル数の上限に達した状態で新しいセルが必要になると例外になる。WASMの maxCells は正の32ビット符号なし整数、Pythonの max_cells は正の usize。CLI の --max-cells はキャッシュ上限で、既定では超過時に一時退避する。
- [言語別の使い方](bindings.md)とともに、wheel に同梱した型定義と [TypeScriptの型定義](../crates/wasm/web/index.d.ts) を参照できる。

## 100万点の比較

macOS arm64、Rust 1.101.0、release、4スレッド。固定入力で各3回実行した中央値。時間はミリ秒、最大RSSと集計予算はMiB。全18回の標準出力が0.8.0とバイト単位で一致した。

|集計|予算|セル数|退避回数|時間 0.8.0 → 0.9.0|最大RSS 0.8.0 → 0.9.0|
|---|---:|---:|---:|---:|---:|
|正方形 100 m 件数|64|73,071|0|58.86 → 41.22|21.97 → 21.97|
|標準地域メッシュ 250 m 件数|64|11,252|0|27.32 → 27.98|7.16 → 7.08|
|H3 解像度10 件数|64|52,692|0|103.67 → 78.17|13.50 → 13.47|
|H3 解像度10 件数|4|52,692|126|2,038.74 → 852.94|6.86 → 6.83|
|Cube H3 合計|64|16,000|0|180 → 180|13.91 → 13.84|
|Cube H3 合計|4|16,000|136|1,640 → 670|11.16 → 11.13|

一時退避時のH3は約2.39倍、Cubeは約2.45倍の処理速度になった。標準地域メッシュは0.66 ms増加し、退避なしのCubeは同水準。メモリの差は小さい。作業予算には入出力やスレッドなどが含まれないため、最大RSSは予算を超えうる。計測は単一環境の合成データで、実データの分布やストレージによって結果は変わる。

Gridは東京周辺の一様分布（シード42）を生成しながら集計し、JSON出力までを bounded 内部で計測。Cubeは1,000地点、4時間帯、4高度帯のNDJSONを事前生成し、起動から入出力を含む実時間を /usr/bin/time -l で計測（10 ms単位）。下記を各版のリポジトリ直下で実行し、結果JSONを cmp で比較する。

```sh
cargo build --release --locked -p amenonu-spatial -p amenonu-spatial-pipeline -p amenonu-spatial-core --bins --example bounded --example cube_points
target/release/examples/cube_points > target/points09.ndjson
for i in 1 2 3; do
  for grid in square jis-mesh h3; do
    /usr/bin/time -l target/release/examples/bounded "$grid" 4 64 > "target/$grid-64-$i.json"
  done
  /usr/bin/time -l target/release/examples/bounded h3 4 4 > "target/h3-4-$i.json"
  for mem in 64 4; do
    /usr/bin/time -l target/release/amenonu-spatial cube examples/cube.json target/points09.ndjson --memory-mib "$mem" --threads 4 > "target/cube-$mem-$i.json"
  done
done
```

## 配列入力の比較

0.9.0 の計測スクリプトを各版のビルド済みパッケージに対して実行。4件のサンプルを繰り返す20万件のH3集計で、初回を除く3回の中央値を比較した。点の生成とモジュールの初期化は除外し、結果のIDと合計値を毎回検証する。

|実行環境|計測コマンド|0.8.0 → 0.9.0|
|---|---|---:|
|CPython 3.12|python tests/bindings/bench_list.py|245.51 → 107.02 ms|
|Node.js 24 WASM|node tests/bindings/bench_list.mjs|196.27 → 168.12 ms|

同一セルへの入力が多い条件での言語間の呼び出し負荷を含む。ブラウザの描画やDBからの読込は計測に含まない。

CLI の `api-info` は共通項目に加えて `cli.live.protocol`（1）、`cli.live.maxCells`（4096）、ビルドで有効な `cli.drivers` を返す。Python と WASM は共通項目のみを返す。
