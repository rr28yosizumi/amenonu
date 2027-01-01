# Amenonu Spatial 0.6.0 集計結果の保存

入力と出力を独立に選べる。--format は[ファイル入力](inputs.md)・[DB入力](databases.md)の指定、--output-format は保存形式の指定。--output を省略すると従来どおり Grid 1.0 JSON を標準出力に書く。保存時の診断は標準エラーに出る。

## ファイル

```sh
cargo build --release --locked -p amenonu-spatial
target/release/amenonu-spatial aggregate examples/h3.json examples/points.csv --output target/cells.csv
target/release/amenonu-spatial aggregate examples/square.json examples/points.ndjson --output target/cells.geojson
target/release/amenonu-spatial aggregate examples/jis-mesh.json examples/points.parquet --output target/cells.parquet
target/release/amenonu-spatial aggregate examples/h3.json examples/points.geoparquet --output target/cells.geoparquet
```

拡張子で判定し、--output-format で上書きできる。例えば .parquet に空間列を含める場合は --output-format geoparquet を指定する。保存先の親ディレクトリは事前に作成する。同じディレクトリの一時ファイルに書き、フラッシュ・同期後に公開する。**既存のパスには保存しない**。再実行には別名を使う。書き込みエラーや取消では一時ファイルを破棄する。強制終了では残る可能性がある。

|形式|セルの表現|集計条件の格納場所|
|---|---|---|
|CSV|UTF-8、ヘッダー付き。cell_id、value、grid_json。欠損は空欄|各行の grid_json。0件のときは列名のみ|
|GeoJSON|FeatureCollection。id と properties.cell_id、properties.value、geometry|最上位の atlas:grid|
|Parquet|cell_id は文字列、value はNULL許容の倍精度。Snappy圧縮|フッターの atlas:grid|
|GeoParquet 1.1.0|Parquetにgeometry列を追加。WKB、geo メタデータ付き、CRS省略時のOGC:CRS84|フッターの atlas:grid|

集計条件は cells が空の Grid 1.0 ヘッダー。格子定義、指標、期間を含む。セルIDは先頭ゼロや正方形のカンマを維持するため文字列として読む。欠損はCSV以外でnull、数値0は各形式で保持する。GeoJSON・GeoParquet・DBでは正方形の逆投影、標準地域メッシュの区画、H3境界から経度・緯度順に閉じたPolygonを作る。日付変更線をまたぐ場合は分割してMultiPolygonとする。点入力用コネクタへの再投入には対応しない。Amenonuの parseSpatialGrid には標準出力の Grid 1.0 を使う。

## PostGIS・MySQL

1. 空の保存用スキーマに管理者が [PostGIS用SQL](../sql/postgis.sql) または [MySQL用SQL](../sql/mysql.sql) を一度実行する。PostGISは拡張を有効化済みのDB、MySQLは8.4・InnoDBを使用する。CLIはテーブルを自動作成しない。
2. 2テーブルにINSERTできる保存用ユーザーを用意する。[PostGIS設定例](../examples/output-postgis.json) または [MySQL設定例](../examples/output-mysql.json) をコピーし、実行ごとに datasetId を変更する。URLは入力と別の環境変数に注入する。接続URLの書式とTLS設定は[DB入力](databases.md)を参照。
3. --output に設定ファイル、--output-format にDBの種類を明示する。

```sh
target/release/amenonu-spatial aggregate examples/h3.json examples/points.csv \
  --output examples/output-postgis.json --output-format postgis
target/release/amenonu-spatial aggregate examples/square.json examples/points.parquet \
  --output examples/output-mysql.json --output-format mysql
```

|設定|内容|
|---|---|
|urlEnv|接続URLを格納する環境変数の名前。例では AMENONU_POSTGIS_OUTPUT_URL、AMENONU_MYSQL_OUTPUT_URL|
|datasetId|必須。英数字、ピリオド、ハイフン、アンダースコアの1〜128文字。既存IDの再使用はエラー|
|sourceRevision|任意。入力データの版など255文字以内|
|timeoutSeconds|接続・各SQL・コミットの個別上限。既定30秒、1〜3600秒|
|allowInsecureLocal|既定false。隔離されたループバック試験環境のみtrueを許容|

atlas_datasets に dataset_id、grid_header、source_revision、created_at を保存する。atlas_cells に dataset_id、cell_id、cell_value、geom（SRID 4326）を保存する。主キーは dataset_id と cell_id の組。テーブルを結合して集計条件とセルを取得できる。

```sql
SELECT d.dataset_id, d.grid_header, c.cell_id, c.cell_value, c.geom
FROM atlas_datasets d JOIN atlas_cells c ON c.dataset_id = d.dataset_id
WHERE d.dataset_id = 'tokyo-sample-001'
ORDER BY c.cell_id;
```

メタデータと全セルを1トランザクションにまとめる。0件の場合はメタデータのみ。重複、途中のINSERT失敗、コミット前の取消ではロールバックする。コミット応答が途切れた場合は確定状態が不明なため、同じIDを照会してから再実行を判断する。上書き・削除・自動再試行はしない。

## 実装と検証

[FileSink](../crates/files/src/output.rs) と [DatabaseSink](../crates/db/src/output.rs) が pipeline の CellSink を実装する。pipeline::run が begin、cell、commit を呼び、途中のエラー時に abort を呼ぶ。CSVとGeoJSONは逐次出力。Parquet系は4,096件単位で行グループを確定する。DBは512件単位でバインドし、接続1本で書く。出力バッファとDBサーバーのメモリは --memory-mib の対象外。

[入力試験](databases.md)用の使い捨てDBに上記の保存用テーブルも作成し、ローカル試験用の AMENONU_POSTGIS_URL と AMENONU_MYSQL_URL を設定すると、次のコマンドで入力と保存の両方を検証できる。保存試験は専用IDで実際にINSERTする。

```sh
cargo test --workspace --locked -- --include-ignored
```

### 100万点の計測

[ファイル入力の計測](inputs.md)と同じ合成Parquet、H3解像度10、4スレッド、集計予算64 MiB、macOS arm64、release。ローカルUnixソケットのPostgreSQL 17＋PostGIS、MySQL 8.4。/usr/bin/time -l で読込・集計・保存を含む1回の経過時間とCLI最大RSSを記録した。キャッシュ状態は揃えていない。

|出力|経過秒|最大RSS（MiB）|
|---|---:|---:|
|CSV|0.43|11.69|
|GeoJSON|0.09|11.28|
|Parquet|0.07|11.86|
|GeoParquet|0.08|12.58|
|PostGIS|0.17|12.91|
|MySQL|0.22|12.72|

全形式で1,903セル。両DBで値の合計10,500,000と全形状の妥当性を確認した。別途、同一IDの再保存、512件挿入後の取消と主キー重複によるロールバック、日付変更線をまたぐH3セルの保存を検証した。
