# Amenonu Spatial 0.4.0 ファイル入力

[集計設定](aggregation.md) ｜ [並列処理と共通コネクタ](pipeline.md) ｜ [サンプル](../examples)

## 実行例

リポジトリ直下で実行する。各サンプルは同じ4点を含む。期間内の3点のうち1点が欠損、期間外が1点で、合計は42件になる。

```sh
cargo build --release --locked
target/release/amenonu-spatial aggregate examples/square.json examples/points.csv
target/release/amenonu-spatial aggregate examples/jis-mesh.json - --format geojson < examples/points.geojson
target/release/amenonu-spatial aggregate examples/h3.json examples/points.parquet
target/release/amenonu-spatial aggregate examples/h3.json examples/points.geoparquet --geometry geometry > target/grid.json
target/release/amenonu-spatial validate target/grid.json
printf 'x,y,n,t\n139.76,35.68,42,1735689600000\n' | target/release/amenonu-spatial aggregate examples/h3.json - --format csv --lon x --lat y --value n --time t
```

拡張子は大文字小文字を区別しない。標準入力・未知の拡張子は従来どおりNDJSON。拡張子と異なる場合や .json のGeoJSONには --format を指定する。

|--format と拡張子|座標|標準入力|
|---|---|---|
|ndjson / jsonl|固定の lon, lat|可|
|csv|ヘッダーの lon, lat|可|
|geojson|Point の coordinates|可|
|parquet|lon, lat。geo メタデータがあればGeoParquetとして処理|不可|
|geoparquet|geo メタデータ必須。primary_column または --geometry の列|不可|

- 座標は経度、緯度の順で度単位。高さは集計に使わない。欠損座標、範囲外の経緯度、非有限値はエラー。正常な地理座標が集計範囲外なら outside に計上する。
- CSVと通常のParquetでは --lon と --lat で列名を変更できる。新規4形式は --value と --time に対応する。GeoJSONでは properties 直下のキーを指定する。名前は大文字小文字を区別する。明示した列・プロパティの欠落はエラー。既定の value と timeMs は省略可能。値の null は欠損として扱い、数値の 0 は保持する。期間指定時は各点に時刻が必要。時刻はUTCのUnixミリ秒（整数）。
- CSVはUTF-8、カンマ区切り、先頭行がヘッダー。引用符と引用内改行に対応し、前後空白を除去する。任意項目の空欄・null は欠損。列数不一致はエラー。
- [GeoJSON](https://www.rfc-editor.org/rfc/rfc7946.html) は FeatureCollection、単一 Feature、単一 Point を受け付ける。座標は数値2個または3個。値と時刻にはJSON数値を使う。旧形式の crs、null形状、MultiPoint、線、面には対応しない。
- Parquetは浮動小数点（32/64ビット）または整数の座標・値を読む。絶対値が2の53乗を超える整数の座標・値は拒否する。時刻は整数またはArrow Timestamp。秒はミリ秒へ換算し、マイクロ秒・ナノ秒はミリ秒単位で負の無限大方向に丸める。タイムゾーンなしのTimestampはUTCとして扱う。文字列・Decimalの数値変換は行わない。
- [GeoParquet](https://geoparquet.org/releases/v1.1.0/) は1.0.0・1.1.0のWKB Point / Point Z（両エンディアン）、1.1.0のネイティブ point 構造体（x, y）を読む。crs 省略はOGC:CRS84。明示時はPROJJSONの最上位idがOGC:CRS84またはEPSG:4326のものに限定する。crs が null、投影座標系、未対応の形状・エンコードの場合は停止する。座標変換は行わない。

## 実装とメモリ

[amenonu-spatial-files](../crates/files/src/lib.rs) の open が共通の PointSource を返す。既存の pipeline::run に source.as_mut() を渡す。CSVはレコードを再利用し、GeoJSONのfeatures配列は別スレッドで1件ずつ解釈して最大128点をキューに置く。Parquetは必要列だけを選択し、実効バッチ件数と8,192の小さい方で読む。--memory-mib は集計用の予算。CSVの最大レコード、GeoJSONの1フィーチャ、Parquetのフッター・辞書・展開ページ等は別途メモリを使う。--max-line-bytes はNDJSON専用。巨大な単一レコードに対するメモリ上限はない。

入力エラーでは集計を停止し、標準エラーに診断を出して終了コード1を返す。CSVの行、GeoJSONのフィーチャ番号、Parquetの行番号は1始まり。ファイル全体や列定義のエラーでは位置を特定できない場合がある。

## 100万点の動作確認

macOS arm64、release、H3解像度10、4スレッド、集計予算64 MiB。東京駅付近の500×500地点に4件ずつ配置した合成データ。Parquet系はSnappy圧縮。各1回の実測で、起動・読込・集計・JSON出力を含む。キャッシュ状態は統一していない。

|形式|実時間（秒）|最大RSS（MiB）|
|---|---:|---:|
|CSV|0.66|8.31|
|GeoJSON|0.81|8.25|
|Parquet|0.08|10.36|
|GeoParquet|0.07|10.80|

全形式で期間内75万件（うち欠損25万件）、期間外25万件、1,903セル。出力はバイト単位で一致した。

```sh
mkdir -p target/inputs
cargo run --release --locked -p amenonu-spatial-files --example generate_inputs -- target/inputs 250000
for ext in csv geojson parquet geoparquet; do
  /usr/bin/time -l target/release/amenonu-spatial aggregate examples/h3.json "target/inputs/points.$ext" --threads 4 --memory-mib 64 > "target/inputs/$ext.json"
  cmp target/inputs/csv.json "target/inputs/$ext.json"
done
```

生成ツールは出力先の同名ファイルを上書きする。サンプル4点を再生成する場合は引数を examples 1 にする。
