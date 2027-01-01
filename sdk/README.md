# Amenonu 0.35.0

[地理データの持ち込み](docs/input.md) ・ [実機試験票](docs/input-devices.md)

WebGL 2、WebXR、MapLibre GL JS、Three.jsによる地図SDKとサンプル。現段階は実機検証前の開発版。UnityやUnreal Engineは不要。

![軌跡、発光する境界、ランドマークを2枚の地図に表示した例](docs/studio.jpg)

[両眼描画・空間エフェクトと負荷試験](docs/effects.md) ｜ [公開API](docs/api.md) ｜ [設計](docs/architecture.md) ｜ [性能比較](docs/sections.md#実配信の負荷試験) ｜ [変更履歴](CHANGELOG.md)

[サンプルと機能別ガイド](docs/README.md) ・ [共同作業と現地AR](docs/city-lab.md) ・ [広域地図](docs/wide.md)

## 名前の由来

Amenonu（アメノヌ）は、『古事記』の国生み神話に登場する[天沼矛（あめのぬぼこ）](https://kojiki.kokugakuin.ac.jp/shinmei/onogoroshima/)にちなんだ名前です。イザナギとイザナミが海をかき混ぜて矛を引き上げると、矛の先から滴った塩が積み重なり、オノゴロ島ができました。

「あめのぬぼこ」から、あえて最後の「矛」を取りました。Amenonu が用意するのは、地形や建物、さまざまなデータを重ねられる空間です。そこに何を描き、どんな世界をつくるか。最後の「矛」は、使う人の手にあります。

## 最初に試す

**全国地図の取得は不要です。** Node.js 24 と pnpm 11 を用意し、`sdk/` で以下を実行します。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

[最小サンプル](http://127.0.0.1:5173/apps/minimal/) または [XR動作確認・合成都市](http://127.0.0.1:5173/apps/hello/) を開きます。端末対応の自動診断と30秒計測は通常画面でも使えます。端末用の静的ファイルは `pnpm build:hello` で `build-hello/` に生成します。

[目的別クイックスタート](docs/quickstart.md) ｜ [実機互換性と検証手順](docs/xr-validation.md)

## 日本地図を使うデモ

Node.js 24、pnpm 11、Git、curl、WebGL 2対応ブラウザーを使用する。全国版サンプルの地図はリポジトリに含めていない。取得には約1.5 GiB、サンプルの本番ビルドではコピー用にさらに同程度の空き容量を見込む。

```sh
pnpm install --frozen-lockfile
pnpm data
pnpm dev
```

起動後に [Japan Explorer](http://127.0.0.1:5173/) を開く。以下のデモはローカルサーバーで動作する。Vite が別のポートを表示した場合はその番号に読み替える。[オフライン用の表示](http://127.0.0.1:5173/?offline) も最初に pnpm data が必要。

|デモ|操作・API|
|---|---|
|[街を歩く](http://127.0.0.1:5173/?field&offline) / [東京の実配信](http://127.0.0.1:5173/?field) / [大阪の実配信](http://127.0.0.1:5173/?field&osaka)|[実行できるHTML](http://127.0.0.1:5173/field.html) ／ [路面画質](docs/field-ground.md) ／ [大阪の横断歩道・負荷試験](docs/field-passes.md) ／ [道路網と広域歩行](docs/field-routing.md) ／ [GeoField](docs/field.md) で卓上から一人称へ。[経路探索・歩行面のWorker化と連続飛行](docs/field-stream.md) ／ [サンプルコード](apps/field/recipes.ts)。WASD、ドラッグ、歩行面、ミニマップ、群衆、両眼プレビュー|
|[富士山の断面](http://127.0.0.1:5173/?sections)・[東京駅の都市断面](http://127.0.0.1:5173/?sections&city)|最大4面のDEM切断、PLATEAUの閉塞補修、建物を含む見通し、ソフトシャドー・ブルーム・空気遠近法。[APIと性能試験](docs/sections.md)|
|[地図を空間に配置](http://127.0.0.1:5173/?objects&offline)|地図外の視点操作、WASD移動、3軸回転、両手操作、高さ、直径、地理範囲。[操作とコード](docs/objects.md)|
|[共有卓上](http://127.0.0.1:5173/?table&tabletop=engine&shape=circle&offline&idle&gpu)|主地図は2Dと同じMapLibreを使用。「共有卓上」の切り替えで再読み込み。|
|[PLATEAU実配信とGPU計測](http://127.0.0.1:5173/?table&tabletop=engine&shape=circle&plateau&gpu&lod=lod2)|建物と地形を取得する。「静止時の省電力」で描画回数を比較できる。|
|[10万点読み込み](http://127.0.0.1:5173/?multi&compare&n=1&offline)|「Worker 負荷試験」で生成・読み込み・中止を試す。|
|[省電力表示と穴のある区域](http://127.0.0.1:5173/?multi&compare&offline&n=1)|「静止時の省電力」と「密集時の簡略化」を切り替えて比較。簡略化の変更は再読込時に適用。|
|[非同期読込と密集地点の集約](http://127.0.0.1:5173/?multi&compare&offline)|[Worker、Rust/Wasm空間索引、10万点の検証](docs/31-geo-performance.md)|
|[全国2万点と座標変換](http://127.0.0.1:5173/?multi&compare&offline)|[自動タイル分割、座標系の指定とPLATEAU実測](docs/30-tiles.md)|
|[分析レイヤーの比較](http://127.0.0.1:5173/?multi&grid&stats&split&offline&n=1)|[独立分解とセルの連動選択](docs/28-grid-stack.md)|
|[統計グリッドの立体表示](http://127.0.0.1:5173/?multi&grid&stats&offline&n=1)|[統計値の入力・凡例・セル選択](docs/27-grid.md#統計表示)|
|[分析グリッド](http://127.0.0.1:5173/?multi&grid&offline&n=1)|[正方形・標準地域メッシュ・H3](docs/27-grid.md)|
|[複数地図の同期・GeoJSONの追加](http://127.0.0.1:5173/?multi&compare&offline)|[同期比較と独自データのAPI](docs/25-comparison.md)|
|[PLATEAUの軽量表示](http://127.0.0.1:5173/?multi&n=1&city&layers&fast&visible)|[通信枠、描画負荷、全国巡回](docs/26-national.md)|
|[卓上地図](http://127.0.0.1:5173/?table=1&shape=circle)|[地形・建物・形状・不透明度とSDKの組み込み](docs/guide.md)|
|[建物とUIを引き出す](http://127.0.0.1:5173/?multi&layers&pull&p2&n=1&offline)|[横移動と位置合わせ](docs/21-stack.md)|
|[PLATEAUのLOD2表示状況](http://127.0.0.1:5173/?multi&n=1&city&layers)・[軽量昼光](http://127.0.0.1:5173/?multi&n=1&city&layers&daylight)|[LOD2完了時間・建物のGPU負荷](docs/23-plateau.md)|
|[DEM交差の両眼表示](http://127.0.0.1:5173/?multi&layers&cross&offline&relief&stereo=1024)・[PLATEAU先読み](http://127.0.0.1:5173/?multi&n=1&city&layers)|[GPU負荷と建物表示の待ち時間](docs/22-performance.md)|
|[半透明の層を交差](http://127.0.0.1:5173/?multi&layers&cross&offline)|[描画順・初回展開・全国負荷試験](docs/21-stack.md)|
|[レイヤー分解](http://127.0.0.1:5173/?multi&layers&p2&offline)|[高さ・透明度・つまみ操作と性能比較](docs/20-layers.md)|
|[複数配置](http://127.0.0.1:5173/?multi)|[地図オブジェクトとリソース共有](docs/13-multi.md)|
|[ピン・経路](http://127.0.0.1:5173/?multi&ui)|[メッセージと編集](docs/17-map-ui.md)|
|[現在地・作図](http://127.0.0.1:5173/?multi&survey)|[距離と面積の計測](docs/18-survey.md)|
|[軌跡・共同注釈](http://127.0.0.1:5173/?multi&p2)|[3Dランドマーク、再生と発光](docs/19-studio.md)|
|[両眼プレビュー](http://127.0.0.1:5173/?multi&stereo=2048&cross)|[半透明合成と性能試験](docs/15-stereo.md)|

複数配置では地図上のドラッグでパン、Shift＋ドラッグで地図の移動、地図外のドラッグで視点回転、WASDで移動、Q・Eで下降・上昇する。現在地は「現在地を取得」を押したときに一度だけ要求する。共同注釈は同じオリジンのタブ間で一時的に共有する。

## 開発と配布

[Amenonu Spatialの集計済みJSONをSDKで読み込む](docs/29-spatial.md)

地図データを取得せずにSDKの開発を始める場合は、依存関係のインストール後に次のコマンドを実行する。

```sh
pnpm check
pnpm test
pnpm build:sdk
```

リポジトリ名とパッケージ名はともに `amenonu`。SDKは `dist/` に出力する。`pnpm pack` で地図を含まない配布用アーカイブ `amenonu-<version>.tgz` を作成できる。`pnpm build` は地図取得後に実行し、地図を含むサンプルを `build/` に出力する。

[開発・テスト・公開前チェック](CONTRIBUTING.md) ｜ [ドキュメント一覧](docs/README.md) ｜ [セキュリティと位置情報](SECURITY.md)

## データと権利

[PLATEAU-Terrain](https://docs.plateauview.mlit.go.jp/datasets/terrain/) ｜ PLATEAU | Mapterhorn | 国土地理院。地形データは、測量法に基づく国土地理院長承認（使用）R3JHs 778 を得て使用。地形はオンライン取得し、SDKには含めない。オフラインでは自作の合成地形を使う。


[Japan PMTiles](https://armd-01.sakura.ne.jp/tiles/)の2026年8月6日版をローカル配信する。元のスタイルは変更せず、実行時にPMTiles参照をローカルURLへ解決する。Date 2026/08/06 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。通常版はスタイル指定のtile.openstreetmap.jpのフォントとスプライトを使う。建物は[国土交通省 PLATEAU](https://docs.plateauview.mlit.go.jp/)の試験配信を利用。公開・商用運用前に個別のデータ、配信、加工、帰属、再配布の条件を確認する。SDKの[依存一覧](dependencies.json)と[ライセンス原文](THIRD_PARTY_NOTICES.txt)はビルド時に生成する。

## ライセンス

Copyright 2026 Amenonu contributors

Amenonu のSDKとサンプルアプリの独自コードには [Apache License 2.0](LICENSE)（SPDX識別子 `Apache-2.0`）を適用する。著作権表示は [NOTICE](NOTICE) に記載している。

第三者のソフトウェアには [各依存物のライセンス](THIRD_PARTY_NOTICES.txt) が適用される。地図データ、スタイル、フォント、画像などの利用・再配布については、上記の出典と各提供元の条件を確認する。
