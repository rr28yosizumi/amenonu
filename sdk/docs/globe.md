# Globe（地球儀オブジェクト）

**未公開**　[サンプル](../apps/globe/) ・ [API一覧](api.md)

Global表現の第一弾として、地球儀を卓上のオブジェクトとして使う形態を実装する。フィールド（没入）形態と卓上・フィールドとの遷移は後続フェーズで、作図・計測などの作業機能は対象外とし、状態の受け渡し境界だけを公開する。

## 方式

- 非表示のMapLibre地図（globe投影、`preserveDrawingBuffer`）を描き、そのcanvasをThree.js球体へテクスチャ転送する。Cesiumには依存しない。
- ラベル帯は含めたまま転送する。地球儀上でも大陸名・主要国名・主要都市名が読めることを受け入れ条件とし、隠し地図の既定解像度（1024px、pixelRatio 2）はラベル可読性を下限に決めている。
- 裏側も反対側中心の隠し地図で描くため、オブジェクトを裏から見ても実際の地表が見える（`backside: false` で無効化でき、裏側は暗い代替表示になる）。
- 地球儀の回転は地理的中心の移動として扱う。オブジェクト自体の配置・傾き・拡縮は通常のThree.jsオブジェクトとして行う。
- テクスチャ転送は描画が変わったときだけ、`updateIntervalMs`（既定50ms）間隔で上限を設けて行う。静止時は転送しない。

## 使い方

```ts
import { createGlobe } from "amenonu/globe";

const globe = await createGlobe({
  style, // MapLibreスタイルURLまたはオブジェクト
  center: [138, 37],
  zoom: 2,
  radius: 0.3,
  dayNight: { time: "2027-01-02T03:00:00Z" },
});
scene.add(globe.object);
globe.on("select", ({ at }) => console.log(at));
globe.on("handoff", (state) => openTabletop(state));
globe.rotateBy(-10, 5);
globe.setView({ center: [141.15, 39.7], zoom: 8 });
globe.dispose();
```

複数配置できる。各地球儀は隠し地図を最大2基（表・裏）持つため、同時表示数とWebGLコンテキスト上限に注意する。

隠し地図は帰属表示を持たないため、クレジットは呼び出し側が表示する。`getAttributions()` が `attribution` オプションとスタイル内ソースの帰属を返す（スタイル読込後に読むこと）。

## 状態とhandoff

状態モデルは `center` / `zoom` / `bounds` / `selection` / `time` / `handoffReady`。zoomが閾値（`handoffZoom`、既定8）以上になると `handoff` イベントで受け渡し状態（中心、範囲、zoom、選択地点、時刻）を通知する。`requestHandoff()` で任意の時点でも発行できる。卓上地図を開く処理は呼び出し側の責務。

- 実地図が正本。中心緯度はMapLibreの上限85.051129°で、zoomは `mapOptions` の `minZoom`/`maxZoom` で制限され、SDK状態は制限後の実値を採用する。入力の有限性と範囲は事前検証し、不正値は `RangeError` で拒否する。
- `state`・`pick`・シェーダーは、公開済みの同じ世代を表す。テクスチャは更新時にステージングcanvasへコピーした確定画像を読み、その後にMapLibreが次フレームを描いても、Three.jsの描画前に公開画像だけが新しくなることはない。`setView()` 直後の未描画カメラは状態に現れない。`ready` は表・裏両方の隠し地図が一度idleになったことを意味する。
- `bounds` が日付変更線をまたぐ場合は `west > east` で表す（例: west 170、east -170）。利用側は `[west, 180] ∪ [-180, east]` として扱う。全経度を覆う場合は `[-180, 180]`。
- 隠し地図のカメラは回転・傾き・paddingなしに固定する。`mapOptions` の `bearing` / `pitch` / `padding` は未対応で、指定すると `RangeError` になる。

## ピック仕様

- `pick(raycaster)` は球体レイキャストから経緯度を逆算し、`select` を発行する。シェーダーはMapLibreの透視投影（カメラ距離と円盤半径）でUVを算出するため、表示された地物とピック座標は一致する。戻り値・イベント・内部状態は別コピー。
- 裏半球のヒットも実座標に解決し、`backside: true` で区別する。
- 極付近では経度が本質的に不安定になる。緯度は正確に返る。

## 昼夜境界

`dayNight: { time }` でターミネーターを表示する。太陽方向は既存の昼光と同じ近似（直下点の計算）で、夜側を暗くし境界付近に夕焼け色を加える。日照解析には使えない。`setDayNight(null)` で無効化できる。

大気の縁（フレネル）と経緯線は任意表示（`atmosphere` 既定有効、`graticule` 既定無効）。

## 受け入れ条件と確認状況

1. 卓上に地球儀を置いて回転でき、地点選択で経緯度が取れる。
2. 複数配置して比較できる。
3. 全球で大陸名・主要国名、日本表示で主要都市名のラベルが読める。
4. 昼夜境界が時刻に応じて表示される。
5. handoff判定と受け渡しJSONが動作する。
6. 既存テスト通過、ベンチ悪化なし（測れる範囲）。
7. XR実機・実タイルの見た目は未確認として区別する。

状態モデル・ピック逆算・handoff判定・昼夜計算・透視投影は `tests/globe.test.mjs` で単体検証し、描画統合（色一致、投影一致、世代管理、初期化失敗時のリーク、生成・破棄反復）は `pnpm test:browser globe` で検証する。実タイルでのラベル可読性とXR実機での操作感は、実機確認が済むまで未確認とする。

## 限界

- 球体への転送のため、球体の縁・極付近のラベルは歪む。正面付近の可読性を優先する。
- 高zoomでは円盤がcanvasより大きくなり、描画範囲の外は深海色へフェードする。地域の詳細は卓上handoff後に扱う。
- 地形・3D Tiles全球は持たない。
