# 分析レイヤーの分解と連動選択

[起動と地図の出典](../README.md) ｜ [統計グリッドの入力](27-grid.md) ｜ [比較デモ](http://127.0.0.1:5173/?multi&grid&stats&split&offline&n=1)

## 同じ地点を比較する

デモの左は100 mの正方形、右はH3解像度10。件数は動作確認用の架空データ。どちらかの上面または側面を選ぶと、選んだ経緯度を含むセルが各レイヤーで強調される。オレンジの線が各面の同じ地点を結ぶ。各セルのID、値、表示高をサイドバーで確認できる。同じセルを再選択するか「選択解除」で解除する。

![正方形とH3の同じ地点を選択。背景 © OpenStreetMap contributors](grid-split.png)

1. 「分析グリッド」で統計値を設定し、「現在の統計を比較用に複製」を押す。複製にはその時点の区画、統計値、色、高さ、凡例が残る。
2. 編集中の区画やJSONを変更する。標準地域メッシュ、正方形、H3を混在できる。デモでは地図ごとに編集中1層と複製3層まで。各層のスイッチで個別に非表示にできる。
3. 「横に並べる」「縦に分解」で配置を切り替える。横位置と高さは各層で調整できる。「展開率」を0にすると元の位置で重なり、1で設定した位置に戻る。完全に重なる層は個別の表示スイッチで切り替える。
4. 「選択を連動」をオフにすると選んだ層だけを強調する。パンしたいときは「セル選択」をオフにする。「解除」は該当の複製を取り除く。区画の「表示しない」は複製を含めてその地図のグリッドを破棄する。ページ再読み込みでも設定は消える。

![縦方向に分解したレイヤーと対応点。背景 © OpenStreetMap contributors](grid-vertical.png)

**比較時の注意**　対応付けは選択地点を含むセルを各層から1件ずつ探す処理。面積按分や再集計は行わない。区画の大きさが違う場合、件数を比較する際は分母や面積を確認する。JSONの自動配色範囲は層ごとに異なるため、色の比較には各層の凡例を確認するか、SDKで共通の domain を指定する。

## SDK

同じ MapObject 上の複数の GeoLayer を GridStack で管理する。表示と入力は既存の Three.js / TypeScript の描画・UI処理を使用。各レイヤーの addTo は stack.add が行う。

```ts
import { GridStack, analyzeGrid, type GeoItem } from "amenonu";

const center: [number, number] = [139.767125, 35.681236];
const scale = { domain: [0, 100] as const, maxHeightM: 100, unit: "件" };
const a = analyzeGrid(
  { type: "square", center, size: 100, rings: 1 },
  { "0,0": 40 }, scale,
);
const b = analyzeGrid(
  { type: "jis-mesh", cells: ["5339461132"] },
  { "5339461132": 72 }, scale,
);
const adapter = (items: GeoItem[]) => items;
const square = engine.createGeoLayer("square-counts", a.items, adapter);
const mesh = engine.createGeoLayer("mesh-counts", b.items, adapter);
const stack = new GridStack(map, (matches, at) => {
  for (const m of matches) console.log(at, m.source, m.id, m.properties?.value);
});
stack.add(square, { x: -0.53, offset: 0.05 });
stack.add(mesh, { x: 0.53, offset: 0.05 });
stack.select(center, square.id);

// 縦に分解する場合
stack.setLayout(square.id, { x: 0, offset: 0.06 });
stack.setLayout(mesh.id, { x: 0, offset: 0.54 });
stack.setProgress(1);
```

- x は右方向、offset は上方向。単位は卓上のメートルで、既存のレイヤー分解の overlay を基準にする。親の拡縮・回転は全体に適用される。統計値の maxHeightM は地図上の地上距離で別単位。
- setLayout は指定した層の変更のみを適用する。visible、opacity（0〜1）にも対応。非表示、透明度0、対象範囲外の層は選択結果に含まれない。欠損セルは値 null のまま返す。
- select は経度、緯度の順。連動は既定で有効。setLinked(false) で選択元のみ、clear() で解除。境界で複数のセルに一致する場合は選択元と同じIDを優先し、それ以外は登録順。地図の移動による位置ずれを避けるため、経緯度で照合する。
- layer.replace を呼んだ場合は stack.refresh() で再照合。stack.remove(layer.id) は該当層の表示を解除する。終了時は stack.dispose() の後で各 GeoLayer の dispose() を呼ぶ。

## 検証

`pnpm test` で異種グリッド、境界、日付変更線、原点の異なるローカルID、データ更新、非表示と解除を検証する。Chromeとサンプル地図がある環境では `pnpm test:grid-stack` で双方向の選択、連動切り替え、横・縦の配置、展開率と解除を確認できる。
