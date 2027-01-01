# 複数地図の同期比較と地理データ拡張API

[サンプルを開く](http://127.0.0.1:5173/?multi&compare&offline) ｜ [要件と設計](24-comparison-plan.md) ｜ [操作・地図UI](17-map-ui.md)

サンプルは東京駅周辺を2枚の地図に表示する。比較用の観測点、経路、区域は架空のデータ。同じ地点を青とオレンジで表示する。片方をドラッグして両方の地図を動かし、片方だけ「この地図に表示」をオフにする。表示中の地物を選択すると、同期相手でも同じIDの地物を選択し、パネルに属性を最大8件表示する。同期を「ズームのみ」にして別の都市を選ぶと、離れた場所を同じ縮尺設定で比較できる。

「GeoJSON を読み込む」で手元のJSONを選ぶ。「先頭の地物へ移動」は、点・線の始点・ポリゴン外周の先頭に中心を移す。ファイルはブラウザー内で解析する。移動先の地図、地形、建物には通常のデータ取得が発生し得る。サンプルの読込枠は1つで、次の読み込みが成功すると内容を差し替える。SDKではIDを変えて複数のレイヤーを同時に使える。

![同じ区域、観測点、経路を2枚に表示](compare.png)

背景は © OpenStreetMap contributors。[地図データの出典](../README.md#データと権利) を参照。

## 1. 地図を同期する

```ts
const a = engine.place({ position: [-0.8, 1, -1] });
const b = engine.place({ position: [0.8, 1, -1], shape: "circle" });
const sync = engine.compare([a, b], "view");
b.jumpTo([139.7671, 35.6812], 16.5);
b.setOpacity(0.7);
```

|モード|連動する設定|独立した設定|
|---|---|---|
|view（既定）|中心、ズーム|配置、回転、スタイル、形状、透明度、DEM、建物、UI|
|center|中心|上記に加えてズーム|
|zoom|ズーム|上記に加えて中心|

- 最初の1枚を開始時の基準にする。以降は操作した地図から双方向に反映する。パン、ホイール、XR入力などが呼ぶ `jumpTo` を共通の通知点にする。再帰を防ぎ、値が同じ地図には画像生成を要求しない。表示画像のロードは非同期。複数地図の同時描画完了や異なる緯度での実距離の一致は保証しない。
- `sync.add(c)` は現在の先頭地図に合わせて追加する。`sync.remove(b)`、`sync.dispose()` は現在の表示を残して連動を解除する。地図の破棄時に自動離脱する。1枚の地図が同時に入れるグループは1つ。同一エンジンの生存中の地図を指定する。登録前に全件を検査する。
- 既存のRasterPool、地形と建物のキャッシュを利用する。スタイル、中心、ズーム、画素比などの条件が一致する画像は同じテクスチャを参照できる。地図ごとの描画・当たり判定は個別に行う。

## 2. 同じデータに異なる表現を与える

```ts
const geo = engine.createGeoLayer("stations", {
  type: "Feature",
  id: "tokyo",
  properties: { name: "東京駅", code: "TYO" },
  geometry: { type: "Point", coordinates: [139.7671, 35.6812] }
});
const left = geo.addTo(a, { pin: { color: "#006aba" } });
const right = geo.addTo(b, { pin: { color: "#d74716" } });
right.setStyle({ opacity: 0.6 });
const station = geo.properties("tokyo");
const off = engine.attachUI().forMap(a).on("activate", ({ target }) => {
  if ("source" in target && target.source === geo.id)
    console.log(geo.properties(target.id));
});
// 画面を閉じるとき
off();
left.unbind();
right.unbind();
geo.dispose();
sync.dispose();
```

`engine.createGeoLayer(id, input, adapter?)` は同じエンジンのUIコレクションを1つ作る。既存のUIソースとIDを重複させない。独自モデルやアイコンを使う場合は先に `attachMapUI(engine, options)` を呼ぶ。UIのoverlay層として表示するため、DEM追従、地図のクリッピング、レイヤー分解、レイ・指での選択が使える。MapLibreの任意のスタイル層の間への挿入には対応しない。

- `size`、`revision`、`ids()`、`get(id)`、`properties(id)` で状態を参照できる。属性と地物はコピーを返す。`replace(next)` は全件を変換・検証して1回で更新する。変換、重複、座標、形状の検証で失敗した場合は従前のデータを保持する。空のFeatureCollectionで全件クリアできる。
- GeoJSONはGeometry、Feature、FeatureCollection、Point、LineString、Polygon（穴を含む）、各Multi型、GeometryCollectionを扱う。nullのgeometryはスキップする。座標は経度・緯度の順、経度±180°、緯度±85.05112878°。3番目の値は標準変換で無視する。高さを指定する場合は独自アダプターを使う。
- IDはFeature.idを文字列化し、省略時は0からの順番を使う。Multi型やGeometryCollectionは親IDに `/0`、`/1` のように枝番を付ける。衝突するIDはエラー。表示名はproperties.name、properties.label、IDの順。並べ替えて更新するときは安定したIDを指定する。
- データ変換・検証は同期処理で、全件をメモリに保持する。巨大な全国データには表示範囲で事前に抽出したデータを渡す。[0.20.0で追加した自動タイル分割と座標変換](30-tiles.md)も参照。

## 3. 独自形式を追加する

```ts
import type { GeoAdapter } from "amenonu";

type Row = { key: string; lon: number; lat: number; value: number };
const sensors: GeoAdapter<Row[]> = function* (rows) {
  for (const r of rows) {
    yield {
      feature: {
        id: r.key, kind: "pin", label: String(r.value),
        at: [r.lon, r.lat], height: { mode: "surface", offsetM: 3 }
      },
      properties: { value: r.value }
    };
  }
};
const observations = engine.createGeoLayer("samples", [
  { key: "A", lon: 139.767, lat: 35.681, value: 20 }
], sensors);
observations.addTo(a);
observations.replace([{ key: "A", lon: 139.767, lat: 35.681, value: 24 }]);
```

変換先は既存の `MapUIFeature`。CSV、業務API、独自バイナリは利用側でデコードしてから渡す。属性は構造化複製できる値を使う。標準変換を組み合わせたい場合は公開関数 `geoJSON(input)` の出力を加工する。

## 確認

`pnpm test` で通知の循環、離脱、形式変換、更新失敗、属性保持を確認する。`pnpm build` の後に `pnpm test:compare` で実ブラウザーの同期、画像共有、表示とスタイルの独立性、選択、ファイル差し替え、追加と削除を確認できる。
