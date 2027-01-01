# 0.6.0 並列集計とコネクタ

[集計結果の保存](outputs.md) ｜ [ファイル入力](inputs.md) ｜ [集計仕様](aggregation.md) ｜ [DB入力](databases.md) ｜ [計測結果](benchmark.md)

## CLI

```sh
cargo build --release --locked
target/release/amenonu-spatial aggregate examples/h3.json examples/points.ndjson \
  --threads 4 --batch-size 16384 --memory-mib 64 > target/result.json
target/release/amenonu-spatial validate target/result.json
```

0.2.0の引数も引き続き使用できる。設定JSONは最大1 MiB。追加オプションは入力パスの後ろに指定する。

|設定|既定|役割|
|---|---|---|
|--threads|利用可能な並列数、最大8|1〜128。1では専用ワーカープールを作らない|
|--batch-size|16,384|1回に読み込む点数の上限。予算に応じて自動縮小|
|--memory-mib|64|集計バッチとセルキャッシュの作業予算。2〜16,384 MiB|
|--max-cells|予算から計算|同時にRAMに保持する集計セル数をさらに制限する。出力件数は切り捨てない|
|--no-spill|無効|一時退避を禁止。セル上限を超えたらエラーにする|
|--max-line-bytes|1,048,576|改行を含むNDJSONの1行上限。1〜16,777,216バイト|

stderrには集計件数のほか、スレッド数、実効バッチ上限、セル上限、ピーク保持セル数、SQLiteへの書き出し回数（最終分を含む）を出す。

### 予算と一時領域

作業予算はプロセスのRSS上限を保証しない。1 MiBを予約した残りの最大1/4をバッチに充て、点と判定結果を合わせて1点192バイト、残りはハッシュ表の拡張・文字列・退避時の符号化キーと状態の整列や出力整列を含めて1セル320バイトと見積もる。行バッファ、設定、接続側の先読み、スレッドスタック、ライブラリ、アロケーターは別途メモリを使う。厳しい制約下ではスレッド数と行上限も下げ、実環境のRSSを確認する。従来の core::Aggregator と validate / normalize にはこの予算を適用しない。

上限に達した後に新たなキーが必要になると、ジョブ専用のSQLite一時DBに状態を保存する。1回の書き出しごとにRAM側の表を空にし、件数集計ではSQLite側で差分を加算する。その他の集計では再登場したセルの件数、値、補償値を24バイトのバイナリから復元し、入力順に更新する。SQLiteのページキャッシュ目標は512 KiB。終了時に接続を閉じて一時領域を解放する。ディスク使用量は出現セル数に依存し、空き容量不足では処理を中止する。一時ファイルには集計中のセルIDと数値が入る。保存を許容できない環境では --no-spill を指定する。メモリ内で完結できる設定ほど高速になる。

512件未満のバッチは逐次処理する。大きなバッチでは入力順を維持するRayonの並列イテレータでセル判定を行い、更新は入力順で行う。メモリ内の結果はID順に並列ソートし、退避時はSQLiteの主キー順に走査する。すべての集計結果を検証してから出力を開始する。退避時は検証と出力の2回走査するため、全出力セルをRAMに展開しない。

## ファイル・DB共通の入出力

```text
Ndjson<R> / Rows<Cursor> / 新しいPointSource
    → run(header, source, sink, options, cancellation)
    → GridJson<W> / 新しいCellSink
```

- 新しい入力は PointSource::next_point を実装する。点は経度、緯度、値、UTCミリ秒に変換済みとする。Ok(None) は終端、デコード・接続・転送失敗は Err。position / location で物理行やレコード番号を診断に使える。カーソルを遅延イテレータにできる場合は Rows で包めばよい。
- 入力と出力は呼び出しスレッドからのみ操作する。コネクタに Send / Sync は不要。ワーカーには点の値のみを渡す。次のバッチを先読みしないため、接続側も全件取得を避けてバッファを制限する。DB側の絞り込み・SRID変換・安定した順序・スナップショット・タイムアウトはアダプターが管理する。
- 新しい出力は CellSink を実装する。begin で空のヘッダーを受け取り、cell で1件ずつ処理し、commit で確定する。出力開始後のエラーや取消では abort が呼ばれる。DBではトランザクション、ファイルの原子的公開が必要なら一時ファイルを利用する。標準出力などに送信済みのバイトは取り消せない。
- Cancellation を clone し、別スレッドから cancel() を呼ぶと読み込み・更新・出力の区切りで中止する。同期I/Oや実行中のソートを直ちに割り込む機能はない。CLIはOSシグナルの独自ハンドラーを持たない。
- 形式追加はRustのトレイト実装とアプリケーション側の生成処理の追加で行う。CLIに新しい入力形式を公開する場合は引数処理でアダプターを選択する。集計コードは変更不要。PostGIS・MySQLは専用の amenonu-spatial-db に分離し、接続ドライバーは core に導入しない。

[SQLiteカーソルの実行例](../crates/pipeline/examples/sqlite_cursor.rs) はメモリ内のテストDBを作り、同じ処理でGrid 1.0を出力する。ファイル入力と一致することを確認できる。

```sh
cargo run --quiet --locked -p amenonu-spatial-pipeline --example sqlite_cursor > target/from-db.json
target/release/amenonu-spatial aggregate examples/h3.json examples/points.ndjson > target/from-file.json
cmp target/from-db.json target/from-file.json
```
