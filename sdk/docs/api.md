# 0.35 公開API

[APIの選び方](production.md) ・ [地理空間ARと共同作業](city-lab.md) ・ [広域配信](wide.md) ・ [入力](xr-input.md)

[地形断面の複数切断・閉塞・lineOfSight・統計と制約](sections.md) ｜ [SceneEffects と setEffects](effects.md)

[空間操作デモと共有卓上の実装例](objects.md)。createMapScene の pointer: false でホストがデスクトップ入力を扱える。XR入力は継続する。createXRMap の卓上は既定で共有エンジンを使う。

既存のThree.jsシーンでは `amenonu/engine` を使い、ホストが毎フレーム `engine.update(time, camera)` を呼んでから描画する。シーンもSDKに作らせる場合は次の入口を使う。

```ts
import { createMapScene } from "amenonu/scene"
const app = await createMapScene({
  container: document.querySelector<HTMLElement>("#view")!,
  source: {
    style: "/data/japan-20260806.json",
    archive: "/data/japan-20260806.pmtiles",
    attribution: "© OpenStreetMap contributors"
  },
  maps: [{ center: [139.7671, 35.6812], zoom: 16, position: [0, 0, 0] }],
  onError: console.error
})
const map = app.maps[0]
const off = map.on("select", hit => console.log(hit.lngLat))
await map.ready
// 画面の終了時に off() と app.dispose() を呼ぶ
```

コンテナには高さと position:relative を指定する。開発サーバーの [最小例](http://127.0.0.1:5173/apps/minimal/) で確認できる。XR開始はユーザー操作で `app.enterXR()` を呼ぶ。実機の検証範囲は[互換性と試験票](xr-validation.md)を参照。

### XR診断と通常表示への復帰

以下は `amenonu/scene` と `amenonu` から利用できる。[最小例](../apps/minimal/main.ts)と[計測画面](../apps/hello/main.ts)を参照。

|API|動作|
|---|---|
|`await diagnoseXR()`|権限要求なしで secure、webgl2、webxr、vr、ar、fallback を返す。WebGL 2を確認済みなら真偽値を渡すとプローブ用コンテキストを作成しない。モード別に supported、unsupported、blocked、unknown を区別する。|
|`await app.tryEnterXR(mode)`|既定は immersive-vr。成功すると mode と error=null、開始失敗時には mode="desktop" とコード付きerrorを返す。既に表示中や破棄済みのシーンでは例外。失敗を例外で扱う場合は既存の app.enterXR を使う。|
|`await enterImmersive(renderer, mode)`|既存のThree.jsレンダラーで標準設定のセッションを開始しXRSessionを返す。renderer.xr.enabled を有効にする。VR・ARは local-floor が必須、hand-tracking は任意。独自の機能構成には startXR(renderer, mode, init) を使用。|
|`xrSessionInfo(session)`|許可済みのfeatures、blend、frameRate、入力元ごとの左右・手・レイ・プロファイルを取得。未報告の機能一覧やHzはnull。|
|`new XRFrameWindow(240)`|描画ごとに tick(timeMs)、中断時に pause()、新規計測時に reset()。read(hz) でfpsと区間統計を取得する。|
|`createXRPanel(camera)`|シーン内のカメラに非表示のメッシュを追加。panel.visible を切り替え、write(見出し, 詳細, エラー) で更新し、終了時にdispose()で解放する。|

診断はボタン押下前に行い、押下時は非同期処理を挟まずに開始する。モード対応だけでは必須機能や許可を保証できない。アプリ側で別の没入モードへの自動移行は行わない。

|エラーコード|対応|
|---|---|
|XR_INSECURE / XR_UNAVAILABLE|信頼されたHTTPS、ブラウザーのWebXR設定を確認し、通常表示を継続する。|
|XR_SECURITY / XR_DENIED|ユーザー操作、埋め込み権限、サイトの許可を確認して再試行する。|
|XR_UNSUPPORTED|モードと必須機能を確認する。|
|XR_BUSY / XR_ABORTED|重複操作を避け、終了または中断後に再試行する。|
|XR_FAILED|元の例外をerror.causeで確認する。|

### エントリ一覧

| 入口 | 用途 |
|---|---|
| amenonu | 従来の全機能。createXRMap、UIと地理データのメソッド付きcreateXRMapEngine |
| amenonu/input | [入力検査・CSV・PMTiles](input.md) inspectSource、csvPoints、inspectPMTiles |
| amenonu/field | createField、FieldRig と歩行制御 |
| amenonu/globe | [地球儀オブジェクト](globe.md)。createGlobe、昼夜境界、卓上handoff |
| amenonu/ar | [卓上AR](ar.md) |
| amenonu/scene-loader | Amenonu Scene の読み込み |
| amenonu/delivery | [広域の分割配信](wide.md) |
| amenonu/collaboration | [共同作図・参加者](city-lab.md) |
| amenonu/spatial-xr | [現地AR・点群・経路](city-lab.md) |
| amenonu/package.json | パッケージ情報 |
| amenonu/engine | createXRMapEngine、MapEngine、MapObject。place、compare、raycast、update、dispose |
| amenonu/scene | createMapScene、bindPointer、bindXRInput、startXR、createXRLocomotion、createXRMenu、XRComfort |
| amenonu/ui | attachMapUI(engine, options)。初回設定はengine生成時のuiにも指定可。再取得時は引数を省略 |
| amenonu/geo | createGeoLayer(engine, id, data, options)、geoJSON、座標変換。非同期置換はlayer.replaceAsync |
| amenonu/grid | gridCells、GridStack、統計と空間集計、[Cube の検証・表示・再生](cube.md) |
| amenonu/timeline | Trajectory、MapTimelineなどの時系列処理 |
| amenonu/diagnostics | Profiler |
| amenonu/draco/* | 配信用デコーダー。配信先をdecoderPathに指定 |

## 軽量昼光の日時

全国PLATEAUの法線付き・無地の建物に `buildingShading: "daylight"` を使う場合、地図ごとに `buildingSun` を指定できる。未指定時と `map.setBuildingSun(null)` で解除した後は、ワールド座標の固定方向 (2, 5, 3) を使う。日時を指定すると地図の回転に追従し、太陽が地平線より下にある間は環境光だけが残る。影は生成しない。太陽方向は近似値で、日照解析には使えない。

`time` は `Z` または `±HH:MM` 付きの日時、`center` は [経度, 緯度]（±180度、±90度以内）。SceneEffects の sun と同じ検証を行い、不正な値には RangeError を投げる。省略した座標には現在表示中の地図中心を使う。SceneEffects と MapTimeline からの自動更新はない。

```ts
import { plateauURL } from "amenonu"
import { MapTimeline } from "amenonu/timeline"

const start = "2026-06-21T07:00:00+09:00"
const map = engine.place({
  position: [0, 0, 0], center: [139.7, 35.7], zoom: 16,
  tileset: { url: plateauURL, composite: true },
  buildingShading: "daylight",
  buildingSun: { time: start }
})
const timeline = new MapTimeline(Date.parse(start), Date.parse("2026-06-21T20:00:00+09:00"))
timeline.rate = 3600
timeline.play()

// ホストの描画ループで engine.update の前に呼ぶ。elapsedMs は前フレームからの経過時間。
function updateSun(elapsedMs: number) {
  if (!timeline.playing) return
  timeline.advance(elapsedMs)
  map.setBuildingSun({ time: new Date(timeline.timeMs).toISOString() })
}

// 座標を固定する場合
// map.setBuildingSun({ time: start, center: [139.7, 35.7] })
// 固定光源に戻す場合は timeline.pause() の後に map.setBuildingSun(null)
```

`createMapScene` では `maps` の各要素に同じ設定を指定できる。`createXRMap` では `experimentalTabletop: "engine"` の共有卓上で両オプションを指定し、卓上生成後に `sdk.table?.object.setBuildingSun(...)` で変更する。

## 更新、失敗、破棄

- 地図の初回描画が成功すると ready が解決する。失敗時は status、error、errorイベントを確認し、retry() または setStyle() で復旧する。初回成功前の破棄は待機を中断する。
- エンジンの getAttributions() と onAttributionChange(fn) から出典を取得できる。独自シーンでは出典表示とリンクをデータ提供者の条件に合わせる。HTMLを直接挿入しない。
- GeoJSONは Blob または文字列を replaceAsync に渡すと、解析と索引生成をWorkerへ移せる。関数型adapterはメインスレッドで動く。density は auto または exact。tiling を on にすると少数地物でも索引を作る。編集や測定には原形を使う。
- 卓上パネルの文言は createXRMap の labels で変更できる。旧 setMapShape/getMapShape、setMapOpacity/getMapOpacity、addTileset/removeTileset、destroy は引き続き使える。新規コードでは setShape/getShape、setOpacity/getOpacity、setTileset（解除はnull）、dispose を使う。MapLibre本来の戻り値が必要な場合は sdk.map を使う。
- `rasterConcurrency` の既定値は `"auto"`。[近接した地図でMapLibreを共有](14-spatial.md)し、離れた地図では最大3基を使う。1〜4を指定すると距離にかかわらず固定の並列上限を適用する。
- MapEngine はページの非表示が60秒続くと、使用していない描画用MapLibreを解放する。`rasterHiddenTimeoutMs` で待機時間をミリ秒単位で変更できる（0で無効）。ブラウザのタイマー制限で遅れる場合がある。表示中の静止や短いタブ切替では保持する。
- `engine.releaseIdleRasters()` で明示的に解放し、解放したコンテキスト数を取得できる。描画・地物検索の待機中または実行中は解放せず0を返す。表示画像と履歴テクスチャは保持し、キャッシュにない地点への移動や地物検索でMapLibreを再生成する。再生成時は初回の応答が遅くなるため、操作のたびに呼ばない。ライブ地図とThree.jsのコンテキストは対象外。
- `bindPointer` を使う場合、自動解放から復帰した後、ページにフォーカスがあり、マウスのボタンを押さずに地図上を移動すると、その地図1面のMapLibreを先に準備する。準備だけでは表示画像や履歴を変更しない。再び非表示になったとき、または5秒以内に描画・地物検索がなかったときに破棄し、次の自動解放まで再準備しない。手動解放後は対象外。先行準備できていない状態でもドラッグ開始時は直ちに画像を要求する。
- 平面画像のドラッグ時は入力ごとに中心と表示位置を動かす。前回要求から各軸24 px未満で、直近の描画時間と移動速度から画像の余白が足りると見込める間は、画像生成をまとめる。最初の保留から100 ms以内、または指を離した時点で最新位置を要求する。`panBy` と `jumpTo` は即時に要求する。
- controls.twoHand に scale-rotate を指定すると両手による拡縮と回転を有効化する。motionResolution は高速パン時に画像の解像度を一時的に下げる試験機能。pixelRatio が0.5を超えるときのみ有効。

## 卓上の描画頻度と計測

`createXRMap({ ...options, experimentalTabletop: "engine", idleRendering: true, profile: true })` で共有卓上と計測を有効にできる。既定は共有卓上、連続描画、計測なし。両方式で `setIdleRendering(boolean)` と `getIdleRendering()` を使用できる。静止が250 msを超えると単一の非XR卓上で描画を約4回/秒に抑える。入力、カメラ、地図画像、パネル、建物、透明度の変更時には再描画する。XR中と複数配置中は常時描画する。独自のThree.jsアニメーションを描く場合は無効にする。

Explorerでは卓上と複数地図の静止時省電力を標準で有効にする。`continuous` で解除でき、`bench` では明示的に `idle` を付けた場合だけ有効になる。複数地図の `serial=1` は直列、`serial=0` は固定上限3基。

`pnpm build` 後に `pnpm test:browser raster-policy` で確認する。改善前のビルドを別ディレクトリに保存し、`BASELINE=/path/to/old/build REPEAT=4 RESULT=/tmp/results.json pnpm bench raster-policy` で交互に測定できる。近接8面ではドラッグ終了後のテクスチャ全画素と中心座標も照合する。macOSのメモリ値は準備完了から3秒後のChrome各プロセスのfootprint合計で、専用VRAMやピーク使用量は測定しない。

解放と再開は `pnpm test:browser raster-release` で確認する。上記の比較コマンドで `raster-policy` を `raster-release` に変更すると、近接8面で60回パンした後の解放前後のメモリと、キャッシュヒット・初回・次回の応答時間を記録する。非表示によるブラウザ側の動作変更を避けるため、測定では明示的に解放し、旧版は同じ時間待機する。

`pnpm test:browser raster-resume` は復帰時の先行準備と解放、初回ドラッグ、地物検索を確認する。`BASELINE=/path/to/old/build REPEAT=4 RESULT=/tmp/resume.json pnpm bench raster-resume` は、非表示イベントを模擬し、自動解放の待ち時間を40 msに短縮して10回反復する。地図をマウスで指してから200 ms後にパンし、更新を確認するまでの時間と再解放後のChromeのメモリを記録する。既定の60秒で測定する場合は `HIDDEN_MS=60000` を追加する。

`sdk.table?.metrics` の submissions と skipped は卓上生成からの描画回数と省略回数。profile が有効な場合、gpuP50 / gpuP95 / gpuP99 / gpuMax / gpuTotalMs は取得済み最大240件のGPU時間（ms）。gpuSamples、gpuWithUploadSamples、gpuWithoutUploadSamples で標本数を確認する。計測不能時の分位値は null。別コンテキストで動くMapLibreの描画時間は含まない。省略フレームはGPU標本から外す。fps はアニメーションループの実行頻度を表す。

## 0.25の共有卓上

`sdk.table?.metrics.transfersPerSecond` は直近1秒間の画像転送回数、`targetHz` は転送目標。移動時の余白不足やズーム変化で目標を超える場合がある。`buildingPrefetchHits` はエンジンで先読み要求をタイル取得に引き継いだ累計回数。通信に成功したファイル数や削減できたリクエスト数とは異なる。`buildingDownloadSlots` は共有エンジンの配信元ごとのダウンロード上限で、従来卓上では undefined。

Explorerでは `?table&tabletop=engine&plateau&gpu&lod=lod2` で詳細建物を指定し、取得上限と先読み利用回数を確認できる。lod は auto、lod1、lod2 のいずれか。指定がない場合は auto。
