# 0.2.0 地形・座標変換・MapLibre互換

[操作手順](../README.md) ｜ [実測JSON](benchmarks/baseline-0.2.json) ｜ [旧版の計測値](benchmarks/baseline-0.1.json)

## 高さ基準

[国土交通省の配信仕様](https://docs.plateauview.mlit.go.jp/datasets/terrain/)および[Terrain-RGBのTileJSON](https://tile.plateauview.mlit.go.jp/mapbox/tilejson.json?format=png)を確認。サンプルは heights=ellipsoidal を明示する。PLATEAU | Mapterhorn | 国土地理院。地形データは、測量法に基づく国土地理院長承認（使用）R3JHs 778 を得て使用。

通常表示はMapLibreのraster-dem。卓上表示ではネイティブの地形を一時解除し、同じ配信先からXYZの256角PNGを読み込む。地図の真上からの座標を逆Mercatorで経緯度にし、各頂点を楕円体高からECEF、中心の東・上・南座標へ変換する。平面の縮尺で端の高さを近似することを避け、3D Tilesの姿勢と地形の曲率を共通にした。

- 卓上は64×64セル。端をまたぐ画素の双線形補間、透過画素除外、不要な通信の中止、最大32枚の復号済みタイル保持（高さ配列は最大8 MiB）。幅24 km超で地形を休止し、建物は2.4 km超で休止する。取得不能時は平面へ戻し、PLATEAUは従来の地盤推定を使う。
- サンプルのmaxzoomは背景PMTilesの上限に合わせて14に設定。データの解像度や作成年、道路橋と地盤の違いにより差は残る。独自DEMはmapboxまたはterrariumを指定し、同じ高さ基準のデータを用いる。heightOffsetは卓上と標高照会で加算する定数であり、地域全体のジオイド変換には使用しない。
- 接地は任意。B3DMのバッチIDごとに、最も低い頂点の直下にある描画メッシュの三角形から高さを計算。差が6m以下なら建物全体を同じ距離だけ上下し、解除時に元の座標バッファを復元する。地下構造や高架ではオフを推奨。IDなし、インスタンス、未対応の頂点形式は対象外。接地で他の角や建物の外形の一致は保証されない。

## SDKの使い分け

```ts
sdk.setDEM({...plateauDEM, maxzoom: 14})
await sdk.setTable(true)
await sdk.addTileset({url: plateauURL, composite: true})
await sdk.setGrounding(true)
const h = sdk.queryTerrainElevation(sdk.getCenter())
sdk.setBearing(30)
sdk.setPitch(12)
await sdk.setGrounding(false)
sdk.setDEM(null)
```

setDEMは地形ソースの設定だけを行う。取得は非同期。状態はsdk.table?.metrics.terrainで確認する。未取得時の卓上照会はnull。通常表示ではMapLibreが読み込み中に0を返す場合がある。addTilesetのverticalOffsetは明示的なモデルの上下補正量（m、正が上）。オフラインのテスト地形は tools/dem-fixture.mjs で再生成可能。

mapMethodsに列挙した94操作はSDK直下から呼び出せる。通常画面ではMapLibre GL JS 5.24.0の型、イベント、戻り値を維持する。チェーンで返るMapLibreオブジェクトとsdk.mapはネイティブAPI。卓上の回転と傾きはsdk.setBearing、sdk.setPitch、sdk.jumpToなどで台に適用する。背景は北上、pitch 0のMercatorを維持する。卓上ではネイティブの投影変更、padding、直接の地図カメラ回転、独自のsetTerrainは避ける。projectとunprojectは背景のCSS座標を扱う。DOMコントロールが自動で空間UIになるわけではない。

## 検証方法

pnpm check → pnpm test → pnpm build → pnpm bench。Chromeの一時プロファイル、1280×800、本番ビルド、ローカルPMTiles、外部DEMとPLATEAUの実配信。ブラウザ試験では全94操作の存在に加え、GeoJSONソース、レイヤー、フィルター、描画属性、地物状態、座標往復、カメラ、通常地形への復帰を確認。全引数の互換性を網羅した試験ではない。

東京駅の高さを通常表示と卓上で比較する。接地の差は表示中のメッシュから抽出した建物の最低頂点と、その位置での地形三角形との絶対鉛直差。モデル自体の精度を測った値ではない。都市を大阪へ切り替え、富士山へジャンプし、広域での解放、外部通信なしでの合成DEM、連続10回の初期化と破棄を検証する。

性能は接地を有効にして12秒間のパン・ズームを3回連続で実行。fpsとフレーム間隔p95は試行全体、lastWindowは直近240フレーム。CPU/GPUはThree.js側だけで、MapLibre、合成処理、HMDの負荷を含まない。初版と同じ端末でも通信やキャッシュ、表示地域によって差が生じる。VRの72Hz、20分間の熱負荷、全域の整備状況は未判定。

## 検証結果　2026-12-31 JST

Chrome 159.0.8154.113。単体テスト16件、型検査、本番ビルド、ブラウザ統合試験、SDK 0.2.0の別環境へのインストール・型検査・ESM読み込みが成功。

| 試行 | 連続操作 fps | フレーム間隔 p95 | Three CPU p95 | Three GPU p95 |
|---|---:|---:|---:|---:|
| 1 | 60.0 | 16.7 ms | 4.4 ms | 1.19 ms |
| 2 | 60.0 | 16.7 ms | 4.0 ms | 0.94 ms |
| 3 | 60.0 | 16.7 ms | 3.9 ms | 0.84 ms |

東京駅中心の楕円体高は通常・卓上とも約40.3 m。東京駅周辺51件の描画面との高さ差は補正前の中央値0.270 m、p95 4.349 m、補正時のp95は0.001 m未満。最低頂点をその場所の地形面に移動させた結果を同じ面で検算した値。独立した実測点との比較ではない。大阪の建物とDEM、富士山の地形、全国表示での解放も確認。地図データの一部でGeometry exceeds allowed extent警告が残る。計測中にページ例外は記録されなかった。

[富士山の描画例](fuji.jpg) ｜ [東京駅周辺](terrain-city.jpg)
