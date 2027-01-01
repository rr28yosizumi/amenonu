# Amenonu Spatial 0.9.0 — WASM・Python

[時空間集計・Voxel](../../spec/cube/README.md) の設定も同じAPIで利用できる。以下はGrid 1.0の例。

両方のAPIが Rust の [Aggregator](../crates/core/src/aggregate.rs) を使用する。入力設定は [Grid 1.0](../../spec/grid/README.md) の cells が空のオブジェクト。正方形・標準地域メッシュ・H3と count / sum / mean / min / max に対応する。出力は検証済みの Grid 1.0 オブジェクト。経度、緯度の順で指定し、timeMs はUTCのUnixミリ秒。期間は開始を含み、終了を含まない。

## ブラウザとNode.js

リポジトリ直下で実行する。ビルドにはRust stableと、Cargo.lockに対応する wasm-bindgen-cli が必要。

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.132
sh crates/wasm/build.sh
# 必要に応じてローカル配布用にパッケージ化
(cd target/web && pnpm pack --pack-destination ..)
```

target/web 全体をアプリの /amenonu/ に配置し、.wasm を application/wasm で配信する。HTTP経由で読み込む。以下は examples も公開した場合の例。バンドラーでは作成した .tgz をローカル依存に追加し、amenonu-spatial-wasm からインポートできる。バンドル後も native_bg.wasm の参照先を確認する。

```js
import init, { aggregate, cellId, validateGrid } from "/amenonu/index.js";

await init();
const config = await (await fetch("/examples/h3.json")).json();
const data = await (await fetch("/examples/points.ndjson")).text();
const grid = aggregate(config, data, { maxCells: 1024 });
validateGrid(grid);
console.log(cellId(config, 139.767125, 35.681236), grid.cells);
```

Node.jsではファイルをバイト列で渡す。ESMの例は [結合テスト](../tests/bindings/wasm.mjs) にある。

```js
import { readFile } from "node:fs/promises";
import init from "./target/web/index.js";
await init({ module_or_path: await readFile("./target/web/native_bg.wasm") });
```

### XRで大きなファイルを集計する

同期APIは呼び出したスレッドで計算する。XRの描画ループと分離する場合は同梱の [Web Worker](../crates/wasm/web/worker.js) を使う。File または Blob を渡すとUTF-8のNDJSONを逐次デコードし、チャンク境界の未完行を次の読込に持ち越す。メインスレッドで全文を文字列化する必要はない。

```js
// file は <input type="file"> の files[0]、config は上記の設定。
// parseSpatialGrid と analyzeGrid はXR側でインポートする。
const worker = new Worker("/amenonu/worker.js", { type: "module" });
worker.onmessage = ({ data }) => {
  if (data.error) return console.error(data.error);
  const { spec, values, metric } = parseSpatialGrid(data.grid);
  const layer = analyzeGrid(spec, values, { unit: metric.unit });
  console.log(data.stats, layer.items);
};
worker.onerror = console.error;
worker.postMessage({ config, input: file, maxCells: 1024 });
```

1ジョブにつき1ワーカー。中止には worker.terminate() を使う。ワーカーにはNDJSON文字列も渡せる。現行XRの parseSpatialGrid は最大1,024セル、正方形は rings が15以下。大きな範囲では解像度を下げるか範囲を分割する。maxCells はセルの切り捨てを行わず、超過時にエラーを返す。WASMは逐次集計で、DBドライバー、並列パイプライン、一時退避は含めない。

## Python・Jupyter

CPython 3.9以上の通常のGIL付き環境向けにPyO3のabi3を使用する。OSとCPUが異なる場合はその環境でwheelを作成する。リポジトリ直下から仮想環境で実行する。

```sh
python3 -m venv target/venv
. target/venv/bin/activate
python -m pip install 'maturin>=1.9,<2'
maturin build --release --locked -m crates/python/Cargo.toml -i python
python -m pip install target/wheels/amenonu_spatial-0.9.0-*.whl
```

```python
from pathlib import Path
import json
import amenonu_spatial as amenonu

config = json.loads(Path("examples/h3.json").read_text())
grid = amenonu.aggregate_file(config, "examples/points.parquet",
                            threads=4, memory_mib=64)
amenonu.validate_grid(grid)
print(grid["cells"])  # 1セル、合計42
print(amenonu.cell_id(config, 139.767125, 35.681236))

engine = amenonu.Aggregator(config, max_cells=1024)
engine.push({"lon": 139.767125, "lat": 35.681236,
             "timeMs": 1735689600000, "value": 12})
print(engine.stats())
result = engine.finish()
```

aggregate_file は[共通ファイル入力](inputs.md)と[並列パイプライン](pipeline.md)を直接呼び出す。NDJSON、CSV、GeoJSON、Parquet、GeoParquetが対象。拡張子を上書きする場合は format="csv" などを指定する。列指定は columns={"lon":"x","lat":"y","value":"v","timeMs":"t"}。GeoParquetの形状列は geometry で指定する。memory_mib は集計側の予算で、デコード・最終JSON・Python辞書のメモリは別途必要。ファイル処理、NDJSONバッチ処理、集計確定時にはGILを解放する。

## 共通API

|JavaScript|Python|動作|
|---|---|---|
|apiInfo()|api_info()|バージョン・対応スキーマ・グリッド・集計方法を取得|
|aggregate(config, points, options)|aggregate(config, points, max_cells=...)|点オブジェクトの反復可能な入力またはNDJSON文字列を一括集計|
|new Aggregator(config, options)|Aggregator(config, max_cells=...)|逐次集計を開始。セル数上限は省略時なし|
|push(point)|push(point)|1点追加|
|pushBatch(points)|push_batch(points)|配列を最大1,024件ずつに分割して追加。Pythonはリストとタプルに対応|
|pushNDJSON(text)|push_ndjson(text)|完全な行のまとまりを追加。文字列の最終改行は任意|
|stats()|stats()|確定前の included、outside、outOfTime、missing|
|finish()|finish()|結果を一度だけ取得。JSでは途中で破棄するとき free() を使う|
|cellId(config, lon, lat)|cell_id(config, lon, lat)|所属ID。格子の範囲外は null / None|
|validateGrid(grid)|validate_grid(grid)|Grid 1.0を検証。エラー時に例外|

値の null と 0 は区別される。無効座標、期間指定時の時刻欠落、集計上限超過等は例外になる。JSON変換・解析・集計の失敗後は部分結果を返さず、再開にはインスタンスを作り直す。診断の行番号は各バッチ内の1始まり。セル上限はプロセスのメモリ上限ではない。直接DB接続や6形式への保存には[CLI](outputs.md)を使用する。

[0.9.0 の互換範囲と計測結果](api.md)も参照。

## 検証

両パッケージをビルドし、Pythonの仮想環境を有効にした状態で実行する。

```sh
cargo build --locked --release -p amenonu-spatial
python tests/bindings/python_api.py
node tests/bindings/wasm.mjs
# XRのビルドがある場合のみ、AMENONU_XR_MODULE に dist/index.js のパスを指定
npm install --prefix target/browser --no-save playwright-core@1.66.1 typescript@5.9.3
target/browser/node_modules/.bin/tsc --noEmit --strict --target es2022 --module nodenext --lib es2022,dom tests/bindings/types.mts
target/browser/node_modules/.bin/playwright-core install chromium
PLAYWRIGHT_MODULE=target/browser/node_modules/playwright-core/index.mjs node tests/bindings/browser.mjs
```

両言語で3格子×5集計の結果をCLIと照合。Pythonは5入力形式、JavaScriptはXR側の parseSpatialGrid と analyzeGrid も確認した。

### 100万点の動作確認

```sh
mkdir -p target/bench07
cargo run --release --locked -p amenonu-spatial-files --example generate_inputs -- target/bench07 250000
cargo run --release --locked -p amenonu-spatial-files --example benchmark_ndjson < target/bench07/points.csv > target/bench07/points.ndjson
target/release/amenonu-spatial aggregate examples/h3.json target/bench07/points.csv > target/bench07/expected.json
python tests/bindings/measure.py
PLAYWRIGHT_MODULE=target/browser/node_modules/playwright-core/index.mjs node tests/bindings/browser.mjs target/bench07/points.ndjson
```

macOS arm64、release、H3解像度10、同じ合成データで各2回測定。両方とも1,903セルの全結果がCLIと一致した。XR表示上限を超えるため、この測定は集計のみ。

- Chromium 159のWorkerはNDJSONのFile選択後、ワーカー起動から結果受信まで0.77〜0.79秒。終了時のWASM線形メモリは3.44 MiB。ブラウザ全体の使用量は含まない。
- CPython 3.12はParquetを4スレッドで読み込み、辞書を返すまで0.07〜0.08秒。プロセス最大RSSは約23 MiB。

入力形式、処理範囲、メモリ指標が異なるため、言語間の速度比較には使えない。
