# 3　ソフトウェア設計

[目次](../README.md) ｜ [受入条件](02-requirements.md)

## 境界と所有権

TypeScript strict、ESMのモジュール構成。初期は単一リポジトリ、単一バージョン。SDKのサブパスから必要なアダプターを遅延ロードする。coreはDOM、Three.js、MapLibreの型を公開しない。

```mermaid
flowchart TD
  App[Explorer / 利用アプリ] --> SDK[公開API・構成]
  SDK --> Core[core 状態・操作・イベント]
  Input[PC / XR入力] --> Core
  Core --> Geo[geo 座標・縮尺]
  Core --> Ports[描画・配信・計測インターフェース]
  Base[MapLibre + PMTiles] -.実装.-> Ports
  Tiles[3D Tiles + PLATEAU] -.実装.-> Ports
  XR[Three.js + WebXR] -.実装.-> Ports
  Base -->|画像・範囲・世代| XR
  Tiles -->|局所座標の建物| XR
  Budget[stream 取得予算・中止] --> Tiles
```

| src配下 | 責務・境界 | 単独で試験する契約 |
|---|---|---|
| core、geo | ViewState、選択、コマンド、座標計算、変更差分 | 同じ入力列から同じ状態。座標往復と原点変更 |
| basemap | MapLibreの生成・破棄、スタイル診断、PMTilesプロトコルを同一インスタンス内で参照カウント | 画像と地理範囲、CSSサイズ、世代番号を同時に返す |
| catalog、stream | 全国索引の正規化、利用可否、領域選択、要求の重複排除、予算 | 偽時計、失敗応答、世代切替で決定的に再現 |
| tiles | 3d-tiles-rendererの公開API、カメラ登録、属性・形式差の吸収 | モデルと出典を一緒に登録・解放 |
| scene、xr | WebGLRenderer、台、建物、UI、XRSession、入力変換 | セッションごとに唯一の描画ループ。再入場時に二重登録しない |
| sdk、diagnostics | 構成、能力判定、イベント集約、ログ | アプリが生成したrendererを破棄しない。計測を無効化可能 |

SDKがrendererを生成する簡易モードと、既存Three.jsシーンに組み込む外部所有モードを分ける。後者ではホストがframe更新とrenderを各1回呼ぶ。threeは同一版を共有し、モジュール境界の循環参照をCIで拒否する。

## 公開API案

```ts
const map = await createXRMap({
  container, style, sources: { japan: { type: "pmtiles", url: archiveURL } },
  center: [139.7671, 35.6812], zoom: 16, mode: "tabletop",
  policy: approvedAssets
})
map.on("select", hit => showDetails(hit))
map.on("error", report)
await map.addTileset({ id: "city", provider: plateau({ indexURL }) })
enterButton.onclick = () => map.enterXR("immersive-vr").catch(report)
homeButton.onclick = () => map.fitBounds(homeBounds)
closeButton.onclick = () => map.destroy()
```

ここでstyleはjapanを参照するスタイル。設定の同名sourceをPMTilesプロトコルに解決し、型の衝突は起動前に報告する。addTilesetは索引準備まで待つ。個別タイルは非同期。通常のtilesetはproviderの代わりにurlを指定。状態取得は読み取り専用、変更操作は検証後に一括反映。

```ts
type LngLat = readonly [longitude: number, latitude: number]
type Hit = {kind: "map" | "building" | "marker", source: string,
  id?: string | number, at: LngLat, properties: Record<string, unknown>,
  revision: number}
interface BaseFrame {
  revision: number
  mercatorBounds: readonly [west: number, south: number, east: number, north: number]
  cssSize: readonly [number, number]
  release(): void
}
interface Catalog {
  find(bounds: GeoBounds, signal: AbortSignal): Promise<readonly Region[]>
}
interface ScenePort {
  commit(frame: BaseFrame, view: ViewState): void
  pick(ray: Ray): Hit | undefined
  dispose(): void
}
```

契約の抜粋。画像ハンドルはブラウザ側でBaseFrameを拡張する。enterXR、exitXR、setStyle、destroyはPromise。destroyは冪等。ready、move、moveend、select、coveragechange、qualitychange、errorを購読可能にし、解除関数を返す。エラーはcode、source、retryable、revisionを持つ。例として RANGE_UNSUPPORTED、STYLE_UNSUPPORTED、NO_COVERAGE、XR_DENIED、HEIGHT_UNKNOWN、CONTEXT_LOST を区別する。

## 描画と座標の決定

1. 画面地図ではMapLibreのDOMをそのまま使う。卓上移行時に同じ地図を固定寸法の描画領域に置き、北上・pitch 0・Mercatorにする。DOMのマーカーや出典は画像に含まれないため空間UIで再生成する。
2. MapLibreの[既定設定](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapOptions/)はpreserveDrawingBufferがfalse。render通知内で同期的に作業用Canvasへコピーする案と、保持を有効化して直接転送する案を比較する。別コンテキスト間でGLテクスチャを直接共有できる前提は置かない。XR中にwindow側の描画が止まる端末は技術検証で検出する。
3. 画像は余白25%を含め1024角から開始。変化時最大10 Hz転送、静止後に高精細化。頭部移動では台を再描画するだけ。操作中は旧画像をUV変換し、次の画像と範囲をフレーム境界で同時交換する。1024角RGBA8で1回4 MiB、毎秒10回で40 MiB相当。転送時間は別途測る。
4. 地理座標は経度・緯度を度、高さを楕円体高mで保持。ECEFを倍精度で計算し、基準点との差を東北上の局所座標へ回転。Three.jsの軸は東、上、南。3D Tilesの親子transform、RTC、glTF軸補正はアダプターで一度だけ適用。regionの角度はラジアン。標高はデータの鉛直基準を確認して変換する。
5. 卓上の幾何は地理グリッドを局所座標へ投影し、各頂点のMercator座標からUVを計算。格子密度は補間誤差を測って増やす。中心付近のm/CSS pxは 2π×6378137×cos(緯度)/(512×2^zoom) を目安とし、四隅の位置は実際の逆投影で求める。台の実幅÷地上幅を建物にも適用する。
6. 全国俯瞰では平面を使い建物を休止。半径1 km以内で立体へ移行し1.2 km超で解除。局所中心が500 m動いたら原点を更新し、台・選択・建物を同時変換。初期は局所平坦面に建物ごとの確認済み地盤高を合わせる。地盤情報がない場合は基準面の不確かさを表示し、傾斜地で許容差を超えれば背景に戻す。P1でDEMに統合する。
7. 選択はUI→手前の建物→地図面の順。地図面の交点UVから表示中の経緯度を復元する。MapLibreの描画世代が一致した場合だけCSS座標で照会し、不一致時は次の描画後に再投影して再確認。安定IDは提供元・版・地物IDで構成し、IDなしではタイルを越えて選択を引き継がない。

## 全国ストリーミング

- ルート取得後、検証済みの地域境界と外部URLをメモリに展開。448件規模では視点変更時の線形走査から開始。任意の3D Tilesは通常のルート探索に任せ、PLATEAU用の平坦化は既知の単位変換不要な外部参照構造に限定。未知の階層は親の変換・refineを保持する。
- 台の表示領域と左右眼の視錐台の和集合、移動方向の余白で候補を決める。両眼カメラと各viewportを同じ探索器に登録。SSEは各眼の幾何誤差×画面高÷(2×距離×tan(縦画角/2))の大きい方を目安にする。距離と誤差の単位を合わせる。PLATEAUの建物LODとタイルの画面誤差は別々に選ぶ。
- 可視粗形状、可視詳細、先読みの順。初期値は3D通信合計6、解析2、GPU投入2 MiB/フレーム相当、SSE 8 px。分割不能な大きなモデルは単独投入し計測。レンダラーのキューとLRUを共有し二重取得を防ぐ。MapLibre内部の要求は別計測し、総負荷に応じて3D側を絞る。
- REPLACEは必要な子の準備まで親を保持。ADDは親を残す。地域外へ出た後は短い猶予を置き、未使用分から解放。遠距離移動は世代を更新して要求を中止し、遅着結果を破棄。遠方の古い画像は移動元として明示し、移動先の準備後に交換する。
- 2秒窓で欠落超過が続けば先読み停止、SSEを16、32へ緩和、地図更新を5 Hzへ、最後に3D休止。10秒安定後に一段ずつ戻す。3D休止中はフル機能の性能合格に算入しない。
- 429はRetry-Afterを尊重し、通信断・5xxは遅延を増やし最大2回再試行。未整備と通信断を別状態にする。キャッシュキーは版・URL・ETag・範囲。永続化は許諾がある場合だけ。公開配信はHTTPS許可リスト、子参照・リダイレクト・展開上限・循環参照を検査。属性はテキストとして描画し、位置と手の軌跡を既定で送信しない。

## ライフサイクル

準備中 → 通常表示 ⇄ XR開始中 → XR表示 → 通常表示。開始失敗は通常表示へ戻る。入力消失時はジェスチャーを解除。コンテキスト喪失時は投入を停止し、復元後に最後の確定状態から再生成。終了時はループ解除、要求中止、イベント解除、所有GPU資源・Worker・地図の解放を順に行う。
