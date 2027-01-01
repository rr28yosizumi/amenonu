# 目的別クイックスタート · 0.35

[地理データの持ち込み](input.md) ・ [実機試験票](input-devices.md)

[機能別ガイド](README.md) ・ [実機確認](xr-validation.md)

## 地図なしで始める

Node.js 24 と pnpm 11 を使う。リポジトリのルートから次を実行する。

```sh
cd sdk
pnpm install --frozen-lockfile
pnpm dev
```

1. [最小構成](http://127.0.0.1:5173/apps/minimal/)を開き、合成道路をクリックして経緯度が出ることを確認する。[コード](../apps/minimal/main.ts)
2. [XR 動作確認](http://127.0.0.1:5173/apps/hello/)で建物121棟を表示する。非対応のボタンは無効になる。地図の枚数を選び「30 秒計測」を押し、完了後にJSONを保存する。枚数を変えると再読込するので先に保存する。[合成データ](../apps/hello/city.ts)・[計測処理](../apps/hello/main.ts)
3. ヘッドセットから開くには[配信・実機試験](xr-validation.md)へ。開発用のポートが異なる場合は端末に表示された番号に置き換える。

上記は地図ダウンロード不要。実際の日本地図は別途 `pnpm data` を実行してから[最小構成の日本版](http://127.0.0.1:5173/apps/minimal/?japan)を開く。地図の準備と出典は[README](../README.md)を参照。

## 自分のアプリに組み込む

ローカル配布用アーカイブを使う例。依存のバージョンは[package.json](../package.json)に合わせる。

```sh
# sdk/ で実行
pnpm build:sdk
pnpm pack
# 利用側のプロジェクトで実行。パスは実際の保存先に合わせる
pnpm add /path/to/amenonu-0.35.0.tgz three@0.188.0 maplibre-gl@5.24.0
pnpm add -D @types/three@0.188.0 @types/webxr@0.5.24
```

HTMLに `<div id="view" style="height:70vh;position:relative"></div><button id="vr" disabled>VR</button><output></output>` を置き、バンドラーで次のTypeScriptを読み込む。最初は背景色だけの地図を作る。

```ts
import { createMapScene, diagnoseXR } from "amenonu/scene";

const caps = await diagnoseXR();
const output = document.querySelector("output")!;
const vr = document.querySelector<HTMLButtonElement>("#vr")!;
if (!caps.webgl2) {
  output.textContent = "WebGL 2 が必要です";
} else {
  const app = await createMapScene({
    container: document.getElementById("view")!,
    source: {
      attribution: "合成例",
      style: { version: 8, sources: {}, layers: [
        { id: "base", type: "background", paint: { "background-color": "#80b9a4" } }
      ] }
    },
    maps: [{ position: [0, 0, 0], center: [139, 35], zoom: 16 }]
  });
  vr.disabled = caps.vr !== "supported";
  vr.onclick = async () => {
    const { error } = await app.tryEnterXR();
    if (error) output.textContent = error.message;
  };
  window.addEventListener("pagehide", () => app.dispose(), { once: true });
}
```

実際のアプリでは画面の破棄時に `app.dispose()` を呼ぶ。ARは `caps.ar` を参照し、ユーザー操作内で `app.tryEnterXR("immersive-ar")` を実行する。現実の机との位置合わせは含まない。

## 次に作るものを選ぶ

|目的|入口|次の操作|
|---|---|---|
|VR・ARの卓上模型|[createMapScene](api.md)|[合成都市](../apps/hello/main.ts)の source、maps、表示位置を置き換える|
|既存のThree.jsに追加|[amenonu/engine](api.md)|ホストのループで engine.update を呼び、入力は bindXRInput、開始は enterImmersive を使う|
|2Dと卓上を切り替える|[createXRMap](guide.md)|setTable(true) の完了後にユーザー操作で enterXR を呼ぶ|
|街を歩く|[createField](field.md)|MapObjectを渡し、歩行面の準備後に diveIn する|
|集計・時系列を表示|[Grid](29-spatial.md)・[Cube](cube.md)|[合成時系列](http://127.0.0.1:5173/apps/cube/)で時刻と高度を切り替える|
|QGISで標高を確認|[QGIS操作手順](../../qgis/USAGE.md)|DEMと背景を指定し「背景・地形だけを表示」で開始する|
