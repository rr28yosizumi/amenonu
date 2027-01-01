# Amenonu（アメノヌ）

**日本語** · [English](README.en.md) · [セキュリティ報告](SECURITY.md) · [初回プレビューの配布物と制約](RELEASE_NOTES.md)

**Amenonu（アメノヌ）は、さまざまな地理空間データをXR・VR・ARアプリで活用するためのオープンソースのTypeScript SDKです。**

PLATEAUの3D都市モデルやPMTilesの地図に、標高データや観測点を重ねられます。例えば、卓上で街全体を見渡し、気になる場所に降りて歩行者の視点で建物の高さや地形を確かめるアプリを作れます。

![Amenonu SDKで3Dの街に交通データを重ねた都市ラボ](docs/images/overview.png)

## 手元のデータをXRアプリに組み込む

[SDKの導入とコード例](sdk/docs/quickstart.md#自分のアプリに組み込む)から始められます。SDKはThree.js、MapLibre GL JS、WebXRを使い、QGISをインストールせずに利用できます。

| データ | SDKでの使い方 |
| --- | --- |
| PLATEAU | 建物の3Dモデルを読み込み、表示する詳細度を切り替える |
| PMTiles | 地図アーカイブから表示範囲のタイルを読み込む |
| 数値標高モデル（DEM） | 標高タイルから地形を描き、[地形断面を確認する](sdk/docs/sections.md) |
| GeoJSON | 道路、施設、区域などの点・線・面を[地図に重ねる](sdk/docs/api.md) |
| 点群・時系列データ | [都市ラボ](sdk/docs/city-lab.md)でXYZ・XYZRGBの点群を表示し、時刻ごとの観測値を比較する |

DM（数値地形図）などの測量成果もXRで使いやすくすることを目指しています。現在、DMファイルを直接読み込む機能はありません。地物をGeoJSONなどに変換し、座標系を確認してからSDKに渡します。

## まずブラウザーで試す

WindowsではNode.js 24（Corepack付き）を用意し、リポジトリ直下のPowerShellで `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Dev` を実行できます。[Windowsの環境構築・ビルド手順](docs/windows.md)には、CLIとQGISプラグインをまとめて作る方法もあります。

Node.js 24、pnpm 11、WebGL 2対応のブラウザーを用意し、リポジトリのルートから実行します。合成都市のサンプルには地図データのダウンロードやHMDは不要です。

```sh
cd sdk
pnpm install --frozen-lockfile
pnpm dev
```

起動時に表示されたURLの末尾に次のパスを付けます。既定のURLは `http://127.0.0.1:5173/` です。

| パス | 試せること |
| --- | --- |
| [`/apps/import/`](sdk/apps/import/) | [GeoJSON・CSVの重ね合わせとPMTilesの配信診断](sdk/docs/input.md) |
| [`/apps/hello/`](sdk/apps/hello/) | 卓上地図の操作、端末の対応状況と描画性能の確認 |
| [`/apps/walk/`](sdk/apps/walk/) | 卓上と街歩きの切り替え |
| [`/apps/ar/`](sdk/apps/ar/) | 合成都市やQGISのSceneを卓上に配置 |
| [`/apps/lab/`](sdk/apps/lab/) | 点群、屋内・地下、時系列分析。共同作業には配信サーバーが必要です |
| [`/apps/wide/`](sdk/apps/wide/) | 配信された広域地図の区画を選んで表示 |

開発版です。VR・AR機能には対応機器とWebXRが必要です。別端末からの利用には信頼済みHTTPS環境を用意してください。[実機試験の手順と制約](sdk/docs/xr-validation.md)を参照してください。

## 画面で見る主な機能

| [複数の格子を比較](docs/images/grid-layers.png) | [都市ラボで時系列を分析](docs/images/city-lab.png) |
| --- | --- |
| ![六角柱と正方形の格子を重ねた3D地図](docs/images/grid-layers.png) | ![点群・交通量と時刻スライダー](docs/images/city-lab.png) |
| **[地形断面と標高を確認](docs/images/terrain-profile.png)** | **[街歩きの操作を確認](docs/images/walk.png)** |
| ![斜面と建物の3D表示と縦断面グラフ](docs/images/terrain-profile.png) | ![ミニマップとVR操作メニューのプレビュー](docs/images/walk.png) |

合成データを使ったデスクトップ画面です。[画像の出典と再撮影方法](docs/images/README.md)も参照してください。

## QGISを使った地図デザインと連携

QGISプラグインは、地図データをXRアプリにつなぐためのツールの一つです。QGISでレイヤーや表示スタイルを調整し、データと設定をまとめてアプリに渡したいときに使います。

1. [プラグインをビルドして導入](qgis/USAGE.md#ビルドと検証)し、DEMと背景を選択します。[標高計測と断面](qgis/USAGE.md#標高計測と地形断面)で対象範囲を確認します。
2. [Sceneを書き出し](qgis/SCENE.md)ます。単体の地図はZIPで受け渡せます。広域は解像度別に分割できます。
3. [SDKでZIPを読み込む](sdk/docs/scene-loader.md)か、[配信CLI](tools/scene-delivery/README.md)で公開して[区画ごとに取得](sdk/docs/wide.md)します。非公開データは利用者別の権限を設定します。

## 構成

| ディレクトリ | 役割 |
| --- | --- |
| [sdk/](sdk/README.md) | XR・VR・AR向けの地理空間SDK、WebXRサンプル、[公開API](sdk/docs/api.md) |
| [qgis/](qgis/README.md) | QGISでの3DプレビューとScene書き出し用プラグイン |
| [spatial/](spatial/README.md) | Rust製の空間集計エンジンとCLI |
| [tools/scene-delivery/](tools/scene-delivery/README.md) | 版別配信、認証、共同作業ルーム |
| [spec/](spec/) | [Grid](spec/grid/README.md)、[Cube](spec/cube/README.md)、[Scene草案](spec/scene/README.md)、[QGIS通信仕様案](spec/protocol/protocol.md) |
| [tests/](tests/) | 製品間の相互運用テストと期待値 |

[開発・テスト・リリース](docs/development.md) · [SDKの変更履歴](sdk/CHANGELOG.md) · [QGISの開発計画](qgis/ROADMAP.md)

## ライセンスとデータ

[Apache License 2.0](LICENSE) と [第三者ソフトウェアの表示](sdk/THIRD_PARTY_NOTICES.txt) を参照してください。地図・画像・外部サービスにはそれぞれの利用条件があります。[データと権利](sdk/README.md#データと権利)を確認してください。全国地図や生成した配布物はGitで管理していません。
