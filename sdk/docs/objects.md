# 地図をVR空間に置く

[デモ](http://127.0.0.1:5173/?objects&offline) ｜ [実装](../apps/objects/main.ts) ｜ [模擬コントローラー試験](../tests/objects.mjs)

空間上の位置、回転、倍率にはThree.js標準の操作を使う。地図板の直径を変えても表示中の住所や縮尺レベルは変わらない。地図内の表示範囲はズームで変更する。中心を固定してズームを1段下げると、同じ直径の地図板におよそ2倍の距離が入る。

| 目的 | PC・タッチ | VRコントローラー |
|---|---|---|
| 位置・高さ | 地図上をドラッグ、高さスライダー | 片手でグリップを握って移動 |
| 向き | X・Y・Zを選び右ドラッグまたは回転モード。各軸のスライダーでも調整 | 持った手を回転、または両手でひねる |
| 地図板の直径 | 拡縮モードで左右ドラッグ | 両方のグリップを握って手を開閉 |
| 表示する地理範囲 | 地図上のホイールまたは表示範囲スライダー | 地図を指してスティック上下 |
| 地図内の移動 | このデモでは地図板の移動を優先 | トリガーでドラッグ |

地図外からドラッグすると視点を回転し、ホイールで前後に移動する。W/S は水平面の前後、A/D は左右、Q/E は下降・上昇。ドラッグ中は開始時の操作対象を維持する。入力欄の操作中やXR中はキーボード移動を停止する。「初期位置に戻す」で地図と視点を復元できる。

回転スライダーはThree.jsのオイラー角（XYZ順、単位は度）を操作する。例えば `map.rotation.set(Math.PI / 6, Math.PI / 4, 0)` でX軸30度、Y軸45度を一度に設定できる。

## 最小コード

高さを指定した view 要素と vr ボタンを用意し、SDKサンプルのデータを同じサーバーで配信する。1単位を1 mとした床基準の例。デモ本体はデスクトップ向けに pointer: false を指定して独自のドラッグ操作を追加している。

```ts
import { createMapScene } from "amenonu/scene"

const app = await createMapScene({
  container: document.getElementById("view")!,
  source: {
    style: "/data/japan-20260806.json",
    archive: "/data/japan-20260806.pmtiles",
    attribution: "© OpenStreetMap contributors"
  },
  controls: { twoHand: "scale-rotate" },
  maps: [{
    position: [0, 1, -1.1], size: 1, shape: "circle",
    center: [139.7671, 35.6812], zoom: 15.5
  }]
})
app.camera.position.set(0, 2, 0.5)
app.camera.lookAt(0, 1, -1.1)
const map = app.maps[0]
map.position.set(0.1, 1, -1.1)
map.rotation.y = Math.PI / 6
map.scale.setScalar(1.2)
map.zoomBy(-1)
document.getElementById("vr")!.onclick = () => app.enterXR().catch(console.error)
window.addEventListener("pagehide", () => app.dispose(), { once: true })
```

## 既存の2Dアプリから使う

```ts
import { createXRMap } from "amenonu"
const sdk = await createXRMap({
  container: document.getElementById("view")!,
  style: "/data/japan-20260806.json",
  archive: "/data/japan-20260806.pmtiles",
  attribution: "© OpenStreetMap contributors",
  center: [139.7671, 35.6812], zoom: 16,
  experimentalTabletop: "engine"
})
await sdk.setTable(true)
const { engine, object } = sdk.table!
object.position.x = -0.4
object.scale.setScalar(0.5)
const second = engine.place({
  position: [0.4, 0, 0], size: 0.7,
  center: [135.4959, 34.7025], zoom: 16
})
// 画面を閉じる際は sdk.dispose() で2枚とも解放する
```

卓上の追加地図は同じエンジンで描画する。別々の createXRMap 呼び出し間のキャッシュ共有は対象外。主地図が2Dとの同期対象。主地図は2DのMapLibreキャンバスを直接使う。動的画像、カスタムレイヤー、地物状態を維持し、パネルと選択処理は従来の卓上と共通。追加地図は独立したスタイルとズーム範囲（2〜22）を持ち、主地図の実行時変更を自動複製しない。独自シーンではデータ提供元が要求する出典をXR空間でも表示する。実機での操作性とフレーム更新は未確認。
