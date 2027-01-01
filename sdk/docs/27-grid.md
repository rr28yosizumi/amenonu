# 分析グリッド

[複数の統計レイヤーの分解と連動選択](28-grid-stack.md)

[起動手順と地図の出典](../README.md) ｜ [地理データAPI](25-comparison.md)

`pnpm dev` で [1枚の地図に100 mの正方形を表示](http://127.0.0.1:5173/?multi&grid&offline&n=1)。「複数配置」→「分析グリッド」で地図ごとに形式を選ぶ。サイズや解像度を変えると現在の中心で再作成する。パン後に対象を移すには「現在の中心で再作成」を押す。表示数は地図の端で切り取る前の生成数。

![東京駅付近に重ねたH3解像度10のセル。背景 © OpenStreetMap contributors](grid-h3.png)

## SDK

`engine` は MapEngine、`map` はそのエンジンの MapObject。座標は経度、緯度の順。各セルは地表に沿ったポリゴンで、レイヤー分解時はピン・作図と一緒に移動する。区画のみの表示では、地図を操作できるようセルの選択とラベルは無効。

```ts
import { gridCells, type GridSpec } from "amenonu";

const layer = engine.createGeoLayer<GridSpec>(
  "analysis", { type: "square", center: map.center, size: 100, rings: 5 }, gridCells
);
const view = layer.addTo(map, {
  polygon: { fill: "#08b9ca", fillOpacity: 0.16, outline: "#00566a", widthDeg: 0.09 }
});

// 以下は切り替え例。必要な操作だけ実行する。
layer.replace({ type: "jis-mesh", center: map.center, size: 500 });
layer.replace({ type: "h3", center: map.center, resolution: 10, rings: 5 });
layer.replace({ type: "jis-mesh", cells: ["53394611", "53394612"] });
layer.replace({ type: "h3", cells: ["8a2f5a32d95ffff"] });
view.setStyle({ opacity: 0.6 });
// 利用終了時に layer.dispose() ですべての地図から解除する。
```

|形式|指定とID|
|---|---|
|正方形|一辺1〜100,000 m。中心緯度の縮尺でWebメルカトル平面を分割。IDは中心を `0,0` とする東、北方向の列・行。作成中心を変えると同じIDの位置も変わる。広域では地上の辺長に差が出る。|
|標準地域メッシュ|約1 km、500 m、250 mに対応する8、9、10桁のコード。境界上は北・東側に含む。統計データの有無や陸域は判定しない。|
|H3|解像度0〜15。h3-jsのgridDiskで近傍を生成し、五角形を含む各セルの境界を使用。IDは小文字の16進文字列。|

`rings` は中心からの周数（0〜15、既定2）。四角形は一辺が 2 × rings + 1 セル。ID指定は重複なしで最大1,024件。IDは `layer.ids()` と `layer.properties(id)?.cellId` で取得できる。範囲外の値、重複ID、投影できない高緯度のセルなどは例外になり、更新前の表示を維持する。

## 統計表示

[東京駅周辺のH3デモ](http://127.0.0.1:5173/?multi&grid&stats&offline&n=1) は架空の件数を表示する。最大高を0にすると平面表示に戻る。上面や側面を選ぶと、地図上に値、サイドバーにセルID・値・表示高が出る。同じセルを再選択すると解除する。パンするときは「セル選択」をオフにする。凡例と詳細はブラウザーの操作パネルに表示する。

![H3の件数を色と高さで表示。背景 © OpenStreetMap contributors](grid-analysis.png)

「統計値」→「JSON入力」でセルIDをキーにした集計済みデータを貼り、「値を適用」を押す。例えば正方形なら次のように入力する。

```json
{"0,0": 80, "1,0": 40, "-1,0": 0, "0,1": null}
```

未指定と null は灰色の欠損、0 は有効な値。凡例の右列はクリップ前の全生成セル数を階級別に集計する。入力範囲外のIDは表示しない。H3は小文字、標準地域メッシュは文字列で指定する。正方形は作成中心に対する相対IDなので、中心や区画の変更時は入力データとの対応を確認する。

### 統計表示のSDK例

```ts
import { analyzeGrid, type GeoItem } from "amenonu";

const result = analyzeGrid(
  { type: "jis-mesh", cells: ["53394611", "53394612", "53394613"] },
  { "53394611": 80, "53394612": 0, "53394613": null },
  { domain: [0, 100], maxHeightM: 120, unit: "件" }
);
const analysis = engine.createGeoLayer(
  "counts", result.items, (items: GeoItem[]) => items
);
analysis.addTo(map);
const ui = engine.attachUI().forMap(map);
const off = ui.on("activate", ({ target }) => {
  if ("source" in target && target.source === analysis.id) {
    ui.select(target);
    console.log(analysis.properties(target.id));
  }
});
console.table(result.legend);
console.log(result.missing, result.missingColor);
// 更新時は新たに analyzeGrid した結果の items を analysis.replace に渡す。
// 終了時に off() と analysis.dispose() を呼ぶ。
```

- 色は既定で5等分。自動範囲は対象セルの有効値の最小〜最大。全値が同じ場合は1階級。各階級は下限を含み、最後だけ上限も含む。比較時は同じ `domain` を渡すと、範囲外は両端の色に収まる。`colors` に1〜12色の配列、`missingColor` に欠損色を指定できる（#RRGGBB）。
- 高さは正の値を上限値で割り、最大1倍に制限して `maxHeightM`（0〜100,000 m、SDK既定0）を掛ける。負数は色で表現し、値または上限が0以下なら高さは0。上面は地形に沿い、表示高は可視化用の地表からの距離。選択ラベルは長い値を丸めるため、正確な値は `properties(id).value` を使う。
- 小範囲の集計済みデータを対象とする。点データの空間集計や、移動に伴う範囲・解像度の自動変更は含まない。

## 検証

`pnpm test` で座標、東京駅のコード、境界、無効な更新を確認。地図取得後にChromeがある環境で `pnpm test:grid` を実行すると、3形式の切り替え、立体表示、選択と解除、平面表示、JSON入力の正常・異常系を検証できる。
