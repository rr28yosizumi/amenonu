# Amenonu · First public preview / 初回プレビュー

SDK 0.34.0 · QGIS 0.9.6 · Spatial 0.9.0 · Scene delivery 0.34.0

## English

Inspect terrain in QGIS, export a Scene, and open the same area in a browser. This preview includes terrain profiles, grid and time-series analysis, tiled Scene delivery, shared drawing, and desktop previews of VR and AR controls.

### Choose a download

| File | How to use it |
| --- | --- |
| `amenonu-xr-0.34.0.zip` | Extract and serve the contents at the root of an HTTPS site. Open `/apps/hello/` to start with a synthetic city. |
| `amenonu_qgis-0.9.6.zip` | Install the ZIP from the QGIS plugin manager. Enable experimental plugins if needed. Grid aggregation requires the Spatial CLI. |
| `amenonu-0.34.0.tgz` | In a web project, run `pnpm add ./amenonu-0.34.0.tgz three@0.188.0 maplibre-gl@5.24.0`. |
| `SHA256SUMS` | Download all three archives and verify them with `shasum -a 256 -c SHA256SUMS` or `sha256sum -c SHA256SUMS`. |

The Spatial and delivery CLIs are distributed as source. With stable Rust installed, run the following from the source root.

```sh
(cd spatial && cargo build --locked --release -p amenonu-spatial)
(cd tools/scene-delivery && cargo build --locked --release)
```

The apps include synthetic examples. No national map archives, live servers, or access credentials are included. Shared editing needs a configured room server. Device testing is ongoing. Live QGIS terrain updates use a WebXR browser on the QGIS computer. Standalone devices can load published tiles over HTTPS. The wide-area viewer displays one tile per map at a time.

## 日本語

QGISで高低差や地形断面を確認し、同じ地域をSceneとしてブラウザーに渡せる開発版です。格子・時系列の分析、広域地図の分割配信、共同作図に対応しています。

- まず試す場合はXRサンプルZIPを展開し、HTTPSサイトのルートに配置して `/apps/hello/` を開きます。合成都市は全国地図やHMDがなくても表示できます。
- QGISはプラグイン管理画面からZIPのままインストールします。格子集計に使うSpatial CLIと、共同作業に使う配信CLIは上のコマンドでソースからビルドします。
- SDKはWebアプリ側で上表のコマンドを使って導入します。3つの配布物を同じ場所に保存すると、SHA256SUMSで整合性を確認できます。

実機検証は継続中です。QGISのライブ地形取得は同一PCで動くWebXRブラウザーが対象です。単体HMDではHTTPSで配信した地図を使います。広域ビューアーは1枚の地図につき1区画を表示します。
