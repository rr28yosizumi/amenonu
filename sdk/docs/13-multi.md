# Amenonu 0.9.0　複数地図の実装と計測

[サンプル](http://127.0.0.1:5173/?multi) ｜ [サンプル実装](../apps/explorer/multi.ts) ｜ [設計](12-xr-objects.md)

![東京と大阪を同時に配置](multi.jpg)

## 利用例

```ts
import {createXRMapEngine, plateauURL, plateauDEM} from "amenonu"

const maps = await createXRMapEngine({
  scene, renderer,
  source: {archive: "./data/japan-20260806.pmtiles", style: "./data/japan-20260806.json"},
  defaults: {center: [139.7671,35.6812], zoom: 16, size: 0.8},
  onError: console.warn
})
const tokyo = maps.place({position: [-0.48,0.85,-1.2]})
const osaka = maps.place({
  position: [0.48,0.85,-1.2], center: [135.4959,34.7025], shape: "circle",
  dem: plateauDEM, tileset: {url: plateauURL, composite: true}, grounding: true
})
osaka.setOpacity(0.8)
tokyo.on("select", hit => console.log(hit.lngLat, hit.feature))
for (let i=0; i<2; i++) {
  const controller = renderer.xr.getController(i)
  scene.add(controller)
  maps.bindXR(controller)
}
renderer.setAnimationLoop(time => {
  maps.update(time,camera)
  renderer.render(scene,camera)
})
await Promise.all([tokyo.ready, osaka.ready])
```

既存ループがあれば描画直前に update だけ追加する。建物には照明を用意する。WebXRの有効化とセッション管理、配信元・データのクレジット表示はアプリ側で行う。DRACOデコーダの既定配置は ./draco/。ready は初回地図画像が対象で、視界外・非表示の更新は保留される。地形と建物は順次読み込む。1枚を閉じるときは osaka.dispose()、全体の終了時は maps.dispose() を呼ぶ。

## Phase 4〜8 の対応範囲

設計書の移行手順に沿って、以下の5段階に整理した。

|段階|実装|
|---|---|
|4　空間オブジェクト|[engine.ts](../src/engine.ts) の MapObject は Three.js の Group を継承。parent、位置、回転、サイズと地理中心を分離。createXRMap の既存卓上モードも維持。|
|5　共有と複数配置|[archive.ts](../src/archive.ts) で同じ版のRangeを統合。1つのホストシーンで深度を共有し、表示面、形状、透明度、操作を個別管理。|
|6　地図画像の生成|[raster.ts](../src/raster.ts) でエンジンごとにMapLibreを1基使用。待機中の要求を最新にまとめ、同じ表示条件でCanvasTextureを再利用。地物照会は表示中の画像と同じ条件で直列実行。|
|7　地形・建物と判定|[regions.ts](../src/regions.ts) と [resources.ts](../src/resources.ts) でDEM、全国索引、3D Tilesの読み込み、デコード、頂点属性を共有。各地図がLOD判定、描画インデックス、材質、接地時の位置配列を所有。[inputs.ts](../src/inputs.ts) が入力元別の捕捉、レイと球の判定を担当。|
|8　負荷配分と検証|左右眼の視錐台、操作、focused、距離、待ち時間で更新を配分。LODにはフレーム遅延・三角形数・タイル容量も反映。静止時は地図画像の再転送を省略。|

- 地図の中心とズームは jumpTo、panBy、zoomBy で変更する。形状は setShape、スタイルは setStyle、各層は setLayerOpacity、建物は setTileset と setLODMode で設定する。スタイルオブジェクトは不変として扱い、変更時は新しいオブジェクトを渡す。画像キーはエンジン内のスタイル参照またはURL、中心、ズーム、画素密度。データや権限が変わる場合は版別URLと別エンジンを使う。
- 地図の北は親に対する初期姿勢で −Z、東は +X。geoToWorld と worldToGeo は表示中の中心と余白の移動を反映する。maps.raycast は THREE.Ray を受け、最も手前の交点を返す。地図面の地物は queryRenderedFeatures または非同期の select 通知で受け取る。標高未取得の平面は provisional が true。maps.occluders.add(mesh) で遮蔽物を登録する。
- maps.overlapSphere は地図ごとの最近接の接触を返す。maps.contact(id,位置,半径) の連続呼び出しで contactstart、contact、contactend を通知する。切断時は cancelInput(id)。XRはトリガーで選択とパン、グリップで把持、スティック上下でズーム。pan、grab、zoomable、select を個別に無効化可能。
- 画像の既定は1152論理px、画素比0.5、表示幅1024論理px。textureBudget は既定16 MiBで使用中の画像は保持する。DEM共有キャッシュ96件、版付きRangeは256 KiB以下を48件、3D Tilesは共通LRUの目標上限192 MiB。これらはプロセス全体の上限ではない。metrics.contexts はホスト分を除く。

## Chromeでの比較

1280×880、ヘッドレスChrome、ローカル配信の実PMTiles、ズーム16、ラベル・外部画像・建物・地形を除いた条件。各条件を別ページで起動し、初回画像の準備後にGCを要求。CDP Runtime.getHeapUsage の usedSize をMiB換算した。Worker、ブラウザ全体のRSS、ネイティブの画像、GPUメモリを含まない。90フレームの静止描画を計測。CPUは更新と描画発行、GPUはThree.js側のタイマークエリ。非同期のMapLibre描画は含まない。

### 同一地点の枚数による変化

|枚数|従来API独立起動のヒープ MiB|新API独立のヒープ MiB|共有ヒープ MiB|共有のCPU / GPU p95 ms|共有fps|
|---:|---:|---:|---:|---:|---:|
|1|9.94|8.42|8.42|0.50 / 0.87|60.0|
|2|11.93|10.2|8.44|0.50 / 0.79|60.0|
|4|15.38|13.3|8.56|0.40 / 0.65|60.0|
|8|21.83|19.21|8.75|0.80 / 1.26|60.0|

従来APIは現行の createXRMap + setTable を個別のDOM領域に配置。地図画像幅1152px、8枚で16コンテキスト、先頭ビューの約2.4秒の平均は57.7fps。新APIは画像幅576px。解像度、描画先、計測区間も異なるため、共有の効果は次の同一条件の比較で判断する。

### 8枚でエンジンの共有だけを変更

両方式とも1つのホストレンダラーを使用。独立時はMapLibreを8基、共有時は1基使用する。PMTilesのプロトコル登録は両方式とも共通。各欄は独立 → 共有の順。

|条件|ヒープ MiB|GPU p95 ms|地図画像推定 MiB|パン更新中央値 ms|
|---|---:|---:|---:|---:|
|同一地点|19.21 → 8.75|1.24 → 1.26|10.13 → 1.27|33.3 → 32.7|
|隣接地点|18.42 → 9.11|0.87 → 0.93|10.13 → 10.13|33.3 → 33.2|
|6都市と別の2地点|20.04 → 13.39|0.49 → 1.05|10.13 → 10.13|33.3 → 33.3|
|同一地点・異なる背景色|19.72 → 9.73|0.53 → 0.72|10.13 → 10.13|33.2 → 49.9|

共有の主な効果はヒープとコンテキスト数の削減。描画は全条件で約60fps、60Hz基準の欠落率0%。GPU時間の短縮は確認できなかった。地図画像はRGBA8の寸法から推定し、Canvas側の複製や他のGPU資源は除外した。パンは対象を順に変えて5回、要求から新しい画像を認識した次のアニメーションフレームまでを測定。余白による即時移動や端末の表示遅延とは異なる。スタイル切替は全再構築時の350.3msから差分適用と遷移無効化で49.9msに改善。異なる地点の初回画像作成は直列のため待ち時間が生じる。

### 実データと操作の検証

![東京駅のLOD1とLOD2](multi-lod.jpg)

- 東京駅2枚でLOD1とLOD2を個別に指定。計測前に詳細タイル数が0と31、詳細建物数が0と231であることを確認。読み込み中を含む90フレームで60.0fps、CPU p95 6.8ms、GPU p95 2.12ms。通信状態によってロード数が変化する。両方LOD1の別試行では11モデルをデコード、CPU p95 1.3ms、GPU p95 1.22ms。
- ローカルの同一GLBを2枚でデコード1回、DEMは2件取得・2件再利用。円外、遮蔽、透明、最前面、球の接触、2入力同時パン、非表示と復帰、スタイル別の画素、12回の追加・削除、破棄後の参照数を確認。長時間のリーク試験は未実施。
- 制限事項として、複数地図の半透明はThree.jsの材質単位の合成を使用する。交差した半透明モデルでは描画順の影響が残る。球判定はメッシュ境界で候補を絞り、三角形を走査するため、高密度の建物への連続接触は別途負荷検証が必要。クリップされた建物の切断面は生成しない。共有3D TilesはPLATEAUの静的メッシュを対象とし、点群やスキニングには未対応。XR実機の両眼、コントローラー、熱・消費電力、実GPUメモリは未検証。

## 再現

```sh
pnpm check
pnpm test
pnpm build
pnpm test:multi
pnpm bench:multi
node tests/multi-legacy.mjs
REAL=1 node tests/multi.mjs
pnpm test:area
pnpm test:opacity
```

事前に pnpm data とChromeが必要。REAL=1 は外部のPLATEAU配信に接続する。[全25条件](benchmarks/multi-0.9.0.json)は[スタイル変更前](benchmarks/multi-before-style.json)からスタイル条件のみ[再計測](benchmarks/multi-styles.json)した結果。[従来API](benchmarks/multi-legacy.json)と[計測コード](../tests/multi.mjs)も参照。
