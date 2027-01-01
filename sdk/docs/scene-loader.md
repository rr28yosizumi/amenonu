# QGIS で作った Amenonu Scene を開く

[Scene 草案 1・2](../../spec/scene/README.md) と [QGIS の書き出し手順](../../qgis/SCENE.md) に対応する。小領域の地図をアプリが用意した固定の `MapObject` に載せる。配布物は QGIS のプロジェクトや入力ファイルを含めずに開ける。

## 最初の表示

```ts
import { createMapScene } from "amenonu/scene";
import { loadAmenonuScene } from "amenonu/scene-loader";

const data = await loadAmenonuScene("/maps/hills/scene.json");
const desktop = data.manifest.presets.find((p) => p.mode === "desktop")!;
const app = await createMapScene({
  container: document.getElementById("view")!,
  source: { style: { version: 8, sources: {}, layers: [] } },
  maps: [
    {
      position: [0, 0, 0],
      center: desktop.center,
      zoom: desktop.zoom,
      size: 1,
      pan: false,
      zoomable: false,
    },
  ],
  pointer: false,
});
app.camera.position.set(0, 0.85, 0.85);
app.camera.lookAt(0, 0, 0);
const map = app.maps[0];
const view = await data.mount(map, { preset: desktop.id });
map.setRelief(2); // 地形と地物を同時に更新
console.log(view.credits, data.elevation(data.manifest.origin), data.profiles);

// 画面を閉じるとき
function close() {
  data.dispose();
  app.dispose();
}
```

例は [hills フォルダー](../../spec/scene/examples/hills) を公開ディレクトリの maps/hills に置く。画面には高さのあるコンテナを用意する。別の地図ソースを同時に有効にすると外部通信が発生し得る。オフライン利用時はアプリ本体、ワーカー、Grid・Cube の追加チャンクも事前に配布しておく。

## 入力とエラー処理

- `package` の ZIP は `await loadAmenonuScene(file)` で開く。File、Blob、Uint8Array、ArrayBuffer を渡せる。解凍済みのフォルダーは例のように scene.json の URL を指定するか、JSON 文字列またはバイト列と `{resolve: asset => directory.get(asset.path!)}` を渡す。後者では directory に検査済みの相対パスと Uint8Array を登録し、未登録なら例外を投げる。ファイルシステムから直接読むホストはシンボリックリンクとルート外の実パスを拒否する。
- `hosted` は公開した版ごとの HTTPS URL を渡す。Cookie を送らず、リダイレクトを禁止し、同じディレクトリから資産を取得する。配信先で CORS を設定する。
- `settings` では登録済みのカタログに完全一致する版だけを返す。SDK は資産本体に埋め込まれていない版情報を照合できないため、カタログの運営側は同じ版の内容を差し替えない。
- `signal` に AbortSignal を渡すと読み込みを中止できる。失敗したらエラーを表示し、以前のデータを維持する。次の `mount` が成功すると同じ地図の前の表示を解放する。その後に以前の `data.dispose()` を呼ぶ。
- `validateSceneManifest(object)` は設定単体の構造、参照、位置などを検査する。JSON 重複キーは変換前の文字列またはファイルをローダーに渡して検査する。

```ts
const catalog = new Map<string, Uint8Array>();
// 例として市のカタログに hill の第1版を登録する
catalog.set("city/hill/1", hillBytes);
const settings = await loadAmenonuScene(jsonText, {
  resolve(asset) {
    const key = [asset.catalog, asset.id, asset.revision].join("/");
    const bytes = catalog.get(key);
    if (!bytes) throw Error("未登録の資産 " + key);
    return bytes;
  },
});
```

## 表示、計測、XR

- `mount(map)` は defaultPreset を使う。ホストが対応を宣言する `modes` の既定は desktop のみ、`features` は空。非対応のモードや不足した機能があれば、理由と desktop の候補を返して拒否する。実際に動作確認した機能だけを渡す。XR 開始・水平面の検出・アンカー取得はホストの責任で、ユーザー操作を受けて行う。
- 例の VR 卓上はローカル床座標が使用できるセッションで `await data.mount(map, {preset:"model", modes:["vr-table"], features:["local-floor"]})` とする。卓上の幅は map.scale、方位は map.rotation.y に反映する。親グループでも幅を調整する場合は二重に拡縮しない。実寸は元の map.position が開始点の足元になる。目線は端末とアプリが管理し、カメラの far を地図の大きさに合わせる。
- `view.credits` は表示層の出典、`data.credits` は全出典。通常の地図の出典欄にも追加する。XR ではホストが同じ出典を空間パネルなどにも表示する。`view.dispose()` で表示を解除し、`data.dispose()` で全地図の表示と読み込み済み資産を解放する。
- `data.elevation([経度, 緯度], DEMレイヤーID)` は強調前の標高 m を返す。ID 省略時は最初に読み込んだ地形。DEM なし・範囲外・欠測は null。断面は `profiles[].samples` に地形三角形の境界を追加し、累積距離 distanceM、標高 elevationM、直前からの差 deltaM と勾配 gradePercent を再計算する。gaps は欠測区間数。描画用の欠測頂点は中心標高、中心も欠測なら 0 m で補う。計測には常に元サンプルを使う。
- 表示上限は low / medium / high で地形の片辺 65 / 129 / 513 点、ラベル 32 / 64 / 128 件。GeoJSON は点、線、面と各 Multi 型。地表相対の線は地形に沿わせ、面は頂点から三角形に分割して描く。Grid と Cube の色は指定 domain で分類する。Cube の高度帯は定義の上下端を使う。
- 入力と展開後は各 64 MiB、scene.json は 4 MiB、各コレクションは 256 件まで。単一ディスクの ZIP32（無圧縮・Deflate、コメントなし）、DEM は片辺 4,097 点まで、PNG は片辺 8,192 px かつ合計 32 Mi ピクセルまで。GeoJSON は合計 50 万頂点、断面の追加区間は 20 万まで。PNG の画素デコードは表示準備時に行う。

## 地物の記号とラベル

表示開始時はプリセットの relief が適用され、`map.setRelief(倍率)` で地形、地物、ラベルが追従する。地表からの上乗せ高、統計の柱の高さ、元の計測値は保持する。実寸歩行では倍率 1 を維持する。表示解除時に元の倍率へ戻す。読み込み時の地形解像度とラベル件数にはホストとプリセットの両方の上限を適用する。

草案 1 の基本記号に加え、草案 2 で GeoJSON の [styleFields](../../spec/scene/README.md#草案2の地物記号) を指定すると、公開属性から点の形・角度・大きさ、線幅、輪郭、面の塗り、地物ごとの不透明度を反映する。点と線の幅は地図の横幅 1,024 px を基準とする。通常表示と左右の目で同じ大きさになるように、地図上の三角形に変換して層単位でまとめて描画する。レイヤーごとの不透明度と地物ごとの不透明度を乗算する。

ラベルは両草案の labelField を使い、点の位置、線の中央付近、面の最大三角形の内側に置く。複数部分の地物では最初の部分に一度だけ表示する。複合記号は本体色と縁取りに近似する。ラベル同士の衝突回避や QGIS のフォント・配置式の再現は行わない。極端に細かい形状では角の処理に差が出る。装飾と地形追従を含む描画頂点の上限は合計 200 万。超過時は公開範囲や地物数を減らす。

## 検証

SDK ディレクトリで `pnpm test`。個別には `pnpm exec tsc && node --test tests/scene-loader.test.mjs` を実行する。

[案内図の例](../../spec/scene/examples/symbols) で中抜きの緑の広場、濃紺の縁取りのある黄線、東向きの半透明の三角形、3 種のラベルを確認する。実機の卓上表示では、模型幅 0.8 m のときに遊歩道の黄線が 12.5 mm、両側の縁取りを含めて約 17.2 mm になる。視点を動かし、左右の目で位置と幅が一致し、地形と交差した箇所にちらつきがないか確認する。

1. QGIS の ZIP を [AR サンプル](../apps/ar/) で開く。デスクトップで地図の向き、背景ラベル、地形、地物、統計色、出典を比較する。hills の南端を西から測ると 100、110、120 m、北西隅は欠測。中央付近は約 120 m。強調を変えても断面の標高差は +20 m。
2. 実機では [XR 試験手順](xr-validation.md) と合わせて、hills の model で幅 0.8 m、方位 30°、walk で中央の足元と方位 90°を確認する。追跡できる安全な範囲内で目線と地表の関係を確かめる。
3. AR の desk では幅 0.6 m と固定配置を確認する。QGIS で水平面必須の版も作り、対応端末の机上へ配置する。未対応端末では必須機能の不足を表示して配置を止める。自動で固定配置へ移行しない。
4. 端末の通信を切って同梱版を再度開く。出典と背景を確認し、表示切り替えとセッション終了を繰り返して、古い模型・姿勢・アンカーが残らないことを確認する。
