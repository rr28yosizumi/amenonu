# 地図の操作とSDKの利用例

[セットアップ](../README.md) ｜ [開発・検証手順](../CONTRIBUTING.md)

- 都市ボタンで移動し「PLATEAU 都市モデル」をオンにする。卓上に切り替わり、表示範囲の建物を読み込む。広域では背景のみ。東京駅周辺で動作を確認した。
- 通常地図はMapLibre標準操作。卓上ではドラッグでパン、Shift＋ドラッグで回転、ホイールでズーム。地点をクリックすると情報を表示。建物属性はデータの有無による。
- VRは信頼済みHTTPSで配信し、対応機で卓上表示から「VR 開始」。トリガーで選択、グリップで移動、両手で拡縮と回転。左スティックでパン、右で回転とズーム。パネルのHOMEで台を戻しEXITで終了する。PCのlocalhostはヘッドセット自身のlocalhostとは別。端末側の動作は未検証。
- オフライン版は実PMTilesと同じスタイルから外部フォント・記号・パターンを外し、東京駅にテスト棟を表示する。ネットワークなしでローカルHTTPサーバーから動作する。

## 組み込み

```ts
import { createXRMap, plateauURL, plateauDEM } from 'amenonu'
import 'maplibre-gl/dist/maplibre-gl.css'

const sdk = await createXRMap({
  mapShape: 'circle',
  container: document.querySelector<HTMLElement>('#map')!,
  style: './data/japan-20260806.json',
  archive: './data/japan-20260806.pmtiles',
  source: 'openmaptiles',
  center: [139.7671, 35.6812], zoom: 16,
  attribution: 'Date 2026/08/06 © OpenStreetMap contributors',
  decoderPath: './draco/'
})
sdk.events.addEventListener('select', event => console.log((event as CustomEvent).detail))
sdk.map.on('load', async () => {
  sdk.setDEM({...plateauDEM, maxzoom: 14})
  await sdk.setTable(true)
  await sdk.addTileset({url: plateauURL, composite: true, lod: {mode: 'auto', near: 2200, far: 2750}})
})
// 画面を破棄するときに sdk.destroy()
```

親要素にはposition:relativeと表示サイズが必要。SDK利用側の静的公開先へパッケージのpublic/dracoをコピーし、MapLibreのCSSを読み込む。TypeScript利用時は@types/three、@types/webxrを導入する。地図操作はsdk.mapのMapLibre公開APIを使う。卓上表示中は北上・pitch 0を維持する。任意のECEF配置の3D TilesはaddTileset({url, height})で指定する。heightは基準点の楕円体高m。DEMを取得できれば地形と建物を同一の局所座標系に変換する。DEMがない場合、PLATEAU複合索引で基準高を省略すると建物の下側の頂点から地盤高を推定する。精密な標高判定には使えない。

## 卓上でPMTilesの建物を立体表示する

[オフラインの東京駅](http://127.0.0.1:5173/?table&offline) で「建物の立体表示」をオンにすると、ズーム14以上で屋根と側壁を描画する。通常卓上、共有卓上とも初期設定はオン。PLATEAUやテスト棟がオンの間はそちらを優先する。広域表示や移動直後の取得中は建物が見えない場合がある。

SDKでは `await sdk.setTable(true)` の後に `sdk.table?.setVectorBuildings("openmaptiles", "building")` を呼ぶ。引数はMapLibreのソースIDとソースレイヤー名。解除は `sdk.table?.setVectorBuildings(null)`。サンプルは卓上でMapLibre側のfill-extrusionを隠して二重描画を防ぐ。

高さはメートル単位のrender_heightとrender_min_height（未設定時はheightとmin_height）を使う。屋根は水平で、壁の下端は地表に合わせる。hide_3d付きや有効な高さがない地物は対象外。表示件数は生成したポリゴン数で、タイル境界や建物部品によって実際の棟数とは異なる。個別のPLATEAU属性やLODには対応しない。`pnpm build` 後の `pnpm test:browser buildings` で両方式を確認できる。

[建物タイルの共有と動的LOD](building-tiles.md) に複数配置での設定、Workerの動作、最新の両眼試験とメモリ比較を掲載。

[PMTiles建物のスクロール・ズームと両眼試験](building-motion.md) に更新条件、再現用コマンド、通常卓上と共有卓上の比較結果を掲載。

## PLATEAUの建物描画

[計測モードで卓上を開く](http://127.0.0.1:5173/?shape=circle&bench) →「PLATEAU 都市モデル」をオン。「建物描画の最適化」を切り替えると、省いた三角形の数を確認できる。タイマークエリ対応環境では地図画像の転送を伴うフレームと、それ以外のフレームのGPU時間を分けて表示する。値は直近最大240サンプルのp95で、該当するデータがない場合は「–」を表示する。

既定はオン。SDKでは `await sdk.setBuildingOptimization(false)` で無効化し、`await sdk.setBuildingOptimization(true)` で再開する。`sdk.getLODState()?.culledTriangles` は直近の判定で描画を省いた三角形数。計測には初期化時に `profile: true` を指定する。

[原因分析と最適化の結果](11-city-gpu.md) ｜ [同一セッション比較](benchmarks/city-gpu-0.8.0.json)

## 動的解像度と高速移動

[サンプルで試す](http://127.0.0.1:5173/?shape=circle)。「卓上の形」の下に「動的解像度」と地図画像のサイズを表示する。地図を素早く左右にドラッグすると、画像の余白を拡大しながら解像度を自動調整する。停止後に元の画質へ戻る。動的解像度をオフにすると画素密度を固定したまま、移動用の余白を広げる。

初期値は `dynamicResolution: true`。実行中は `sdk.setDynamicResolution(false)` で無効化、`sdk.setDynamicResolution(true)` で再開、`sdk.getDynamicResolution()` で設定を確認できる。

[Phase 3の実装・性能比較](10-phase3.md) ｜ [実測データ](benchmarks/phase3-0.7.0.json)

## 卓上スクロール

[円形の卓上を開く](http://127.0.0.1:5173/?shape=circle) → 地図をドラッグ。「PLATEAU 都市モデル」をオンにして建物も一緒に動くことを確認できる。左下のfpsは卓上全体の描画頻度、「地図更新」は直近1秒の地図画像更新回数。画像の更新を待つ間も、地形と建物は一緒に移動する。読み込みが落ち着いて静止すると地図更新は0回になる。既存アプリでも卓上を有効にすれば自動で適用される。

[仕組みと改善前後の測定結果](09-pan.md) ｜ [ドラッグ試験データ](benchmarks/pan-after.json)

## 卓上の不透明度

[サンプルを開く](http://127.0.0.1:5173/?shape=circle) → 「PLATEAU 都市モデル」をオン → 「不透明度」を開く。[東京駅での表示例](opacity.jpg)

卓上3DとXRが対象。初期値は全項目100%。0%で完全に透明になり、選択対象からも外れる。手前の操作パネルとコントローラーの光線は残る。パネルの「全体 ▾」を選ぶたびに地図、地形、建物、全体の順に対象が切り替わり、−と＋で10ポイントずつ調整できる。

```ts
sdk.setMapOpacity(0.6)
sdk.setLayerOpacity('plateau', 0.5)
sdk.setLayerOpacity('basemap', 0.8)
sdk.setLayerOpacity('terrain', 0.4)
sdk.setMapOpacity(1, 500) // 500 ms で全体を元に戻す。個別の設定は維持
console.log(sdk.getMapOpacity(), sdk.getLayerOpacity('plateau'))
```

初期化時の指定例は `mapOpacity: 0.6, layerOpacity: { plateau: 0.5 }`。不透明度は0〜1の有限値。各set関数の末尾に任意でフェード時間（ミリ秒）を指定できる。同じ対象への新しい指定は進行中のフェードを置き換える。`opacitychange` の `detail` は `{ channel, value }`。

- 地図は地名などを含むMapLibre描画全体。地形はDEM取得時の陰影と下地。地図を0にすると地形だけが残る。両方を0にすると建物だけになる。建物との位置合わせのため、地形の不透明度を下げても標高は変わらない。平面に戻すには地形DEMをオフにする。
- 建物の設定は卓上のPMTiles建物、読み込んだPLATEAUと汎用3D Tilesに適用する。通常の2D表示や個々のMapLibreスタイルレイヤーの設定は変更しない。
- 不透明時は直接描画する。全体の透過には色と深度の描画先を1組使う。地表と建物を別々に透過するときは最大2組を使い、深度順に合成してから全体の不透明度を掛ける。描画先は再利用し、卓上表示終了時に解放する。中間描画先はシングルサンプルのため、透過時に輪郭の見え方が変わる場合がある。

### 性能計測

v0.5.0の測定。Chrome 159、1280×880、東京駅、円形、DEM、LOD自動、806棟、各240フレーム。[測定結果](benchmarks/opacity.json)。GPU時間はThree.js描画分。XR実機の測定は未実施。

| 全体 | 建物 | FPS | CPU p95 | GPU p95 | 描画呼び出し |
|---|---|---:|---:|---:|---:|
| 100% | 100% | 60.0 | 1.7 ms | 1.73 ms | 67 |
| 60% | 100% | 60.0 | 1.8 ms | 1.78 ms | 68 |
| 60% | 50% | 60.0 | 2.2 ms | 1.80 ms | 68 |

地図データとChromeを用意し、`pnpm build` の後に `pnpm test:opacity` で再計測。DEMと建物はネット接続が必要。取得状況によって棟数が変わる。

## 卓上の形

[円形でサンプルを開く](http://127.0.0.1:5173/?shape=circle) ｜ [東京駅の表示例](circle.jpg)

サイドバーの「卓上の形」で「円形」または「四角」を選ぶと卓上3Dに切り替わる。XRでは手前のパネルに表示された切り替え先を選ぶ。通常の2D地図には影響しない。

初期値は `square`。円形の直径は四角形の一辺と同じで、地図、地形、建物の描画と選択に共通の境界を使う。形状を変えても中心とズームは維持される。

```ts
sdk.setMapShape('circle')
console.log(sdk.getMapShape())
sdk.setMapShape('square')
```

変更時は `sdk.events` の `shapechange` イベントの `detail` に新しい形状が入る。Chromeでの描画・選択試験は地図データを用意し、`pnpm build` の後に `pnpm test:area` を実行する。地形とPLATEAUの取得にはネット接続が必要。

## 建物の詳細度

[サンプルを開く](http://127.0.0.1:5173/) →「PLATEAU 都市モデル」をオン → 「自動」「LOD1」「LOD2」を切り替える。東京駅をズーム16〜17で近くから眺め、15付近まで引いて変化を確認できる。自動時は視点からの距離、フレーム欠落、キャッシュ使用量、描画三角形数を使う。LOD2非対応地域はLOD1で表示する。

[LOD設計・全国試験の結果](07-lod.md) ｜ [東京駅の表示例](lod2.jpg)

## 地形と建物を比較する

「富士山の地形を見る」を押して「卓上 3D」に切り替えると、陰影付きの起伏が見える。「東京」を選んで「PLATEAU 都市モデル」をオンにすると地形DEMも有効になる。「建物を地面に合わせる」で元の高さと接地補正を切り替える。表示される数値は楕円体高であり、海面からの標高とは異なる。

- [地形・位置合わせの仕様と検証](06-terrain.md)
- [MapLibreの操作対応リスト](../src/compat.ts)
- [本番ビルドの実測値](benchmarks/latest.json)
