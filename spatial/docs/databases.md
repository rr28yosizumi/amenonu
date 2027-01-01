# Amenonu Spatial 0.5.0 データベース入力

PostgreSQL + PostGIS と MySQL 8.4 から2次元の点を読み込み、[共通コネクタ](pipeline.md)を通じて Grid 1.0 を出力する。0.6.0で[DB保存](outputs.md)を追加した。接続・変換とSQL生成は [amenonu-spatial-db](../crates/db/src/lib.rs) に集約し、DBごとにCargo featureを設けた。core、ファイル入力、AmenonuにDBドライバーは不要。

## CLI

デフォルトで両DBが有効。ファイル専用なら --no-default-features、個別に使うならさらに --features postgis または --features mysql を指定する。

```sh
cargo build --release --locked -p amenonu-spatial
# AMENONU_POSTGIS_URL または AMENONU_MYSQL_URL をシークレット管理環境から注入する
target/release/amenonu-spatial aggregate examples/h3.json examples/postgis.json --format postgis > target/pg.json
target/release/amenonu-spatial aggregate examples/h3.json examples/mysql.json --format mysql > target/mysql.json
```

第2引数は [PostGIS設定](../examples/postgis.json) または [MySQL設定](../examples/mysql.json) に相当する最大64 KiBのJSONファイル。--format が必須。列名はこのファイル内で指定する。

```json
{
  "urlEnv": "AMENONU_POSTGIS_URL",
  "table": "public.amenonu_points",
  "key": "id",
  "geometry": "geom",
  "srid": 4326,
  "value": "amount",
  "time": "time_ms",
  "bbox": [139.7, 35.6, 139.8, 35.7],
  "filterTime": true,
  "timeoutSeconds": 30
}
```

|設定|意味|
|---|---|
|urlEnv|接続URLを格納した環境変数名。postgres://user:password@host:5432/db または mysql://user:password@host:3306/db。予約文字はパーセントエンコード|
|table|テーブルまたはビュー。任意でスキーマ・DB名の接頭辞を1つ指定可能。各識別子は英字または _ で始まる英数字・_ のみ、最大63バイト|
|key|安定した非負の整数主キー（u64）。同じ座標の複数行は別々に集計|
|geometry / srid|PostGIS geometry(Point,4326) または3857、MySQL POINT SRID 4326。地理座標は経度・緯度順|
|value|省略可能な数値列。NULLは欠損、0は保持。絶対値が2の53乗−1を超える値、非有限値、倍精度での精度低下が疑われる高精度小数を拒否。高精度DECIMALはビューで明示的に丸める|
|time|UTC Unixミリ秒の整数列。期間設定時に必須。日時型はビュー側でタイムゾーンを明示して変換|
|bbox|任意の閉区間 [西,南,東,北]（経緯度）。西>東で日付変更線をまたぐ。3857は緯度±85.05112878以内|
|filterTime|既定false。trueで期間の開始以上・終了未満をDBでも絞る。時刻NULLは検証に残す|
|timeoutSeconds|接続、トランザクション開始・終了、各行の受信ごとに1〜3600秒。既定30秒|
|allowInsecureLocal|既定false。隔離された開発環境でのみ、localhost・127.0.0.1・::1指定時にtrueでTLS無効化|

SQLへ渡す検索値はバインドし、識別子を検査・引用する。信頼できる設定と読み取り専用ユーザーを使用する。通常はサーバー証明書とホスト名を検証する。CAなどの接続オプションはSQLxのURL設定を使う。接続URL・サーバーの生メッセージを診断に出さない。

## 集計と制約

- 接続は1本。読み取り専用トランザクションで主キー順の単一SELECTをストリーム受信し、最後にROLLBACKする。PostgreSQLはREPEATABLE READ、MySQLはInnoDBの標準分離レベルを前提とする。同期キューは実効バッチ件数と10,000の小さい方。ドライバー・DBのバッファは集計のメモリ予算外。
- [PostGIS](https://postgis.net/docs/ST_Transform.html) は3857の点を4326へ変換する。範囲検索では検索矩形を列のSRIDに合わせて && で候補を得る。[MySQL](https://dev.mysql.com/doc/refman/8.4/en/gis-point-property-functions.html) は ST_Longitude と ST_Latitude で軸を区別し、通常の狭い矩形には MBRIntersects を使う。西端−180度または幅180度以上の区間は座標の比較に切り替える。日付変更線では2区間をORで結び、Rustで境界を再判定する。
- 診断件数はDB絞り込み後の入力に対する値。全行の期間外件数や不正データを調べる場合は bbox を省き filterTime をfalseにする。読み取った行のNULL・空・非POINT・SRID不一致はエラー。読込中の失敗は結果を公開せず終了コード1。途中再開や自動再接続は行わない。
- Rustでは DatabaseSource::open(driver, reader, header.time, batch) を呼び、返されたソースを pipeline::run に渡す。接続と読み取りのエラーは next_point で伝播する。

## 再現試験

空の使い捨てDBでPostGIS拡張を有効化し、[PostGIS用SQL](../tests/db/postgis.sql) と [MySQL用SQL](../tests/db/mysql.sql) をそれぞれ実行する。ローカルのテスト専用URLを上記の環境変数に設定し、次のコマンドを実行する。集計CLIはDDLやデータ投入を行わない。

```sh
cargo test --locked -p amenonu-spatial --test databases -- --include-ignored
```

PostgreSQL 17.12 + PostGIS 3.5、MySQL 8.4.11で、3格子×5集計×2DBの出力と診断がNDJSONに一致。3857変換、日付変更線、時刻絞り込み、空間索引の有無、SRID不一致も検証した。

### 100万点の計測

上記の試験用DBに [PostGIS生成SQL](../tests/db/benchmark-postgis.sql) と [MySQL生成SQL](../tests/db/benchmark-mysql.sql) を適用し、設定のtableを amenonu_million に変更。macOS arm64、ローカルUnixソケット、release、examples/h3.json、--threads 4 --memory-mib 64、範囲絞り込みなし。各1回、/usr/bin/time -l でDB応答・転送・JSON出力込みの経過時間とCLIの最大RSSを計測。DBサーバーのメモリは含まない。

|DB|実時間|最大RSS|
|---|---:|---:|
|PostGIS|0.80秒|11.61 MiB|
|MySQL|7.75秒|11.50 MiB|

H3解像度10で7,449セル、値の合計4,500,000。出力はバイト単位で一致。別途、狭い範囲を対象にEXPLAINで両DBの空間索引利用を確認した。Amenonuの現行上限は1,024セル。解像度8にすると同じ全点が177セルになり、両DBで parseSpatialGrid と analyzeGrid による読み込みを確認した。

## 今後の計画

SQLite/SpatiaLite、GeoPackage、DuckDB Spatial、線・面の入力、1,000万件での計測は今後の候補。
