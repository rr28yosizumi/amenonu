# 2026-12-31 レビュー修正結果

[指示書](review-2026-12-31.md)の P1、P2、P3 の順に対応した。基点は `f9292f8`。QGIS-01・02 は既存の `e95104e` で対応済みのため、Qt と実アプリで再検査した。末尾のライブ地図の指摘も再現し、修正した。「今回は変更しないもの」は対象外とした。

## ローカル検査

末尾の表の記号は以下の検査を示す。各行は最終的に成功した検査に対応する。個別の変更ごとに全検査を繰り返したわけではない。

- **S**（sdk） `pnpm check && pnpm test && pnpm build:sdk` で177件成功。`pnpm check:architecture`、`node node_modules/vite/bin/vite.js build && node tools/copy.mjs && node tools/check-size.mjs`、`pnpm exec tsc -p tests/tsconfig.public.json`、`pnpm exec prettier --check 'src/**/*.ts' 'apps/**/*.ts' 'tools/*.mjs' 'tests/*.mjs'` も成功。
- **B**（sdk） `node tools/run.mjs test <名前>` で smoke、style-retry、table-lifecycle、ui、sections が Chrome で成功。UI追加検査は単独でも再実行した。
- **R**（spatial） `cargo fmt --all -- --check`、`cargo clippy --workspace --locked --all-targets -- -D warnings`、`cargo test --workspace --offline --locked`、リリースビルドに成功。56件成功、実DB用2件は無視指定。`cargo test --offline -p amenonu-spatial --no-default-features --test cube portable_api_contract` も成功。
- **I**（sdk） `pnpm test:spatial-interop` で square 9件、JIS 3件、H3 2件、Cubeのスライスが一致。
- **F**（spatial） `sh crates/wasm/build.sh` 後に `AMENONU_XR_MODULE=../sdk/dist/index.js node tests/bindings/wasm.mjs` で15例とCube・スライスが成功。`maturin build --release --locked -m crates/python/Cargo.toml` のwheelを一時展開し、展開先をPYTHONPATHに指定した `python tests/bindings/python_api.py` で6件成功。
- **Q**（ルート） `sh tools/check-qgis.sh` で8件成功。qgis でQGIS付属のPythonを使い `python tests/qt_smoke.py` と `python tests/source_test.py`、Chromiumで `node tests/live.mjs --reconnect` が成功。`qgis/dev/check.sh` は道路色の待機修正後、3.44.17 LTR と 4.4.1、Chromium、HTML比較が成功。

## 性能

メモリ使用量とUIの初期表示については[追加調査と再計測](#追加調査と再計測)も参照。

同一のローカル環境で変更前と各修正後を比較した。入力と計測用スクリプトは一時ファイル。数値はこの環境での観測値である。

| 項目 | 条件 | 変更前 | 変更後 |
|---|---|---:|---:|
| SPA-01 count | 100万点、3回の中央値 | 1.983 秒 | 0.638 秒 |
| SPA-01 mean | 同上 | 3.465 秒 | 1.582 秒 |
| SPA-01 最大RSS | 上記6実行の最大 | 43.62 MiB | 56.31 MiB |
| SPA-03 既存出力／親なし | 同じmean入力、各1回 | 3.515／3.288 秒 | 0.004／0.003 秒 |
| SDK-09・12 穴の検査 | Node、矩形の穴100／400／1,600個、各1回 | 3.49／19.34／251.51 ms | 2.19／2.52／6.60 ms |
| SDK-10 初回処理 | Chrome、UI 10,000件、size=0、地図1／2／4／8枚 | 52／63／61.2／135.7 ms | 56.4／66.8／90.6／142.2 ms |
| SDK-11 接地 | 合成タイル30枚目／累計 | 15.413／214.50 ms | 0.461／22.63 ms |
| SDK-11 再送対象 | positionの更新バイト数の合計 | 63.86 MiB | 4.12 MiB |

- Spatial は release CLI の `aggregate 設定.json data.ndjson --threads 8 --memory-mib 64`。バッチ16,384、H3解像度12、986,258セル、退避6回。元レビューの入力は再利用できず、32ビット線形合同法（初期値42、乗数1664525、加数1013904223）の出力を2の32乗で割り、経度139、緯度35にそれぞれ加え、次の乱数を値にした。Pythonの単調時計と子プロセスの最大RSSで計測。SQLiteキャッシュは据え置いた。整列でRSSは増えたが、出力は両集計ともバイト一致。出力エラーは両方とも終了コード1で、既存内容も保持された。
- 穴は50×50の正方形の中に一辺0.4の正方形を間隔1で格子状に配置した。接地は12,000頂点ずつ1枚ずつ追加した。再送量は頂点属性の版から算出し、GPU通信や実際のPLATEAUを計測した値ではない。
- UI は `node tests/ui-bench.mjs` と同じベンチを `node tools/run.mjs bench ui` で比較した。初回の first は全条件で増えた。各条件1標本で、操作中の再生成時間は測っていない。元レビューのスタブでは4層×10回で40回再生成。修正後のChromeでは同一フレームで非ゼロの不透明度を40回変えて再生成0回、表示を40回切り替えて1回。初期表示の高速化は確認できていない。

## 検証の限界と指示との差分

- 使い捨てのPostGIS・MySQL環境がなく、databases_match_files と commit_and_rollback は未実施。GitHub Actionsの実行と所要時間、XR実機、上記以外のブラウザースイートは未確認。CIのタイムアウトは暫定値。XR許可はスタブで確認した。
- SPA-02 は指定の受理例の一部がRustの最短表現と末尾1桁で異なる。同じf64に丸められ、正規化した符号・指数・有効桁数が最短表現と一致する別表記も受理する。実DBが返す表記は未検証。
- 共通の処理に関わるSDK-03・04と05・06はそれぞれまとめ、07の回帰テストは08に含めた。SDK-12の穴の処理は指示どおり09に含めた。ARC-01はイベントの登録・解除と可視性を共通化し、操作ごとの挙動は各クラスに残した。既存のRust、TypeScript、Pythonの実装とテスト基盤を維持した。
- すべての項目で修正前のテスト失敗を記録したわけではない。構造整理やデモの一部は既存テストと静的検査で確認した。断面デモの起動失敗とホイール時のパネル再生成回数には専用の自動検査がない。相対参照・独自プロトコルは修正後の動作を確認した。

## 変更ファイルと検査の対応

| 項目 | コミット | 検査 | 変更・確認内容 | 対象ファイル |
|---|---|---|---|---|
| SDK-01 | `0a31136` | S B | 遅延150 ms、移動後のキャッシュ、503後の再試行を画素で検査 | `.github/workflows/sdk.yml`<br>`sdk/src/raster.ts`<br>`sdk/tests/style-retry.mjs`<br>`sdk/tools/run.mjs` |
| SPA-01 | `d0fac21` | R | 退避キーを整列。複数回の退避と退避なしで各グリッド・Cubeの集計結果を比較 | `spatial/crates/pipeline/src/spill.rs`<br>`spatial/crates/pipeline/tests/execution.rs`<br>`spatial/docs/pipeline.md` |
| SPA-02 | `38b69f7` | R | numeric_limits で指数表記、精度、範囲、アンダーフローを検査 | `spatial/crates/db/src/lib.rs` |
| SPA-03 | `4e6350f` | R | Grid・Cubeの出力先を先に検査。既存ファイルを保護 | `spatial/crates/cli/src/main.rs`<br>`spatial/crates/cli/tests/outputs.rs`<br>`spatial/crates/files/src/output.rs`<br>`spatial/crates/pipeline/src/connector.rs`<br>`spatial/crates/pipeline/src/lib.rs` |
| SPA-04 | `b29c2e7` | R Q F | CLIの機能照会とQGISの非同期確認。CLIとバインディングの契約を検査 | `qgis/amenonu_qgis/core.py`<br>`qgis/amenonu_qgis/job.py`<br>`qgis/amenonu_qgis/plugin.py`<br>`qgis/tests/pipeline.py`<br>`spatial/crates/cli/src/live.rs`<br>`spatial/crates/cli/src/main.rs`<br>`spatial/crates/cli/tests/cube.rs`<br>`spatial/docs/api.md`<br>`spatial/tests/bindings/python_api.py`<br>`spatial/tests/bindings/wasm.mjs` |
| SDK-03・04 | `adad608` | S B | 読み込み中の解除・置換とTable生成失敗からの復帰。次行のテストで検査 | `sdk/apps/explorer/main.ts`<br>`sdk/src/map-base.ts`<br>`sdk/src/table.ts` |
| SDK-05・06 | `cce11bf` | S B | XR許可待ちと複数ポインターの操作をスタブとブラウザーで検査 | `sdk/src/table.ts`<br>`sdk/tests/table-lifecycle.mjs`<br>`sdk/tools/run.mjs` |
| SDK-02 | `5680f1e` | S B | 透過切替と断面のオフライン描画を検査 | `.github/workflows/sdk.yml`<br>`sdk/apps/sections/main.ts`<br>`sdk/src/engine-core.ts`<br>`sdk/src/opacity.ts`<br>`sdk/src/section-mesh.ts`<br>`sdk/src/section.ts`<br>`sdk/tests/section.test.mjs`<br>`sdk/tests/sections.mjs`<br>`sdk/tests/style-retry.mjs` |
| SDK-07 | `043499d` | S | 3D Tilesの再試行回数と破棄時の停止。次行で検査 | `sdk/src/city.ts`<br>`sdk/src/regions.ts`<br>`sdk/src/tile-provider.ts` |
| SDK-08 | `76bb9d4` | S | DEMの経度折り返し、静止中の再試行、タイル復旧 | `sdk/src/dem.ts`<br>`sdk/tests/terrain.test.mjs` |
| SDK-09・12 | `bed61f2` | S | 接点・重複頂点・不正地物の識別と、穴の外接矩形による比較の省略 | `sdk/src/features-data.ts`<br>`sdk/src/geo-input.ts`<br>`sdk/src/measure.ts`<br>`sdk/tests/topology.test.mjs` |
| SDK-10 | `8427119` | S B | 一覧更新をフレーム単位に集約。末尾の追加検査も参照 | `sdk/src/ui/view.ts`<br>`sdk/tests/ui.mjs` |
| SDK-11 | `00dc2c9` | S | 接地の待ち時間を共通化。差分と一括の一致、頂点更新範囲、リセットを検査 | `sdk/src/engine-core.ts`<br>`sdk/src/ground.ts`<br>`sdk/src/table.ts`<br>`sdk/tests/terrain.test.mjs` |
| QGIS-03 | `30b145b` | Q | 模擬時計で4回失敗後の全体再同期、403停止、5分上限を検査 | `qgis/USAGE.md`<br>`qgis/tests/live.mjs`<br>`qgis/viewer/main.js` |
| CI-01 | `a5097ee` | S R I Q | テスト名、Cubeのスライス、Qt検査、CLIのビルドとジョブ制限を追加 | `.github/workflows/integration.yml`<br>`.github/workflows/spatial.yml`<br>`sdk/tests/commands.test.mjs`<br>`sdk/tools/run.mjs`<br>`tests/integration/spatial-interop.mjs`<br>`tools/check-qgis.sh` |
| SPA-05 | `118f59a` | R | Cubeの時間刻みとボクセル番号について整数値の小数表記を検査 | `spatial/crates/core/src/cube.rs`<br>`spatial/crates/core/tests/cube.rs` |
| QGIS-04 | `f71b2b6` | Q | 非有限値のエラーに項目と地物を含むことを検査 | `qgis/amenonu_qgis/source.py`<br>`qgis/tests/source_test.py` |
| SDK-12 | `f6e2175` | S | 不正な同期入力・中断済みシグナルでも進行中の読み込みを保持 | `sdk/src/geo-layer.ts`<br>`sdk/tests/compare.test.mjs` |
| SDK-12 | `12956a3` | S | 共有メモの受信時計に上限を設定しローカル編集を検査 | `sdk/docs/19-studio.md`<br>`sdk/src/ui/notes.ts`<br>`sdk/tests/studio.test.mjs` |
| SDK-12 | `e085c4b` | S | 出典を表示フレームに紐付け、解析キャッシュを制限 | `sdk/src/engine-core.ts`<br>`sdk/src/raster.ts`<br>`sdk/tests/review.test.mjs` |
| SDK-12 | `7fa528d` | S | 非表示のライブ地図の先読み抑止を検査 | `sdk/src/engine-core.ts`<br>`sdk/src/table.ts`<br>`sdk/tests/review.test.mjs` |
| SDK-12 | `6cd284f` | S B | 断面デモの起動エラー表示。既存の正常系で検査 | `sdk/apps/explorer/main.ts` |
| SDK-12 | `8f6ba8c` | S B | 同じ選択のホイール操作でパネル再生成を省略。既存UI検査 | `sdk/apps/explorer/multi.ts` |
| SDK-12 | `2e39372` | S | 置換失敗時に古い出典とPLATEAU状態を残さない | `sdk/src/engine-core.ts`<br>`sdk/tests/review.test.mjs` |
| ARC-01 | `e99df7d` | S B | イベント登録・解除とキャプチャ喪失の処理を共有。既存操作テスト | `sdk/src/pointer.ts`<br>`sdk/src/table.ts` |
| ARC-01 | `7e10c67` | S B | 描画・出典・入力の可視性判定を共有。既存回帰テスト | `sdk/src/engine-core.ts`<br>`sdk/src/inputs.ts`<br>`sdk/src/visibility.ts` |
| ARC-01 | `510cb3a` | S B | Tableの内部引数を名前付きに変更。型・生成テスト | `sdk/src/map-base.ts`<br>`sdk/src/table.ts` |
| ARC-02 | `8e36fa1` | R | CLIの解析と入出力の生成を分離。既存CLIテストをそのまま実行 | `spatial/crates/cli/src/main.rs` |
| ARC-02 | `106ffb6` | R I | Cubeのキー表現を退避処理と共有。往復テストを追加 | `spatial/crates/pipeline/src/cube.rs`<br>`spatial/crates/pipeline/src/spill.rs` |
| SDK-01 | `5d1d261` | B | スタイル内の相対GeoJSON参照と独自プロトコルをChromeで検査 | `sdk/tests/style-retry.mjs` |
| 未確認・ライブ地図 | `54fd71d` | S B | 分解表示で初回しか層を要求しない現象を再現。移動・ズーム・スタイル変更と同一画面の重複抑止を検査 | `sdk/src/engine-core.ts`<br>`sdk/tests/table-lifecycle.mjs` |
| QGIS-03関連 | `17dd2f1` | Q | 建物と道路の更新が別々に届くため道路色の同期も待って検査 | `qgis/tests/original.mjs` |
| SDK-10 | `cd4bd38` | B | 40回ずつの不透明度・表示変更と、非表示時の一覧・フォーカスを検査 | `sdk/tests/ui.mjs` |

## 追加調査と再計測

2027-01-01 に `7aaad38` を基準として測定した。上の初回レビューの測定値はそのまま残している。

### 集計メモリ

`5b4e71f` で `spatial/crates/pipeline/src/spill.rs` を変更した。従来はハッシュ表の領域を保持したまま、退避する最大196,608セルの状態を別配列へ移し、符号化したキーにもセルごとにヒープ領域を確保していた。現在は状態を参照し、H3 Gridでは64ビット整数と参照だけを並べ替える。その他のキーは連続したバイト列に詰めて範囲と参照を並べ替える。SQLiteへの書き込み順、キャッシュ設定、セル上限は維持した。

上記と同じ100万点とオプションで変更前後のrelease CLIを交互に各3回実行した。時間は中央値、RSSは各3回の最大。正方形は中心139.5度・35.5度、20 m、rings 3,100、980,468セル。各回とも `cmp` で出力が一致した。

| 集計 | 時間の変更前 → 後 | 最大RSSの変更前 → 後 |
|---|---:|---:|
| H3 count | 0.637 → 0.610 秒 | 56.33 → 43.77 MiB |
| H3 mean | 1.560 → 1.546 秒 | 55.55 → 43.50 MiB |
| 正方形 count | 0.718 → 0.685 秒 | 55.64 → 43.52 MiB |

### UIの初回更新

`832e63f` で `sdk/tests/ui-bench.mjs` に反復測定と処理別の時間を追加した。各版の本番ビルドに同じ計測コードを使い、sdkで `UI_SETUP_SAMPLES=7 pnpm bench ui` 相当を実行した。Chrome、1440×930、オフライン、ステレオ無効、ピン1万件と1万頂点の経路1本。各条件でページを開き直し、100件、1,000件の後に1万件を計測した。表は7回の中央値（ms）。firstはデータ生成から最初の maps.update が戻るまでで、ページ読込、GPUの描画完了、画面への提示は含まない。各列の中央値は独立に求めた。

| 地図数 | SDK-10直前 bed61f2 | 今回の変更前 | 今回の変更後 | データ登録 前 → 後 | 描画更新 前 → 後 |
|---:|---:|---:|---:|---:|---:|
| 1 | 46.6 | 49.3 | 30.3 | 26.8 → 14.7 | 19.4 → 13.6 |
| 2 | 52.2 | 54.5 | 42.8 | 19.3 → 14.8 | 33.9 → 24.8 |
| 4 | 71.2 | 74.1 | 49.7 | 15.5 → 11.7 | 56.1 → 38.0 |
| 8 | 116.1 | 111.7 | 79.2 | 17.1 → 13.0 | 95.5 → 63.3 |

旧版と今回の変更前の分布は重なる。例えば地図4枚で62.8～76.0 msと59.9～78.2 msだった。ベンチマークは計測前にUIを再生成し、対象の地図に読み上げ用一覧がないことも確認した。前回の各1標本の差をSDK-10の影響と特定する根拠は得られなかった。

改善は既存のTypeScript描画処理内で実施した。`ui/data.ts` は入力をまとめて複製し、検証完了後に反映する。`ui/layout.ts` はメッセージがないピンのキー文字列化とアンカー登録を省略する。`ui/graphics.ts` は同じ描画バッチで連続する同色の解析を省き、一時ベクトルを再利用する。各最適化の寄与は個別には分離していない。

### 追加検査

- Spatial の `crates/pipeline/tests/execution.rs` でGridとCubeに2セル上限を追加し、複数キーの並べ替えと繰り返し退避を検査した。fmt、Clippy、workspaceテストが成功。56件成功、実DB用2件は未実施。
- SDK の `tests/ui.test.mjs` に入力の独立性・一括検証と、描画バッファ拡張・再利用時の色と寸法の検査を追加した。型検査、179件のテスト、SDK・アプリビルド、構成、サイズ、Prettier、Chromeのsmoke・ui・studio、Spatial連携が成功した。
