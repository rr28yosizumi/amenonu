# Amenonu 0.21.0　ブラウザー内の地理データ処理

[サンプルを開く](http://127.0.0.1:5173/?multi&compare&offline) ｜ [入力座標系とタイルAPI](30-tiles.md)

「同期比較・地理データ」で「全国の分布例（2万点）」または「中心付近の密集例（2,500点）」を選ぶ。表示中の地図をズームすると密集地点が分かれる。「密集時の簡略化」を外して同じ例を読み直すと個別表示になる。ファイルはローカルで処理する。読み込み時間、座標系と使用した検索方式を表示し、読み込み中は中止できる。

## APIとライフサイクル

```ts
const controller = new AbortController()
const options = {
  sourceCRS: "auto", tiling: "auto", search: "auto", density: "auto"
} as const
const layer = await engine.createGeoLayerAsync(
  "stations", file, options, controller.signal
)
layer.addTo(left)
layer.addTo(right)
console.log(layer.searchBackend, layer.candidateCount(left))

// 既存の表示とスタイルを維持したままデータを交換
await layer.replaceAsync(nextFile, { ...options, density: "exact" })
layer.dispose()
```

- 非同期APIはFile、Blob、JSON文字列、GeoJSONオブジェクトを受け取る。巨大なオブジェクトはWorkerへの送信時にも複製コストがかかるのでFileまたはBlobを推奨する。独自関数アダプターは同期APIに限る。
- 読み込みごとに専用のモジュールWorkerを起動する。JSON解析、座標変換、検証、空間索引の構築を行い、地物と属性は1,024件ずつ、索引は転送可能なArrayBufferで渡す。メイン側は最終メッセージ受信後に索引をWasmメモリへコピーして、全地図の参照を一括更新する。Workerがない環境では同一スレッドで処理する。Workerの起動や読み込みに失敗した場合はPromiseを棄却する。
- 中止には処理中に `controller.abort()` を呼ぶ。後続の差し替えや破棄でも処理中のWorkerを終了する。更新失敗時は直前の有効なデータを保持する。手動の差し替えで設定を省略すると前回の設定を継承する。
- `tiling` の既定閾値は従来の1,000地物または8,000頂点。`search` はauto、wasm、jsから選ぶ。autoではWasmが利用できない場合にJSで矩形を走査する。wasm指定時に初期化できなければエラー。索引が無効な場合、searchBackendはundefined。配布時にはモジュールWorkerのURLを処理できるバンドラーとWorker実行が許可された環境を使う。
- 索引と属性は地図間で共有する。Rustの中央値分割で各部分木に矩形を持たせ、表示タイルに交差する枝を検索する。経度を展開して日付変更線を処理し、候補は元の順に並べる。線と面は外接矩形による候補なので、実形状と交差しない候補を含む。描画では元の形状を使う。getTileはMapLibreのgeoJSONToTileで要求範囲の候補だけを切り出す。
- 全件を端末メモリに保持する。索引本体は1地物72バイトで10万件なら約6.9 MiB。地物、属性、作業領域、Worker処理中の一時コピーは別途必要になる。低ズームで多数の地物を含むタイルの生成や、非常に長い単一地物の転送には負荷が残る。ディスク向けの事前タイル生成とPMTiles変換・部分読み込みはこの作業の対象外。

## 密度別の描画

索引付きレイヤーでは地図ごとに判定する。ボード上のピンが256、1,024、4,096件を超えると、視角から決まる集約幅に段階的な下限を設ける。選択したピンは単独で表示し、集約の構成IDはヒット情報のmembersに保持する。キーボード用の一覧は200件ずつ展開できる。

候補の線の合計頂点数が4,000、16,000を超えた場合、平坦な区間の簡略化に用いる距離と誤差の閾値を2倍、4倍にする。両端、累積距離と元データを保持する。選択・フォーカス中は通常精度で描き、DEM上の線とポリゴンの形状には追加の間引きを適用しない。densityのexactは新しい密度別の処理を無効にし、従来の描画精度を使用する。

## 測定結果

### 初期負荷

0.20では標準GeoJSONから作った地物を再度複製し、属性も個別に複製した後、全件を別のGeoJSONに再構成してタイル階層を生成していた。0.21では所有権のある地物をそのまま検証し、同期時の属性コピーを一括化した。描画候補の探索と個別タイルの生成を分離した。

Node.js 24で変換済みの点から索引を作る区間だけを測定した。新旧交互の各4回の中央値。2万点は19.22→6.47 ms、10万点は102.16→24.52 ms。10万点で1件を含む最初のタイル取得は0.02→0.04 ms。全体のタイル階層の生成を初回取得まで遅らせた試作では約71 msかかったため、対象候補だけを切り出す方式を採用した。[索引測定](benchmarks/index-0.21.0.json)

### 10万点の読み込みと100地点の検索

Chrome 159、1280×900、単眼、地図1枚。EPSG:3857の模擬観測点を日本周辺に分布させ、1点だけ見える地点で測定した。File相当のBlobから読み込み、地図へ追加する直前までを計測。新旧の実行順を反転した各4回の中央値。JS走査は2回。最大フレーム間隔は読み込み中のrequestAnimationFrameの最大間隔を試行ごとに求めた。

|方式|読込完了|最大フレーム間隔|100地点の候補検索合計|
|---|---:|---:|---:|
|0.20 同期|392.4 ms|392.6 ms|1.50 ms|
|0.21 同期＋Wasm|180.9 ms|181.2 ms|0.20 ms|
|0.21 Worker＋Wasm|195.9 ms|33.8 ms|0.15 ms|
|0.21 同期＋JS走査|159.0 ms|159.2 ms|22.05 ms|

Workerには起動とデータ転送の費用がある。読み込み中の最大フレーム間隔は最悪37.5 msで、常時60 fpsは達成していない。100地点の候補総数はいずれも16。WasmとJS走査の差には探索アルゴリズムの差も含む。サブミリ秒の値はタイマー分解能の影響を受ける。

[旧版](benchmarks/load-0.20.0.json) ｜ [新版](benchmarks/load-0.21.0.json) ｜ [逆順の旧版](benchmarks/load-0.20.0-reverse.json) ｜ [逆順の新版](benchmarks/load-0.21.0-reverse.json)

### 静止時のGPU

同じ試験で90フレームのGPU p95を測り、各試行の中央値を比較した。三角形数は逆順試験で記録した。

|条件|0.20|0.21|三角形数|
|---|---:|---:|---:|
|2,500点密集、全件表示|9.22 ms|9.42 ms|320,008 → 320,008|
|2,500点密集、自動集約|9.22 ms|0.80 ms|320,008 → 956|
|10万点中1点表示、Worker利用|0.97 ms|2.13 ms|132 → 132|

密集時は重なるピンの描画量が多い。9個に集約して全2,500件のIDを保持した。疎な条件では改善を確認できない。別々のブラウザーを起動した上表の旧版だけでもGPU p95が約0.33〜1.60 msに分かれた。そこで同じChromeで旧→新→新→旧と交互に開き、各90フレームの準備後に2回ずつ計測した。中央値は2.28→2.35 ms。両版とも全測定区間で候補検索0回、描画命令7回、132三角形だった。静止中に検索や追加の描画命令が増えた形跡はない。GPU動作周波数や他プロセスは制御しておらず、残差の原因は特定できていない。[同一Chromeでの追試](benchmarks/idle-0.21.0.json)

前回と同じ地図2枚・2万点の自動分割試験では作成時間が74.1→25.8 ms、GPU p95が1.12→0.49 ms。各2回の平均で、0.21の分割なしも0.47 msだった。異なる実行時点の比較のためGPUの改善率を一般化しない。[前回](benchmarks/tiles-0.20.0.json) ｜ [今回](benchmarks/tiles-0.21.0.json)

上記のブラウザー比較後に、個別タイル取得を候補限定に変更した。最終ビルドの[追加試験](benchmarks/load-0.21.0-final.json)では10万点のWorker読込は226〜230 ms、最大フレーム間隔30〜32 ms、2,500点集約時のGPU p95は1.61〜1.62 msだった。[最終ビルドの2万点試験](benchmarks/tiles-0.21.0-final.json)で自動分割の作成時間は41.4 ms、GPU p95は1.60 ms（分割なし1.55 ms）。比較表には新旧を対にして測った結果を使用している。

## 再現手順

既存SDKとWeb API、Chrome試験はTypeScriptとJavaScriptを使用する。再利用する空間索引は外部クレートなしの安定版Rustで実装した。通常のSDKビルドは組み込み済みのWasmを使用する。Rustコードを変更した場合は以下を実行し、生成したsrc/search-wasm.tsをソースと併せて管理する。

```sh
rustup target add wasm32-unknown-unknown --toolchain stable
(cd wasm/search && cargo +stable fmt --check && cargo +stable clippy --all-targets -- -D warnings && cargo +stable test)
pnpm build:wasm
pnpm check
pnpm test
pnpm build
pnpm test:geo-tiles
pnpm bench:geo-load
```

比較用に旧版のbuildと、依存関係を解決できる旧版distを保存する。BASELINEは旧版のビルドディレクトリ、RESULTは測定結果の保存先。

```sh
BUILD_DIR="$BASELINE" RESULT=tests/old.json pnpm bench:geo-load
RESULT=tests/new.json pnpm bench:geo-load
BASELINE="$BASELINE" node tests/geo-idle.mjs
node --expose-gc tests/geo-index.mjs "$OLD_DIST/geo-tiles.js"
```
