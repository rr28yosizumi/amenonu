# 変更履歴

## 0.35.0（未公開）

- [地球儀オブジェクト](docs/globe.md) `amenonu/globe` を追加。MapLibre globe投影（ラベル込み）をThree.js球体へ転送し、複数配置、地点選択、昼夜境界、卓上handoffに対応。Cesiumには依存しない。表示・ピックはMapLibreの透視投影に一致させ、状態は描画済みフレームの実カメラを正本とする。
- [入力基盤](docs/input.md) に高さ・元IDの保持、独自アダプターの索引、座標と配信の診断、CSV変換と持ち込みサンプルを追加。従来の2D表示は既定のまま。複合地物は内部キーを分解せず origin で逆引きする。
- [実機計測手順](docs/input-devices.md) と [DM合成試料](docs/dm.md) を追加。

## 0.34.0（未公開）

- [都市ラボ](docs/city-lab.md) と `amenonu/collaboration` で共同作図、参加者の表示、発表者への追従、分析条件の共有と再開に対応。
- `amenonu/spatial-xr` に現地AR、点群、階層・経路、時系列の外部シミュレーション連携を追加。
- [QGIS 0.9.6の広域Scene](docs/wide.md) の区画取得、[利用者別の権限と失効](../tools/scene-delivery/README.md) に対応。

## 0.33.0（未公開）

- [共有卓上、地図と分析状態の保存・復元、自動画質、連続計測](docs/production.md)を追加。既定の卓上はMapEngineを使用。
- QGIS 0.9.5の[Scene草案2](docs/scene-loader.md)と草案1に対応。記号、輪郭、ラベル、透明度、動的地形強調を追加。
- [版別配信とオフライン保存](../tools/scene-delivery/README.md)に対応。0.32の公開エクスポートの回帰検査を追加。

## 0.32.0（未公開）

- [卓上AR](docs/ar.md) に水平面の検出とヒットテスト、手動配置、模型幅の指定、アンカー、再配置と微調整、深度遮蔽を追加。
- [Scene読み込み](docs/scene-loader.md) でQGISの同梱ZIP・配信用フォルダー・カタログ設定に対応。合成都市とSceneを試せる `apps/ar/` を追加。
- 地形と建物の接地に可変密度の標高格子を利用。シーンのフレーム通知でXRFrameを取得可能。

## 0.31.0（未公開）

- [入力の共通化](docs/xr-input.md)。左右指定、片手、ピンチ、スティック、着地点の判定と段階旋回に対応。
- [空間メニューと街歩き](docs/xr-walk.md)。HMD内ミニマップ、座位・立位の補正、視野制限、暗転を伴う卓上と街の往復を追加。
- `pnpm build:hello` に地図ダウンロード不要の `apps/walk/` とPC用プレビューを追加。

## 0.30.0（未公開）

- [外部地図なしで試せる合成都市](docs/quickstart.md)と[XR実機確認](docs/xr-validation.md)を追加。通常画面とVR・ARでの計測、HMD内パネル、JSON保存に対応。
- diagnoseXR、xrSessionInfo、tryEnterXR、XRFrameWindow、createXRPanelを追加。卓上とシーンで開始処理を共通化。XR開始エラーにはコードと元の例外を付与。
- Cubeを描画用コレクションに直接反映し、Gridから不要な座標変換とタイル処理を除外。既定の最小例は合成地図に変更し、日本版は `?japan` で維持。

- 地物識別画像を眼別に再利用。PLATEAUの単独選択では小規模な対象の頂点だけを抽出する。
- 自動画質を非同期GPU計測に対応させ、断面デモに時間予算・計測方式・識別画像の再利用回数を追加。[比較結果](docs/effects.md#識別描画の削減とgpu時間の比較)

## 0.29.0

- createMapScene に眼別合成、自動画質、effectInfo と地図・レイヤー・地物別のエフェクト設定を追加。
- 日時と位置による太陽光、環境遮蔽、輪郭、強調、雲・霧・雨・雪・水面を追加。
- MapObject.placeOnSurface と断面サンプルの建物選択、両眼プレビュー、[実配信の負荷試験](docs/effects.md)を追加。

## 0.28.0

- 単一切断のシェーダーを分け、切断面の外にあるDEM行を描画範囲から除外。
- 既存の建物索引で閉塞候補を絞り、地物IDを使って分かれた面を統合。SectionClip.capGap と Section.capRepairs を追加。
- createMapScene の effects と setEffects で画面空間のソフトシャドー、ブルーム、空気遠近法を選択可能にした。既定はすべてオフ。XRセッション中は通常描画。
- [3版の交互試験と効果ごとの実測](docs/sections.md#実配信の負荷試験)を追加。

## 0.27.0

- 同一地図で最大4件の切断を合成する。0.26 の「最後の切断で上書き」を使う場合は前の断面に setClip({enabled:false}) を指定する。
- Section.setClip の cap、capTriangles、地形再採取・曲率補正・建物交差に対応する lineOfSight と SightOptions を追加。
- 操作時の頂点転送と輪郭描画を統合し、完全に範囲外の共有PLATEAUメッシュを描画対象から除く。サンプルと[実配信試験](docs/sections.md)も更新。

## 0.26.0

- MapObject.addSection を追加。地形の断面、経路の勾配と距離、地形見通しの概算、PLATEAUの平面切断に対応。
- Three.jsの独立配置、切断方向・厚さ・標高、複数断面の連動、Rust/WasmとWorkerによる統計処理を追加。
- [実配信の富士山と東京駅のデモ、32断面の負荷試験](docs/sections.md)を追加。

## 0.25.0

- 共有卓上の通常パン時に、毎フレームの位置補正を続けながら画像転送頻度を調整。動的解像度をオフにすると従来の転送制御を使用する。
- 共有主地図の広域移動でPLATEAUの地域索引を先読みし、円形表示の外側のタイル取得を抑制。
- 空間配置デモで地図外ドラッグ、WASD・Q/EとXYZ軸の回転をサポート。
- [全国巡回とスクロール試験](docs/performance-0.25.md)で配信時間と画像転送の内訳を記録。

## 0.24.0

- 共有卓上で主地図のMapLibre、パネル、地形、操作と画像更新を従来版と共通化。既定は従来版を維持。
- 共有タイルの座標更新を高さ推定より先に実行。円形でも静止時の建物の描画範囲を縮小。
- 非XR用の静止時描画抑制とGPU時間の分布、[全国巡回試験と比較結果](docs/performance-0.24.md)を追加。

## 0.23.0

- GeoJSONの点群を列単位で転送。10万点の合成データ生成と読込中止をExplorerに追加。
- 平面ポリゴンの頂点を再利用し、境界線シェーダーを簡略化。ズーム境界の揺れによる詳細度の切り替えを抑制。
- 共有エンジンによる卓上表示を試験機能として追加。既定は従来版。
- [空間上の地図操作デモ](docs/objects.md)、[試験結果](docs/performance-0.23.md)を追加。

## 0.22.0

- Workerの送信量制御、平面地図の省電力表示、穴を保持するポリゴン簡略化、試験的な移動時解像度制御を追加。
- 入力の同時保持、タイルセットの競合、LODとDEM検証、エラー伝達、再試行、出典通知、UI初期化、MapLibreのメソッドチェーンを修正。
- [公開入口](docs/api.md)を分割。three ~0.188.0 と maplibre-gl ^5.24.0 をpeer依存に変更。ホストと同じ実体を利用する。TypeScriptでは対応する @types/three を利用する。
- コマンドは pnpm test:browser 名前、pnpm bench 名前 に集約。旧記録の test:名前 と bench:名前 は読み替える。
- [計測結果と未検証項目](docs/performance-0.22.md)を参照。

## 0.21.0 以前

[開発記録](docs/README.md)を参照。
