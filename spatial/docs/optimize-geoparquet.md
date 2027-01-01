# GeoParquetの空間ソートとRow Groupの変更

QGISで狭い範囲を何度も表示するデータを対象に、地理的に近い地物を同じRow Groupに集めます。GeoParquetの全列を行単位で並べ替えるため、点の集計用CLI設定や座標変換は不要です。

## コマンド

```text
amenonu-spatial optimize-geoparquet INPUT --output PATH [--sort hilbert|none] [--row-group-size N]
```

| 引数 | 内容 |
| --- | --- |
| `INPUT` | 単一のGeoParquetファイルまたは入力フォルダー |
| `--output PATH` | 必須。単一入力には新しいファイル名、フォルダー入力には出力フォルダーを指定 |
| `--sort hilbert` | 既定。ファイル全体で空間ソートする |
| `--sort none` | 元の順番を保ち、Row Groupと圧縮を変更する |
| `--row-group-size N` | 正の整数。1グループあたりの最大行数。既定は128。末尾は端数になる |

Windowsではリポジトリ直下で以下を実行します。[Windowsの準備手順](../../docs/windows.md)も参照してください。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Build
$cli = ".\spatial\target\release\amenonu-spatial.exe"

# 単一ファイルをHilbert順・256行で出力
& $cli optimize-geoparquet .\data\youto.parquet --output .\youto-256.parquet --sort hilbert --row-group-size 256

# 元の順序で512行ずつに変更
& $cli optimize-geoparquet .\data\youto.parquet --output .\youto-512.parquet --sort none --row-group-size 512

# フォルダー直下の全ファイルを既定のHilbert順・128行で変換
& $cli optimize-geoparquet .\data --output .\optimized
```

Rustだけでビルドする場合は `spatial/` で `cargo build --release --locked -p amenonu-spatial` を実行します。実行時にQGISやPythonは不要です。

## ファイルの扱い

- フォルダー指定では直下の通常ファイルのうち拡張子が `.parquet` または `.geoparquet` のものを順に処理します。サブフォルダーやシンボリックリンクはたどりません。出力フォルダーは必要に応じて作成し、ファイル名を維持します。単一ファイル指定では出力先の親フォルダーを先に作成してください。
- 同名の出力があれば処理前に中止します。ファイルごとに一時ファイルへ書き、完了したものだけを確定します。一括変換の途中でエラーが発生すると、それ以前に完了したファイルは残ります。終了コードは成功が0、入出力・データエラーが1、引数エラーが2です。
- QGISで相対パスを使う場合は、元のフォルダー構成を保って `.qgz` や `.qml` などを出力フォルダーへ別途コピーします。絶対パスの参照先はQGISで変更してください。CLIはプロジェクト設定を書き換えません。
- 列の値、ジオメトリ、CRSを含む `geo` メタデータを維持し、ZSTDレベル3で再圧縮します。行の位置をFIDとして扱う参照や、重なり順に依存する描画はソートで変わる場合があります。順序が重要なときは `--sort none` を使ってください。

## ソート方式と制約

GeoParquetの主ジオメトリ列の `covering.bbox` が指定する浮動小数点列から地物の外接矩形の中心を取得します。各軸をファイルごとに16ビットに正規化し、Hilbert距離の昇順に並べます。同じキーの地物は入力順を維持し、NULLのジオメトリや欠損したBBoxは末尾に置きます。

`covering.bbox` がない場合、ISO WKBの点、線、面、各Multi形式とGeometryCollectionは座標からXY範囲を計算します。Z・Mは並べ替えに使いません。空のWKBジオメトリは末尾に置きます。BBox列は新設しないため、BBoxがないデータでは読み込み側がRow Groupを省略できない場合があります。BBoxのない非WKB形式は `--sort none` を使用してください。

Hilbertソートは1ファイル分の展開データと並べ替え用の情報をメモリに保持します。大きなファイルでは圧縮後の容量を超える空きメモリが必要です。`--sort none` はバッチごとに読み込みます。どちらも書き込み中のRow Group用メモリが必要です。

都市計画の26層を使った事前比較では、東京・大阪・名古屋の市街地で128〜256行が高速でした。全国の全件読み込みや別の地物密度では最適値が変わるため、実際の表示範囲でも比較してください。
