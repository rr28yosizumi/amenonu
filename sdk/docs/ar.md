# 卓上ARの使い方と実機試験 · SDK 0.32

## 起動

`sdk/` で `pnpm dev` を実行し、[卓上AR](http://127.0.0.1:5173/apps/ar/)を開く。合成都市をそのまま使える。[QGIS 0.9.4の書き出し](../../qgis/SCENE.md)で作った同梱ZIPは「QGIS の Scene ZIP を開く」で指定する。PCでは4形式を卓上サイズでプレビューする。実寸VRの移動にはVRホストが必要。ARを開始できるのは合成都市または ar-table のプリセット。

配布版は `pnpm build:hello` の出力または動作確認ZIPの内容をフォルダー構成ごと[信頼済みHTTPSで配信](xr-validation.md)し、実機で `/apps/ar/` を開く。端末で選択したZIPはブラウザー内で展開する。サンプルはサーバーへ送信しない。Sceneの必須機能は実際の開始時に要求する。hit-test必須の版が拒否されたら、通常表示に戻り、QGIS側で固定配置の版を作って試す。

## 組み込む

```ts
import { createARScene } from "amenonu/ar";

const ar = await createARScene({
  container: document.getElementById("view")!,
  source: {style: {version: 8, sources: {}, layers: [
    {id: "land", type: "background", paint: {"background-color": "#75a590"}},
  ]}},
  map: {center: [139, 35], zoom: 16},
  widthM: 0.6,
});
document.getElementById("enter")!.onclick = () => {
  ar.enterAR().catch(console.warn);
};
```

- `ar.app` は [createMapScene](api.md) の戻り値。既存の地物を `ar.app.maps[0]` に追加できる。地図幅1 mを基準に親の `placement.content` で倍率を管理する。[Sceneを載せる](scene-loader.md)ときは [例](../apps/ar/main.ts) のように map.scale を1に戻し、保存幅を placement に一度だけ適用する。方位は保存方位に対する追加回転。
- `ar.placement.adjust({widthM:0.8, yawDeg:15, offsetM:[0,0.02,0]})` は模型の幅を80 cmにし、配置方向から15度回して2 cm持ち上げる。オフセットは配置時のローカル座標系のm単位。実寸は模型の辺の長さを指す。
- `place()` は次の有効なフレームで確定する。視線の前方にある上向きのヒット、水平面ポリゴン内の交点の順に使う。緑の枠が消えたら確定。検出できない場合の `reposition(true)` は視点の前方85 cm、下38 cmに置く手動プレビュー。高さを合わせて確定する。`reposition(false)` で再検出する。
- `placement.state` は desktop、searching、hit、plane、manual、fixed、anchored、lost。アンカーを取得できない場合はセッション内の座標で固定する。追跡中断時は隠し、参照空間のリセット時には再配置する。終了は `await ar.app.exitXR()`、画面の破棄は `ar.dispose()`。アンカーを永続化しない。
- `arSessionInit()` は任意機能として検出、アンカー、CPU深度等を要求する。`ar.enterAR(preset.requires)` で必須機能を指定できる。深度は float32、unsigned-short、luminance-alpha に対応。左・右のカメラレイヤー1・2を使用する。`ar.depth.active` が偽なら遮蔽なし。`depth:false` で要求を切れる。深度情報がない端末やGPU深度専用端末では現実物体による遮蔽を行わない。透明合成は端末のブレンド方式にも依存する。

## 実機の確認表

周囲を片付け、動かない机と定規を用意する。端末、OS、ブラウザー、照明、セッションの environmentBlendMode、enabledFeatures、depthUsage、左右別の結果を記録する。スマートフォンとパススルー対応HMDで各3回繰り返す。

|操作|確認する結果|
|---|---|
|初回の許可を拒否し、設定を戻して再度開始|通常画面でエラーが読め、再試行で開始する。背景は現実の映像が見え、黒い矩形や片眼の塗りつぶしがない|
|合成都市で壁、机の端、天板の順にゆっくり中央へ合わせる|壁に貼り付かない。水平面の枠が机上に出る。手動の状態と検出状態を区別できる|
|タップ、トリガーまたはピンチで確定。左右と反対側から観察し、一旦机を視野外にする|枠が消えて模型が机上に残る。アンカー追従または座標固定を記録。復帰時の位置ずれを定規で測る|
|幅を60 cmから80 cmに変え、向きと高さを調整|定規で辺を測る。HMDはスティック左右で回転、右の上下で幅、左の上下で高さ。DOM操作で裏の配置が誤発火しない|
|「再配置」またはグリップを押し、別の位置で確定。面探索中に「手動」またはグリップを押す|古い模型が残らない。手動で配置可能。DOMやゲームパッドのない端末では探索中の選択で手動、配置後の選択で再配置|
|遮蔽ありの表示で手や本を模型の前後に移す。片眼ずつ確認し端末を回転|現実物が手前にある部分だけが隠れる。深度が欠けた後に前の輪郭が残らない。非対応端末は遮蔽なしで操作を続けられる|
|QGISから固定配置と水平面必須の2版を出力しそれぞれ開く|保存した幅、出典、方位、表示層、地形強調を照合。非対応の必須機能はエラー。通常画面とARを往復して前セッションの姿勢が残らない|
|OS側で中断と再開、終了後に再入場|追跡喪失中に誤配置しない。終了後は通常画面の視点と透過が復元し、重複操作や残像がない|

## 実機不要の回帰試験

`pnpm test` で模擬フレーム、アンカーの遅延応答や拒否、欠測、ZIP読み込みを検査する。`pnpm build:hello && pnpm test:browser ar` はPython 3でQGISの書き出し関数を呼び、Chromeでプリセット切替、標高、幅、透過と左右別の模擬深度によるピクセル値、終了時の復旧を検査する。端末の追跡精度、実際のカメラ映像との位置合わせ、熱や長時間の動作は上の実機試験で判断する。
