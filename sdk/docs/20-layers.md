# Amenonu 0.15.0　レイヤー分解と空間操作

建物とUIの横移動、半透明層の交差は [0.16.0の変更点](21-stack.md) を参照。この文書の制約と測定結果は0.15.0時点のもの。

[起動手順](../README.md) ｜ [分解表示のデモ](http://127.0.0.1:5173/?multi&layers&p2&offline) ｜ [地名を含むオンライン版](http://127.0.0.1:5173/?multi&layers)

![東京の道路、建物、作図を持ち上げ、大阪を通常表示した例](layers.jpg)

複数配置の「レイヤー分解」で選択中の地図を操作する。「全展開」を押し、「横から見る」で低い視点に移動する。地図外のドラッグで角度を調整できる。高さと展開率を変え、他の地図と比較する。「収納」は設定を保持し、「初期化」は設定も戻す。画面上の写真は © OpenStreetMap contributors。[データの出典と権利](../README.md#データと権利) を参照。

## 最小例

`createXRMapEngine` の `place` で作った地図に使用する。Three.js の描画マスク用プロパティ `layers` と区別して `layerStack` とした。アプリ側で従来通り毎フレーム `engine.update(time, camera)` を呼ぶ。

```ts
await map.ready;
const stack = map.layerStack;
stack.setGuide(map.center);
stack.setDraggable(true);
await stack.explode({height: 0.6, duration: 900, easing: "easeInOut"});
stack.setProgress(0.5);
stack.setLayout([
  {id: "water", offset: -0.12, opacity: 0.7},
  {id: "transport", offset: 0.24, x: 0.08},
]);
stack.focus("transport", {otherOpacity: 0.2});
map.on("tap", hit => console.log(hit.group, hit.lngLat));
```

`height` は全展開時に自動配置で使う高さ。既定は 0.5 m。親の拡縮前の地図オブジェクト空間で測り、地図面に垂直に展開する。上の例では、展開率 50% の道路は地表から 12 cm 上、右に 4 cm 移動する。地形の起伏と建物自体の高さはこの値に加算される。元データの標高は変えない。

- `stack.setExplosion({enabled:true, height:0.6, progress:1, quality:"auto"})` で一括設定。展開率と不透明度は 0〜1。展開率 0 は通常描画に戻る。`setHeight` と `setProgress` は進行中のアニメーションを終了する。
- `stack.setLayout` は指定項目を部分更新する。個別高さ `offset` は自動値を上書きし、負値や全体の高さを超える値も指定できる。`offset: undefined` で自動に戻る。地表は固定。横移動 `x` は地表、建物、UI以外の画像層に対応する。地下を見るときは地表の `opacity` を下げるか `visible:false` にする。
- `stack.focus()` で強調を解除する。`stack.setGuide()` でガイドを消す。`await stack.collapse({duration:600})` で収納する。アニメーションはエンジンの時刻に従い、中断時も Promise は完了する。画像のロード状態は `loading` と `active` で確認する。失敗時は通常表示に戻し、エンジンの `onError` に通知する。
- 全体と各層の不透明度は乗算する。既存の `setLayerOpacity` で basemap、terrain、plateau を個別に調整できる。

## グループ割当

下から ground（地表とDEM）、landuse（土地利用）、water（水域）、transport（道路鉄道）、building（建物と3D Tiles）、boundary（行政界）、label（記号と地名）、overlay（ピン・軌跡・作図・発光・ランドマーク）の順。地名を省略するオフライン版など、空の層でも他の層の高さは一定。屋上アンカーは移動した建物に追従する。

MapLibre のレイヤー種別、source-layer、ID を使って自動分類する。手動で指定する場合の `layers` はスタイルのレイヤーIDで、グループ内では元のスタイルの順序を維持する。

```ts
stack.setGroups([{id:"forest", layers:["landcover_forestland"]}]);
stack.setLayout([{id:"forest", offset:0.15, visible:true}]);
stack.setProgress(1);
```

未指定のレイヤーには自動分類を使う。独自グループは末尾に追加する。グループの再指定は個別配置と強調をリセットする。`stack.setGroups([])` で自動分類に戻す。スタイルの複雑なレイヤー間の重なりやシンボル衝突は分離前と異なる場合がある。元の画像は収納用に保持する。

## 空間入力と描画

- `engine.raycast`、`overlapSphere`、`contact` の結果の `group` で分解中の層を取得する。画像のアルファを1画素1ビットで保持し、透明部分は通過させる。`map.geoToWorld(point, "transport")` と `map.worldToGeo(world, "transport")` は分離量を反映する。
- 層のドラッグを有効にすると、地物上のマウスまたはコントローラーのレイで上下に移動できる。地図を斜めから見ると操作しやすい。XRでは `bindXR(controller, hand)` と毎フレームの `contact(hand, worldTip, radius)` を組み合わせる。接触中の selectstart でつかみ、selectend で離す。UI操作は優先される。
- MapLibre の描画キューとPMTilesを共用し、分解専用のWebGLコンテキストは作らない。同一スタイル、グループ構成、地点、ズーム、解像度の画像を共有する。空の画像は解放する。平面上で疎な画像は16×16区画から描画対象を抽出し、DEM利用時は既存の地形メッシュを共用する。
- `full` は地図本体と同じ解像度。`balanced` は各辺を原則75%にする。`auto` はさらに地図枚数、画像予算と負荷判定を画像生成時に反映する。最小ピクセル比は0.25。使用中の画像が予算を超える場合がある。高精細設定は細い道路や細かい文字の確認に適する。
- パン、ズーム、スタイル変更後は新しい層が揃うまで通常画像を使う。高さと透明度の操作だけなら画像を再生成しない。分解時は透明メッシュをThree.jsで直接描画する。異なる地図の半透明層を物理的に交差させると、画素単位で正確な前後関係を保証できない。

## 検証

```sh
pnpm check
pnpm test
pnpm data
pnpm build
pnpm test:layers
pnpm bench:layers
```

Chromeで東京と大阪のJapan PMTilesを表示。既存のオフラインスタイルを使い、操作試験ではDEMと建物のローカル試験データ、P2の作図も検証する。ハンド入力は接触座標と選択イベントの模擬。VR機器のトラッキング精度、発熱、実際のPLATEAU配信負荷は未検証。

### 地図2枚の描画コスト

[計測生データ](benchmarks/layers-0.15.0.json) は Chrome 159、ANGLE Metal、Apple M6。単眼はブラウザー領域1280×880、両眼は片眼2048×2048。地図以外の装飾と追加データを無効化し、展開時は高さ0.38 m。450 ms待ってから各条件90フレームを測定した。高精細と自動は順番に2回ずつ実行し、各回のp95の平均を掲載した。他の条件は各1回。通常表示は同じビルドの収納状態。

|状態|単眼 GPU p95 (ms)|両眼 GPU p95 (ms)|両眼 CPU p95 (ms)|両眼描画回数 / フレーム|地図画像合計 (MiB)|
|---|---:|---:|---:|---:|---:|
|通常|0.87|4.47|0.60|4|2.53|
|展開・高精細|1.31|5.28|0.65|24|15.19|
|展開・自動|1.45|4.80|0.65|24|9.65|
|展開率を連続変更・自動|1.33|5.01|0.70|24|9.65|
|収納後|1.54|4.02|0.40|4|2.53|

- 全条件で約60 fps、フレーム間隔p95は16.7〜16.8 ms。高精細から自動にすると両眼のGPU時間は約9.1%減り、通常表示に対して約0.33 ms増えた。単眼は高精細から約0.14 ms増加。通常と収納後でも変動があり、単眼での速度改善は確認できなかった。
- 2枚の分解用画像は12.66から7.12 MiBに減少（43.75%削減）。通常画像を含む合計では36.5%削減。CPU側の判定マスクは0.316から0.178 MiB。収納で分解用画像を解放し、Three.jsのテクスチャ数は12から2に戻った。全条件で定常時のMapLibreコンテキストは1。
- 通常地図の準備後に2枚の分解用画像が揃うまで466〜513 ms。展開率の連続変更中の追加ラスタライズは0回。画像生成中のMapLibreのGPU時間はThree.js側のタイマークエリに含まない。
- 画像容量はRGBA8のピクセル数で算出し、GPU全体の実使用量やブラウザー内の複製は含まない。JSヒープ観測値は約15〜126 MiBでGC時期の影響が大きい。画像の節約量からプロセス全体の削減率は推定できない。
