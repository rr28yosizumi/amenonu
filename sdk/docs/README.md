# ドキュメント一覧

| 目的 | ガイド |
| --- | --- |
| 地図をアプリに組み込む | [APIの選択・状態保存・自動画質](production.md) ・ [入力](xr-input.md) |
| VRとARを試す | [卓上と街歩き](xr-walk.md) ・ [卓上AR](ar.md) ・ [都市ラボと現地AR](city-lab.md) |
| QGISから受け取る | [Scene読み込み](scene-loader.md) ・ [広域Scene](wide.md) |
| 地図を共有する | [共同作業](city-lab.md#共同作業) ・ [認証・権限とオフライン保存](../../tools/scene-delivery/README.md) |

[目的別クイックスタート](quickstart.md) ｜ [XRの実機互換性・検証手順](xr-validation.md)

[起動手順とデータの出典](../README.md) ｜ [操作とSDKの利用例](guide.md) ｜ [テストと配布](../CONTRIBUTING.md)

[現行構成](architecture.md) ｜ [公開API](api.md) ｜ [空間操作デモ](objects.md) ｜ [0.23の性能比較](performance-0.23.md) ｜ [0.22の性能比較](performance-0.22.md) ｜ [変更履歴](../CHANGELOG.md)

## 過去の記録

番号付きの文書は開発時点の設計案と検証記録。機能ごとの対応状況や制約は後続の実装記録を参照する。画像にはサンプル地図の表示例を含む。帰属と利用条件は起動手順の「データと権利」を参照。


## 改善計画

- [設計・保守性・公開APIのレビューと修正指示（0.21.0）](32-architecture-review.md)

## 調査と設計

- [1　技術調査と選定](01-research.md)
- [2　要求分析と受入条件](02-requirements.md)
- [3　ソフトウェア設計](03-design.md)
- [4　SDKとサンプルの一括実装計画](04-plan.md)

## 基盤・地形・建物

- [実装・検証記録　0.1.0](05-validation.md)
- [0.2.0 地形・座標変換・MapLibre互換](06-terrain.md)
- [0.3.0　PLATEAU LOD1・LOD2の切り替え](07-lod.md)

## スクロールと描画性能

- [卓上地図のスクロール遅延分析](08-pan.md)
- [卓上スクロール改善 v0.6.0](09-pan.md)
- [卓上地図の動的解像度と高速移動](10-phase3.md)
- [標準DPIのPLATEAU描画負荷](11-city-gpu.md)

## 空間配置と両眼描画

- [XR空間への地図配置と複数地図の共有設計](12-xr-objects.md)
- [Amenonu 0.9.0　複数地図の実装と計測](13-multi.md)
- [Amenonu 0.10.0　空間操作と複数地図の検証](14-spatial.md)
- [Amenonu 0.11.0　半透明地図の最適化と両眼描画試験](15-stereo.md)

## 地図上のUIと作図

- [地図コンポーネントのXR向けUI・API設計案](16-xr-components.md)
- [Amenonu 0.12.0　地図上のUI](17-map-ui.md)
- [Amenonu 0.13.0　現在地・作図・計測](18-survey.md)
- [Amenonu 0.14.0　軌跡・発光・共同注釈](19-studio.md)
- [Amenonu 0.15.0　レイヤー分解と空間操作](20-layers.md)
- [0.19.0 要求分析・変更範囲・修正計画](24-comparison-plan.md)
- [0.19.0 複数地図の同期と地理データ拡張API](25-comparison.md)
- [0.19.0 PLATEAU通信の制御と全国巡回](26-national.md)
- [0.20.0 GeoJSONの自動タイル分割・座標変換とLOD2の待ち時間](30-tiles.md)
- [0.21.0 Workerによる読み込み・Rust/Wasm空間検索・密度別の描画](31-geo-performance.md)
- [分析グリッドの表示とセルID指定](27-grid.md)
- [分析レイヤーの独立分解と連動選択](28-grid-stack.md)
- [Amenonu Spatial共通データ仕様とSDK入力](29-spatial.md)
- [Amenonu 0.18.0　PLATEAUのLOD2完了時間とGPU負荷](23-plateau.md)
- [Amenonu 0.17.0　DEM交差の合成とPLATEAUの先読み](22-performance.md)
- [Amenonu 0.16.0　交差描画、横移動、全国負荷試験](21-stack.md)

## 性能測定の記録

[各版の測定値](benchmarks/) ｜ [地図UI](ui-benchmark.jsonl) ｜ [作図](survey-benchmark.jsonl) ｜ [軌跡・発光](studio-benchmark.jsonl)

測定条件は各版の文書に記載。デスクトップでの両眼描画試験から、VR実機でのフレームレートは保証できない。
