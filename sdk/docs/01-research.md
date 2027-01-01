# 1　技術調査と選定

[目次](../README.md) ｜ 2026-12-31 JST 時点。公開仕様、今回の観測、実装時に検証する仮説を分ける。

## 実際の配信を調べた結果

| 対象 | 観測値 | 設計への影響 |
|---|---|---|
| [国土地理院 最適化ベクトルタイル](https://github.com/gsi-cyberjapan/optimal_bvmap) | Range GET 0–126 に HTTP 206。総長16,900,460,966 bytes、PMTiles v3、type 1、z4–16、Origin指定で許可 * | 全国ファイルの一括取得を禁止。z16超は拡大表示。低ズームは別の概要図か最小ズーム制約を用意 |
| [PLATEAU 全国建築物 LOD1](https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/all-bldg-lod1-latest/tileset.json) | HEAD 404、GET 200、許可 *。142,289 bytes、asset.version 1.0、root.refine ADD、regionと外部URIを持つ子448件 | HEADだけで死活判定しない。索引を1回取得し、地域別参照を空間検索。件数は自治体数・網羅率を表さない |

[再現用スクリプト](../tools/probe.sh)はデータ本体を保存しない。Range応答ではContent-Rangeが公開ヘッダー一覧にない。ブラウザからの読取可否、ETag変更時の再取得、子参照先のCORSは別途試験する。

[複合API](https://docs.plateauview.mlit.go.jp/api/rest/operations/datacatalog3dtilesspectilesetjson/)は全国・都道府県・市区町村、年度、LOD、テクスチャ条件を指定できる。latestは自治体ごとに年度が異なり得る。[配信解説](https://docs.plateauview.mlit.go.jp/datasets/3d-tiles/)によれば2025年度以降の一部は1.1。[APIは試験運用](https://docs.plateauview.mlit.go.jp/api/)のため、商用は許諾済みの固定版と自社CDNを優先する。公式の複合索引を商用許諾の一覧としては使わない。

## 技術動向と選択

| 候補 | 評価と決定 |
|---|---|
| MapLibre GL JSを主画面にし、CustomLayerに3Dを挿入 | PC地図には自然。[公開契約](https://maplibre.org/maplibre-gl-js/docs/API/interfaces/CustomLayerInterface/)は地図カメラを使用する。XR左右の投影行列と描画先を制御するには追加検証が大きいため主経路から外す |
| **Three.js + WebXR + MapLibre地図面 + 3d-tiles-renderer** | 採用候補。地図の文字配置や式を再利用し、頭の動きと地図更新を分離。別WebGLコンテキスト間の画像転送とメモリが最大のリスク。最初に比較試験 |
| [CesiumJS](https://github.com/CesiumGS/cesium) | Apache-2.0。全球・地形・3D Tiles中心なら有力。今回の卓上操作とMapLibreの統合に別のカメラ同期が必要。広域地球儀を優先する場合に再評価。ionの契約は別 |
| 自前のMVT描画 | 単一コンテキストで立体化しやすい。日本語整形、衝突判定、式評価の維持費が高い。性能不足時は限定レイヤーから導入 |
| WebGPU、マルチビュー、固定フォービエーション | [MapLibreの開発動向](https://maplibre.org/projects/gl-js/)も追跡。WebGL 2を必須経路とし、拡張は機能検出、実機比較、無効化スイッチを条件に追加 |

[WebXR Device API 2026年12月草案](https://www.w3.org/TR/2026/CRD-webxr-20261204/)に沿い、HTTPS、ユーザー操作からの開始、セッションごとの入力と参照空間を前提にする。ブラウザ名だけで機能を決めない。[MapLibreリリース](https://github.com/maplibre/maplibre-gl-js/releases)の6.22.0を比較基準とし、[Style Specのプロパティ別対応表](https://maplibre.org/maplibre-style-spec/layers/)を固定版の試験に落とす。[PMTilesの公式統合](https://docs.protomaps.com/pmtiles/maplibre)を使う。[OGC 3D Tiles 1.1](https://docs.ogc.org/cs/22-025r4/22-025r4.pdf)のglTFと旧形式を併用し、[レンダラーの変更履歴](https://github.com/NASA-AMMOS/3DTilesRendererJS/blob/master/CHANGELOG.md)で属性や拡張の修正を監視する。開発ブランチの機能を使用可能と仮定しない。

## 研究から得た検証仮説

- [ISPRS Archives 2026、Web配信形式の比較](https://isprs-archives.copernicus.org/articles/L-4-W2-2026/215/2026/index.html)では3D Tiles/glTFがCityJSONSeqより29〜73%小さく、描画準備も短かった。比較対象やデータ依存の結果。PLATEAUのVR性能への換算は避け、変換済みデータを使い、転送・解析・GPU投入時間を分けて測る。
- [VR経路探索実験、2026年プレプリント](https://arxiv.org/abs/2603.17238)では42名の視界制限下の課題で矢印がミニマップや方位表示を上回った。卓上地図への一般化は未検証。画面外の選択物への矢印を切替式にし、再発見時間と誤選択を比較する。

## 商用利用の管理

直接依存の候補は商用利用可能なライセンスに限定する。次表は上流確認であり、配布物の監査はバージョン固定後に行う。

| 採用候補・根拠 | 使用箇所 | 配布時の処理 |
|---|---|---|
| [three](https://github.com/mrdoob/three.js/blob/dev/LICENSE) MIT | WebGL 2、XR | 著作権と許諾文を保持 |
| [maplibre-gl](https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt) BSD-3-Clause | 地図・スタイル | 著作権、条件、免責を同梱。無断の推奨表示を避ける |
| [pmtiles JS](https://github.com/protomaps/PMTiles/blob/main/js/package.json) BSD-3-Clause | Range読込 | 同上。[サンプルデータは別条件](https://github.com/protomaps/PMTiles/blob/main/LICENSE) |
| [3d-tiles-renderer](https://github.com/NASA-AMMOS/3DTilesRendererJS) Apache-2.0 | 階層探索・描画 | LICENSE、該当NOTICEを同梱。変更ファイルに変更表示 |

- 依存追加時に開発用・推移依存・WASM・デコーダー・フォントも対象に、固定版、取得元、SPDX、同梱義務、変更内容を記録する。MIT、BSD-2/3-Clause、ISC、Apache-2.0、0BSD、CC0-1.0を自動審査候補とし、他は個別審査。商用不可・不明・義務未対応は取り込まない。ビルドごとにSBOMとTHIRD_PARTY_NOTICESを生成し差分確認。
- [PLATEAUサイトポリシー](https://www.mlit.go.jp/plateau/site-policy/)は特記がない場合にPDL1.0準拠。自治体ごとの権利、例外、第三者著作物を確認。[国土地理院の説明](https://github.com/gsi-cyberjapan/optimal_bvmap)に沿い出典を明示し、加工・複製・再配信の条件を用途別に確認する。
- データ台帳には提供者、原典、規約URL、確認日、版、許可用途、加工表示、キャッシュ・再配信可否、表示文を記録。公開プロファイルは確認済みIDだけ許可。スタイルが参照するsprite、glyph、画像も対象。外部サービスの利用条件は別欄で管理。無指定の全国データを丸ごと再配布しない。
