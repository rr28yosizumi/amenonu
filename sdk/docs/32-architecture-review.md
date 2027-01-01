# 設計・保守性・公開APIのレビューと修正指示

対象: `amenonu` 0.21.0。2026-12-31時点の作業ツリー（基点 `5001d51` ＋ 未コミットの変更）。行番号はこの時点のもの。ずれていたら、併記した関数名で探す。

当時の判断は1章と7章、修正の経緯は2〜5章にまとめた。

## 1. 結論

**部品の設計は良い。全面的な書き直しは不要。** 問題は部品の間の境界にある。次の4点を直せば「軽量・高機能・簡単」に近づく。

| 目標 | 現状 | 主な障害 |
|---|---|---|
| 保守性 | 要改善 | 実行系が2つ並び、同種の処理が重複する。UI・コア間に逆向きの依存と循環がある |
| 軽量 | 要改善 | 入口が1つだけで、使わない機能もバンドルに入る |
| 高機能 | 良好 | 機能はそろっているが、2つの実行系に分かれ、同時に使えない組み合わせがある |
| 簡単さ・再利用性 | 要改善 | 入力・XR開始・更新ループをアプリが自作する必要がある。名前、イベント、エラーが不統一 |

加えて、直すべき不具合が10件ある（3.1）。うち5件は再現済みで、2件は両手操作やトリガーとグリップの同時操作で起きる。

### 維持するもの

変更時に壊さないこと。

- `RasterPool`: 画像の共有、優先度、WebGLコンテキスト数の制限（`src/raster.ts`）
- `Regions` と `ResourceCache`: 複数地図でのタイル・DEM共有
- ホストの `scene`、`renderer`、描画ループをSDKが奪わない `createXRMapEngine` の方針
- `Collection` の一括更新とリビジョン検査、GeoJSON読み込みの原子的な差し替え
- `on()` が解除関数を返す形、`dispose()` による明示的な解放
- 実測値を版ごとに残す運用

## 2. 当時の作業ルール

1. **着手前に基準コミットを作る。** 作業ツリーに未コミットの変更が多数ある（`git status --short` で141件）。利用者がコミットするまで、既存の変更を破棄・整形・巻き戻ししない。
2. 1タスク＝1コミット（またはPR）。5章の順に進め、タスク外の整形や改名を混ぜない。
3. 不具合の修正は、先に失敗するテストを追加し、修正後に通ることを確認する。
4. 公開APIは追加と `@deprecated` で移行する。この計画の中で既存の公開名を削除しない。
5. 単体テストは `../dist/*.js` を直接importしている。ファイルを移すときは、元の場所に再エクスポートだけのファイルを残す。
6. `docs/` の過去の記録と `docs/benchmarks/` は書き換えない。
7. 描画結果や性能に関わる変更は、該当するブラウザー試験も実行する。実行できなければ「未実施」と報告する。

全タスク共通の確認:

```sh
pnpm check
pnpm test
pnpm build:sdk
pnpm exec vite build
```

レビュー時点の基準: 型検査は成功、単体テストは109件すべて成功。

## 3. 指摘事項

確認方法の表記: **再現** = 小さなスクリプトで実際に発生、**測定** = ビルド結果などを計測、**コード** = コードを読んで確認（実行はしていない）。

### 3.1 不具合

| ID | 内容 | 場所 | 確認 | タスク |
|---|---|---|---|---|
| B1 | 両手で順に同じ地図をつかみ、つかんだ順に離すと、地図がコントローラーに付いたままになる。2つ目のcaptureが、元の親として1つ目のコントローラーを保存するため | `inputs.ts:214-217, 284, 335-338` | 再現 | T1 |
| B2 | グリップ中にトリガーを引くと、つかんだ地図が離れる。両ボタンが1つのcaptureを共有するため | `inputs.ts:188-189, 318-339` | 再現 | T1 |
| B3 | `addTileset` を続けて呼ぶと、古い呼び出しが後から完了し、新しいタイルセットの `verticalOffset` を上書きする | `index.ts:332-335`、`city.ts:192` | 再現（`City` と同じ手順で） | T2 |
| B4 | タイルセットを開くとLODモードが `auto` に戻る。`setLODMode` の指定が失われる | `city.ts:139-140, 497` | 再現 | T2 |
| B5 | LODのしきい値が不正だと、検証前に既存のタイルセットが消える | `city.ts:139-140` | 再現 | T2 |
| B6 | エンジン側では、地図のタイル・スタイル・フォントの取得失敗が `onError` に届かない。最長15秒後に原因不明の `Raster timeout` になるか、欠けたまま表示される | `raster.ts:287-320, 355` | コード | T3 |
| B7 | スタイル切り替え時にHTTPステータスを検査しない | `raster.ts:326` | コード | T3 |
| B8 | 初回描画に失敗すると、後で成功しても `MapObject.ready` は失敗のまま。再試行手段もない | `engine.ts:128-131, 397, 405-408` | コード | T4 |
| B9 | `attachUI(options)` は2回目以降の `options` を黙って無視する。`createGeoLayer` が先に暗黙でUIを作るため、呼ぶ順序で結果が変わる | `engine.ts:608-611, 666-668` | コード | T5 |
| B10 | エンジン側では `source.attribution` とDEMの出典を受け取っても、表示もせず取得手段もない。出典表示が必要なデータで利用条件を満たせないおそれがある | `engine.ts:86`、`raster.ts:302`、`apps/explorer/multi.ts:77-79` | コード | T6 |

不具合に準ずるもの:

- **B11** `sdk.jumpTo()` などは素のMapLibre `map` を返す。続けて `.setBearing()` を呼ぶと、卓上用の向き制御を通らない（`index.ts:187-223`、コード）。→ T10
- **B12** `createXRMap.setDEM` は入力を検証するが、`MapObject.setDEM` は検証しない。`setLODMode` はどちらも検証しない（`index.ts:243-257`、`engine.ts:269-276`、コード）。→ T4
- **B13** Worker経由のGeoJSONエラーは `String(error)` で包み直され、同期版の `BAD_GEOJSON` が `Error: BAD_GEOJSON` になる（`geo-worker.ts:34`、`load-snapshot.ts:39`、コード）。→ T4

### 3.2 実機で確かめるべき最大のリスク

**R1: 没入中に地図の更新が止まる可能性がある。** 非表示のMapLibreは `window.requestAnimationFrame` で動く。フェード処理も同じ（`opacity.ts:61, 65`）。没入セッション中に `window` 側のrAFを止める端末では、地図の更新がタイムアウトし、フェードも進まない。

依存は通常の再描画だけではない。MapLibreはスタイルのJSONとTileJSONの読み込みでもrAFを待つ（`maplibre-gl/src/style/style.ts:458`、`source/load_tilejson.ts:32`）。そのため、`map.redraw()` を毎フレーム呼ぶだけでは、スタイル変更や新しい描画枠の起動は救えない。

コード上の依存は確認済み。端末での発生有無は未確認。→ T11

### 3.3 構成

**A1: 実行系が2つある。** `createXRMap`（`Table`）と `createXRMapEngine`（`MapObject`）が、選択、合成、XR入力、LOD調整、DEM、接地を別々に持つ。

| 機能 | `createXRMap` | `createXRMapEngine` |
|---|:-:|:-:|
| MapLibre API、通常の2D表示 | ○ | – |
| 両手での拡縮・回転 | ○ | – |
| 動的解像度 | ○ | – |
| XRセッション開始 | ○ | – |
| 複数地図、既存シーンへの組み込み | – | ○ |
| 地図UI、GeoJSON、グリッド | – | ○ |
| レイヤー分解、地図の比較 | – | ○ |

利用者は入口を選んだ時点で機能の半分を失う。開発側は同種の修正を2回行うことになる。`City` にも単独動作と共有動作の2経路があり、タイル設定が重複する（`city.ts:239-300`、`regions.ts`）。

**A2: 依存の向きが逆転し、循環している（測定）。**

- 循環: `engine → raster → index → engine`、`engine ⇄ inputs`。`dist/inputs.js` を最初に読み込むと `Cannot access 'Inputs' before initialization` で失敗する。
- コアから `ui/` への実行時の依存: `crs`、`engine`、`geo-input`、`geo-layer`、`geo-tiles`、`grid`、`grid-analysis`、`grid-stack`、`spatial`。座標検査や地物の正規化がUIのフォルダーにあるため。
- [設計書](03-design.md)は「循環参照をCIで拒否する」としているが、検査はない。

**A3: 内部の状態が公開されている。** `MapObject` の `city`、`surface`、`board`、`land`、`priority`、`tick`、`emit` や、`MapEngine` の `pool`、`regions`、`dem` が型定義に出る。利用者が依存すると、内部の改修がすべて破壊的変更になる。`LayerStack` も `MapObject` 全体を受け取り、内部を直接操作する。

**A4: スタイル内のPMTiles URLの書き換えが3か所にあり、条件が異なる。** `index.ts:50-61`、`index.ts:224-237`、`raster.ts:324-335`。

**A5: `Table` に製品UIが固定されている。** 日本語の操作パネル、HOME/EXIT、配色、照明、カメラ、PLATEAUの出典がライブラリ内にある（`table.ts:163-256, 272-317, 681-688`）。差し替えも多言語化もできない。日本語の文言は `ui/view.ts:41, 193, 219`、`grid-analysis.ts:88` にもある。

**A6: 汎用の型にグリッド専用の項目が混ざる。** `Polygon.statistic`、`LayerStyle.grid`（`ui/types.ts:130-136`）。

**A7: 毎フレームの一時オブジェクト生成。** `engine.update` が視点・地図ごとに `Frustum`、`Matrix4`、`Sphere`、`Vector3` を作る（`engine.ts:724-748`）。`fade()` は全建物メッシュを走査する（`:254-267`）。影響は未測定なので、測ってから直す。

**A8: 定数の重複。** 台の寸法 `0.7`・`1.4` が `area`、`surface`、`inputs`、`engine`、`city`、`layer-stack` に散在する。テクスチャ予算の既定値も `engine.ts:624` と `layer-stack.ts:277` の2か所にある。

### 3.4 公開API

| ID | 課題 | 利用者への影響 |
|---|---|---|
| P1 | イベントが3方式。`sdk.events`（型なし）、`map.on`、`UIMap.on` | 型補完が効かず、解除方法も異なる |
| P2 | 同じ操作の名前が違う。`setMapOpacity`/`setOpacity`、`setMapShape`/`setShape`、`addTileset`/`setTileset`、`destroy`/`dispose` | 入口を替えると書き直しになる。`addTileset` は追加ではなく置換でもある |
| P3 | エラーが `"Disposed"`、`"DISPOSED"`、`RangeError("shape")`、`"BAD_*"` と不統一 | 原因別の処理を書けない |
| P4 | ポインター、ホイール、`bindXR`、XR開始、更新ループ、サイズ変更をアプリが書く（例: `apps/explorer/multi.ts:428-502, 555-570`） | 「簡単に使える」に最も反する |
| P5 | `pan`、`grab`、`select`、`zoomable` の変更は `map.settings` の直接書き換え。スティックの割り当てとしきい値は固定 | 左利き対応や独自操作ができない |
| P6 | `createGeoLayer` の第3引数がアダプターまたはオプション。独自アダプターにはオプションを渡せず、非同期版はGeoJSONだけ | 拡張すると機能が減る |
| P7 | サンプルがSDK内部を直接importする（`multi.ts:19-20`） | 公開APIだけでは足りないことを示す |

### 3.5 配布・CI・文書

**K1: `three` と `maplibre-gl` が通常の依存になっている。** ホストのThree.jsオブジェクトを受け渡し、`instanceof` でも判定するため、アプリ側と別のコピーが入ると壊れる。また、手順書どおりアプリから `maplibre-gl` のCSSを読むには、アプリ自身の依存である必要がある（pnpmの厳格な配置の場合）。

**K2: 入口が `"."` だけ（測定）。** 公開関数を1つだけimportしてViteでビルドした結果:

| importした関数 | 最初に読むJS | gzip | 遅延読み込み分（gzip） |
|---|---:|---:|---:|
| `createXRMap` | 1,364 KB | 382 KB | 194 KB |
| `createXRMapEngine` | 1,427 KB | 408 KB | 234 KB |
| `MapTimeline` のみ | 1,348 KB | 376 KB | なし |

時刻計算だけの `MapTimeline` でも376 KBになる。`createXRMap` の結果にも、使っていない `h3-js` と `proj4` が入る。圧縮前の内訳は `maplibre-gl` 約1,363 KB、`h3-js` 約384 KB、`proj4` と関連部品 約230 KB（最終圧縮前の値なので、表の値とは足し合わせられない）。

**K3:** `public/draco` を配布するが `exports` にない。既定の `./draco/` はページのURL基準なので、下層のURLを持つアプリでは404になりうる。

**K4:** CIに、ブラウザーでの起動確認、配布物の利用確認（`tools/consumer.sh`）、循環検査、整形検査、サイズ検査がない。

**K5:** 文書が版ごとの記録中心で、現在の構成図、APIリファレンス、変更履歴がない。

## 4. 目標とする構成

### 4.1 依存規則

```text
foundation  エラー、定数、座標、数値検査          依存なし
   ↑
geo         地物型、正規化、CRS、GeoJSON、検索    foundation
   ↑
render      画像、DEM、建物、合成                 foundation, geo
   ↑
engine      MapEngine、MapObject、入力の仲介      render以下
   ↑
ui / grid / compare / layers                      engineの公開部分とgeo
   ↑
scene / tabletop  すぐ使える構成、XR開始           すべて
   ↑
index       再エクスポートだけ                    すべて
```

- 下の層から上の層を、型も含めてimportしない。必要なら下の層にインターフェースを置く。
- `index.ts` をSDK内部からimportしない。
- フォルダーの一括移動はしない。T7で必要な部品だけ動かし、残りは触る機会に移す。

### 4.2 公開の入口

| 入口 | 内容 |
|---|---|
| `amenonu` | 既存の公開APIすべて（互換用） |
| `amenonu/engine` | 複数地図のエンジン。UI、GeoJSON、グリッドを含まない |
| `amenonu/scene` | `createMapScene`。最短で始める構成 |
| `amenonu/ui` | `attachMapUI` |
| `amenonu/geo` | GeoJSON、CRS、`createGeoLayer` |
| `amenonu/grid` | グリッド、分析、`GridStack` |
| `amenonu/timeline` | `MapTimeline`、`Trajectory` |
| `amenonu/draco/*` | デコーダーのファイル |

### 4.3 最短の利用例

T9の完成条件とする。

```ts
import { createMapScene } from 'amenonu/scene'

const scene = await createMapScene({
  container,
  source: { style: './style.json', archive: './japan.pmtiles' },
  maps: [{ center: [139.7671, 35.6812], zoom: 16, position: [0, 0, 0] }]
})
scene.maps[0].on('select', hit => console.log(hit.lngLat))
vrButton.onclick = () => scene.enterXR('immersive-vr')
// 終了時: scene.dispose()
```

## 5. 修正タスク

優先度: **P0** 不具合、**P1** 構造とAPIの土台、**P2** 改善。

| 順 | タスク | 優先度 | 前提 |
|---|---|---|---|
| T1 | つかむ操作とボタンの修正 | P0 | – |
| T2 | タイルセット切り替えの修正 | P0 | – |
| T3 | スタイル解決の統一とエラー通知 | P0 | – |
| T4 | エラー型、入力検証、`ready` | P0 | T2、T3 |
| T5 | UI接続と破棄の修正 | P0 | T4 |
| T6 | 出典の取得API | P0 | T3 |
| T7 | 依存の逆転・循環の解消とCI検査 | P1 | T1–T6 |
| T8 | 入口の分割とpeer dependency | P1 | T7 |
| T9 | `createMapScene` と入力ヘルパー | P1 | T1、T7、T8 |
| T10 | 名前・イベント・内部状態の整理 | P1 | T4、T7 |
| T11 | 没入中の描画更新 | P0（確認）/ P1（対応） | 実機。確認はいつでも可 |
| T12 | 2つの実行系の統合 | P2 | T9–T11 |
| T13 | CI・文書・定数・割り当ての整理 | P2 | T8 |

### T1 つかむ操作とボタンの修正（B1、B2）

**対象:** `src/inputs.ts`、新規 `tests/inputs.test.mjs`

**仕様**

- 元の親は、地図ごとに最初の1回だけ記録する。
- 後からつかんだ手に地図を移す。その手を離したら、まだつかんでいる直近の手へ戻す。全員が離したら元の親へ戻す。
- 地図を持っていない手を離しても、地図は動かない。
- つかんでいる手のトリガーは無視する。`selectend` はつかむ操作を終わらせず、`squeezeend` は選択操作を終わらせない。
- 選択中にグリップを握ったら、選択を取り消してつかむ。

**手順**

1. `Capture.grab?: T.Object3D` を `mode: "select" | "grab"` に替える。
2. 地図ごとの状態を追加する。

   ```ts
   type Grab = {
     parent: T.Object3D;
     holders: Map<unknown, T.Object3D | undefined>; // 値はXRコントローラー。通常のポインターはundefined
   };
   private grabs = new Map<MapObject, Grab>();
   ```

3. `pointerUp` のつかむ側の処理を `releaseGrab(id, map)` にまとめる。`holders` から外し、残りがあれば最後の `Object3D` に、なければ `parent` に `attach` して `grabs` から消す。
4. `bindXR` の `selectend` と `squeezeend` を別の関数にし、現在の `mode` が一致するときだけ `pointerUp` する。
5. `start` の先頭で、`mode === "grab"` なら戻る。

**変更しないもの:** `pointerDown(id, ray, grab?)` の公開シグネチャ、`settings.grab === false` の動作、UIへの通知順。

**テスト**（`EventDispatcher` を持つ `THREE.Group` をコントローラーの代わりにし、`raycast` を差し替える。T7までは `dist/engine.js` を先にimportする）

- c1→c2の順につかみ、c1→c2の順に離す。親は `c1, c2, c2, scene`
- 同じくc2→c1の順に離す。親は `c1, c2, c1, scene`
- グリップ中の `selectstart`・`selectend` で親が変わらない
- つかんでいる間の `disconnected`、`detach(map)` で元の親に戻る
- `grab: false` の地図は動かない

### T2 タイルセット切り替えの修正（B3〜B5）

**対象:** `src/city.ts`、`src/lod.ts`、`src/index.ts`、`src/engine.ts`、`tests/lod.test.mjs`

**仕様**

- 不正なオプションは、現在のタイルセットを消す前に拒否する。
- 新しい呼び出しに置き換えられた `open` は `AbortError` で失敗する。
- LODモードは `lod.mode` の指定 → `setLODMode` の指定 → `auto` の順に決める。`near`・`far` はタイルセットごと。

**手順**

1. `City.open` で `new LODPolicy(...)` と `new URL(...)` を `clear()` より前に作る。
2. `City` に `preferredMode?: LODMode` と `setMode(mode)` を追加する。`setMode` は値を検証する。`clear()` で `preferredMode` を消さない。
3. `city.ts:192` の `return` と、`catch` で古い世代の失敗を無視する箇所を、どちらも `throw new DOMException("Superseded", "AbortError")` に替える。
4. `City.open` に `verticalOffset` を渡し、世代の確認後に内部で設定する。`index.ts:334` の後書きを削除する。
5. `index.ts` と `engine.ts` の `policy.mode = mode` を `setMode` に替える。
6. `MapObject` のコンストラクターで `setTileset(...).catch` が `AbortError` を `onError` に送らないようにする。`apps/` の呼び出し側も同様に扱う。
7. `Tiles` 型に `verticalOffset?: number` を加え、エンジン側でも使えるようにする。
8. 破棄済みの `MapObject.setTileset` は `Disposed` で失敗させる。

**テスト**

- `fetch` を手動で完了させ、a→bの順に開いてb→aの順に完了させる。bの `offset` が残り、aは `AbortError`
- `setMode("lod2")` の後、`open` しても `clear` しても `lod2`
- `near: -1` で失敗しても、前の `url` が残る

**互換性:** 置き換えられた `addTileset`・`setTileset` は、これまで成功扱いだった。変更履歴に書く。

### T3 スタイル解決の統一とエラー通知（B6、B7、A4）

**対象:** 新規 `src/style.ts`、`src/index.ts`、`src/raster.ts`、新規 `tests/style.test.mjs`

**手順**

1. 次の関数を作り、3か所の処理を置き換える。

   ```ts
   export async function resolveStyle(
     style: string | StyleSpecification,
     source: { archive?: string; source?: string },
     signal?: AbortSignal,
   ): Promise<string | StyleSpecification>;
   export function rewriteArchive(
     style: StyleSpecification,
     source: { archive: string; source?: string },
     missing: "throw" | "ignore",
   ): StyleSpecification; // 複製を返す。入力は変更しない
   ```

   - `archive` がなければ入力をそのまま返す。
   - 文字列なら取得し、`!r.ok` を `Style HTTP <status>` で拒否する。
   - 初期化時と `RasterLane` は `"throw"`、`api.setStyle` は `"ignore"` を使う。
2. `api.setStyle` は同期関数のまま保つ。`pmtiles://./` で始まるときだけ書き換える現在の条件も残す（利用者が別のアーカイブを指定できるため）。
3. `RasterLane` に `report` を渡し、`sdk.events` の `error` を購読する。`RasterPool` のコンストラクターでは末尾の省略可能な引数にし、`MapEngine` から `this.report` を渡す。
4. タイル1枚の失敗で描画全体を失敗にしない。1回の描画につき、同じメッセージの通知は1回にまとめる。
5. タイムアウト時は、直近のエラーを `cause` に入れる。

`MapEngine` では `this.report` の代入が `RasterPool` の生成より後にある（`engine.ts:622-628`）。**代入を先に移す。**

**テスト:** 404の拒否、入力が変更されないこと、`source` 不在時の2通りの動作、相対URLの解決。エラー通知は `tests/multi.mjs` に、存在しないタイルURLで `onError` が呼ばれる確認を追加する。

### T4 エラー型、入力検証、`ready`（B8、B12、B13、P3）

**対象:** 新規 `src/errors.ts`、`src/dem.ts`、`src/lod.ts`、`src/area.ts`、`src/index.ts`、`src/engine.ts`、`src/geo-worker.ts`、`src/load-snapshot.ts`、`src/ui/coordinates.ts`

**手順**

1. エラー型を追加し、`index.ts` から公開する。

   ```ts
   export class AmenonuError extends Error {
     readonly name = "AmenonuError";
     constructor(
       readonly code: string,
       message: string = code,
       options?: ErrorOptions,
     ) { super(message, options); }
   }
   export function isAmenonuError(e: unknown): e is AmenonuError;
   ```

2. `requireUI` は `AmenonuError` を投げるようにする。`message` は現在の文字列のまま変えない（テストと利用者の互換性のため）。
3. 破棄後の操作は `code: "DISPOSED"` にそろえる。`message` は各所の現在の値を保つ。
4. `RangeError`・`TypeError` は今の型のまま残す。型の変更は次のメジャー版で行う。
5. `validateDEM`（`dem.ts`）、`validateLODMode`（`lod.ts`）、`validateShape`（`area.ts`）を作り、両方の入口から使う。`MapObject` ではリソースを作る前に検証する。
6. Workerからは `{ code, message }` を送り、受信側で `AmenonuError` に戻す。
7. `ready` は「最初に表示できたとき成功、破棄されたら `AbortError`」とする。途中の描画失敗では拒否せず、`onError` で通知する。
8. `MapObject.retry()` を追加し、現在の表示要求を再投入する。
9. 失敗を待たずに知るため、`readonly status: "loading" | "ready" | "error"` と `readonly error?: unknown` を追加する。

**互換性:** 初回の失敗で `ready` が拒否されることに頼るコードは待ち続ける。変更履歴に書き、`apps/` で `ready` を待つ箇所を確認する。

**テスト:** 失敗→`retry()`→成功で `ready` が成功する。破棄で `AbortError`。不正なDEMを両方の入口が拒否する。同期版とWorker版の `code` が一致する。

### T5 UI接続と破棄の修正（B9）

**対象:** `src/engine.ts`、`src/grid-stack.ts`、`tests/ui.test.mjs`

**手順**

1. `attachUI(options)` は、UIが接続済みで `options` が渡されたら `AmenonuError("UI_ALREADY_ATTACHED")` を投げる。引数なしなら既存のUIを返す。
2. `EngineOptions` に `ui?: UIOptions` を加え、暗黙に作るときはこれを使う。こうすると呼び出し順に左右されない。
3. `MapEngine.dispose()` の先頭に `if (this.closed) return;` を置く。
4. 使用箇所を確認する: `attachUI(` と `attachMapUI(` を `src apps tests docs` から検索する。

**テスト:** `createGeoLayer` の後に `attachUI({icons})` を呼ぶとエラー。`EngineOptions.ui` のアイコンが暗黙の接続でも使われる。`dispose()` を2回呼んでも例外が出ない。

### T6 出典の取得API（B10）

**対象:** 新規 `src/attribution.ts`、`src/engine.ts`、`src/raster.ts`、`apps/explorer/multi.ts`、`tests/`

```ts
export type Attribution = {
  kind: "basemap" | "terrain" | "buildings";
  text: string; // HTMLを含まない
  url?: string;
};
// MapEngine
getAttributions(): readonly Attribution[];
onAttributionChange(cb: (items: readonly Attribution[]) => void): () => void;
```

**手順**

1. `source.attribution`、描画枠のMapLibreソースの `attribution`、`DEMSource.attribution`、タイルセットの出典を集め、`kind + text` で重複を除く。
2. `Tiles` に `attribution?: string` を加える。`plateauURL` のときは既定で国土交通省 PLATEAUの出典を入れる。
3. MapLibreやTileJSONの出典はHTMLを含みうる。`DOMParser` で解析し、テキストと `https:` のリンクだけを取り出す。`innerHTML` に入れない。
4. 表示中の地図が使うものだけを返す。DEM、スタイル、タイルセットの変更時、地図の追加・破棄時に、内容が変わった場合だけ通知する。
5. 初回利用時に出典が空なら、`onError` ではなく `console.warn` を1回だけ出す。
6. Explorerの固定文言をこのAPIに置き換える。

SDKは表示を強制しない。没入中も見える場所に表示する責任がアプリにあることを、APIの説明に書く。`createMapScene`（T9）では既定で表示する。

### T7 依存の逆転・循環の解消とCI検査（A2）

**手順**（1項目ずつコミットできる）

1. `ui/coordinates.ts` の中身を `src/coordinates.ts` に移す。旧ファイルは再エクスポートにする。
2. `Coord`、`Feature` などの地物型を `ui/types.ts` から `src/feature-types.ts` に移す。`LayerStyle` など表示の型はUIに残す。
3. `normalize` と検証関数を `ui/data.ts` から `src/features-data.ts` に移す。`src/features.ts` は建物の切り替えに使用済みなので、名前を重ねない。
   - `normalize` が使う `checkTrack`（`ui/timeline.ts`）と `validateArea`・`validateRadius`（`ui/measure.ts`）も `src/` 側へ移す。
   - `Data` クラスはUI側に残してよい。
4. `inputs.ts` が使う `shown()` を `src/visibility.ts` に移す。`engine.ts` からの再エクスポートは残す。
5. `createXRMap` の実装を `src/map.ts` に移し、`index.ts` は再エクスポートだけにする。`raster.ts` は `map.ts` をimportする。`Options`・`Selection`・`Point` の型importも `index.js` から付け替える。
6. `inputs.ts` の `Service` への依存を、次のインターフェースに替える。`Service` が実装する。

   ```ts
   export interface InputLayer {
     down(id: unknown, ray: T.Ray, surface?: MapHit): MapHit | undefined;
     move(id: unknown, ray: T.Ray): void;
     up(id: unknown, cancel?: boolean): void;
     touch(id: unknown, center: T.Vector3, radius: number): MapHit | undefined;
     cancel(id: unknown): void;
     detach(map: MapObject): void;
     update(eyes: T.Camera[]): void;
     dispose(): void;
   }
   ```

   戻り値の型は `Service` の現在の実装に合わせて調整する。

7. `tools/check-architecture.mjs` を作る。TypeScriptのビルド後の `dist/**/*.js` から相対importを集め、次を検査して、違反時は経路を表示して終了コード1にする。
   - 循環がない（動的 `import()` も含める）
   - `ui/` 以外から `ui/` をimportしない。許可リストは `index.js`、再エクスポート専用ファイル、`engine.js`（T8で外す）
   - `index.js` を内部からimportしない
8. `package.json` に `"check:architecture": "tsc && node tools/check-architecture.mjs"` を追加し、CIで実行する。

**受入条件:** 循環0件。すべての `dist/*.js` を個別のNodeプロセスで最初にimportしても、初期化順のエラーが出ない（ブラウザー専用の `geo-worker.js` は除く）。公開される名前は変更前と同じ。

### T8 入口の分割とpeer dependency（K1〜K3）

**手順**

1. エンジンを2段に分ける。
   - `engine-core.ts`: `MapEngine` の本体。UI、GeoJSON、グリッドをimportしない。`setInputLayer(layer)` を持つ。
   - `engine.ts`: `attachUI`、`createGeoLayer`、`createGeoLayerAsync` を加えた派生クラス。従来の `createXRMapEngine` はこちらを返す。
2. `amenonu/ui` の `attachMapUI(engine, options)` と `amenonu/geo` の `createGeoLayer(engine, id, input, options)` は、どちらのエンジンにも使える関数にする。クラスのメソッドもこの関数を呼ぶ。
3. `exports` に4.2の入口を加える。`amenonu/scene` はT9で加える。`"./draco/*": "./public/draco/*"` と `"./package.json"` も加える。
4. `sideEffects` は、トップレベルに副作用がないことを確認してから設定する。`archive.ts` のプロトコル登録と `geo-worker.js` を特に確認する。確認できないファイルは配列で列挙する。
5. `three` と `maplibre-gl` を `peerDependencies` と `devDependencies` に移す。範囲は `three: "~0.188.0"`、`maplibre-gl: "^5.24.0"`。`@types/three` は省略可能なpeerにする。
6. `tools/consumer.sh` に、peerを明示的に追加する処理、各入口のimport、`maplibre-gl` のCSS解決の確認を加える。
7. `tools/check-size.mjs` を作る。各入口を1つだけimportしてViteでビルドし、最初に読むJSのgzipサイズと、含まれるパッケージ名を出す。結果を基準値としてJSONに保存し、CIでは10%を超える増加を失敗にする。

**受入条件**（サイズではなく中身で判定する）

- `amenonu/timeline` に `maplibre-gl`、`h3-js`、`proj4` が入らない
- `amenonu/engine` に `h3-js`、`proj4`、`@maplibre/geojson-vt` が入らない
- 既存の `import { ... } from "amenonu"` はすべてそのまま動く

peerへの移行は、利用者のインストール手順を変える破壊的変更。次の公開版の変更履歴とREADMEに書く。

### T9 `createMapScene` と入力ヘルパー（P4、P5）

**対象:** 新規 `src/pointer.ts`、`src/xr-session.ts`、`src/scene.ts`、`src/inputs.ts`、新規の最小サンプル `apps/minimal/`

自作の構成でも使えるよう、3つに分ける。

```ts
// 既存シーン向けの部品
export function bindPointer(engine: MapEngine, options: {
  element: HTMLElement;
  camera: T.Camera | ((e: PointerEvent | WheelEvent) => T.Ray);
  wheel?: boolean;
  onMiss?: (e: PointerEvent | WheelEvent) => void;
}): () => void;

export function bindXRInput(engine: MapEngine, options?: {
  parent?: T.Object3D;      // 既定はengineのscene
  hands?: boolean;          // 既定true
  rays?: boolean;           // 既定true
}): () => void;

export function startXR(renderer: T.WebGLRenderer, mode: XRSessionMode,
  init?: XRSessionInit): Promise<XRSession>;

// すぐ使える構成
export function createMapScene(options: {
  container: HTMLElement;
  source: EngineOptions["source"];
  maps?: readonly MapSceneItem[];  // center、zoom、positionが必須。他はPlacementと同じ
  attribution?: boolean;           // 既定true
  onFrame?: (time: number) => void;
  onError?: (error: unknown) => void;
}): Promise<{
  readonly scene: T.Scene; readonly camera: T.PerspectiveCamera;
  readonly renderer: T.WebGLRenderer; readonly engine: MapEngine;
  readonly maps: readonly MapObject[];
  add(item: MapSceneItem): MapObject;
  enterXR(mode?: XRSessionMode): Promise<void>;
  exitXR(): Promise<void>;
  dispose(): void;
}>;
```

操作設定は実行時に変えられるようにする。

```ts
map.setInteraction({ pan?: boolean; grab?: boolean; select?: boolean; zoomable?: boolean });
// EngineOptions.controls
type Controls = {
  zoomAxis?: "vertical" | "none"; // 既定vertical
  deadzone?: number;              // 既定0.45
  repeatMs?: number;              // 既定125
  zoomStep?: number;              // 既定0.2
  twoHand?: "none" | "scale-rotate"; // 既定none
};
```

**手順**

1. `multi.ts:428-502` から汎用部分を `bindPointer` と `bindXRInput` に抜き出す。Shiftドラッグによる移動や部屋の操作など、製品固有の処理はExplorerに残す。
2. 解除関数は、登録したイベント、ポインターの捕捉、追加したオブジェクトをすべて戻す。`element` の既存の `on*` は上書きせず、`addEventListener` を使う。
3. `enterXR` はユーザー操作の中で `requestSession` を呼ぶ。その前に別の非同期処理を待たない。`setSession` に失敗したら、セッションを終了してからエラーを投げる。
4. `twoHand: "scale-rotate"` は `Table.gesture()`（`table.ts:500-519`）の計算を移す。T1の `grabs` に手が2つあるときに働く。
5. `apps/minimal/` は4.3の例を動く形にする。Explorerも新しいヘルパーに置き換える。
6. `apps/` に `../src/` の内部importが残らないようにする。`Profiler` が必要なら `amenonu/diagnostics` として公開するか、サンプル側に移す。

**受入条件:** 最小サンプルがSDK公開APIだけで、地図の表示、ドラッグ、ホイール、選択、XR開始ボタンを備える。`dispose()` 後にDOM、イベント、描画ループが残らない。

### T10 名前・イベント・内部状態の整理（A3、B11、P1、P2、P6）

**名前の対応**（旧名は `@deprecated` を付けて残し、新名を呼ぶ）

| 統一後 | `createXRMap` の旧名 | `MapObject` の旧名 |
|---|---|---|
| `setOpacity` / `getOpacity` | `setMapOpacity` / `getMapOpacity` | 同じ / なし |
| `setShape` / `getShape` | `setMapShape` / `getMapShape` | 同じ / `shape` |
| `setTileset(options \| null)` | `addTileset`、`removeTileset` | `undefined` も引き続き許可 |
| `setDEM(source \| null)` | 同じ | `undefined` も引き続き許可 |
| `dispose` | `destroy` | 同じ |
| `on(name, callback)` | `events.addEventListener` | 同じ |

**手順**

1. 型付きの小さなイベントクラスを内部に作り、`createXRMap`、`MapObject`、`UIMap` で共用する。

   ```ts
   on<K extends keyof Events>(name: K, callback: (event: Events[K]) => void): () => void;
   ```

   `sdk.events` も残し、同じ内容を流す。
2. `MapObject` に、内容の読み込みと失敗の `load`、`error`、表示位置変更の `viewchange` を加える。
3. `compat.ts` の `forward` と `index.ts` の上書き関数は、MapLibreが自身の `map` を返すとき `sdk` を返す。`sdk.map` は素のMapLibreのままにする。型 `MapAPI` の戻り値も合わせる。
4. `createGeoLayer` に、`{ adapter, ...options }` の形を加える。従来の第3引数も受け付ける。非同期版の独自アダプターは、Workerを使わずメインスレッドで動かす。
5. 内部状態を隠す。
   - 公開クラスの内部用メンバーに `/** @internal */` を付け、`tsconfig` で `stripInternal: true` にする。公開型から消えるだけで、実行時の動作は変わらない。
   - 対象: `MapObject` の `city`、`surface`、`land`、`model`、`content`、`board`、`baseArea`、`overlayArea`、`priority`、`displayed`、`tick`、`sync`、`hit`、`emit`、`selectHit`、`restoreBase`、`refreshLayerOpacity`。`MapEngine` の `pool`、`regions`、`dem`、`report`。
   - **先に** `apps/` と `tests/` での使用を検索し、必要な情報は読み取り専用の公開プロパティにする。`stripInternal` 後の型だけで `apps/` の型検査が通ることを確認する。
6. `LayerStack` は `MapObject` 全体ではなく、必要な操作だけのインターフェース `LayerHost` を受け取る。

**受入条件:** 旧名と新名の結果が同じことを型とテストで確認。`tools/consumer.sh` の既存の例が変更なしで通る。

### T11 没入中の描画更新（R1）

**A. 先に実機で確認する。** 対象端末とブラウザーごとに、没入中の値を記録する。

- `window.requestAnimationFrame` の毎秒の呼び出し回数
- 地図を `jumpTo` してから画像が更新されるまでの時間
- `setOpacity(0, 500)` が完了するか
- 没入中のスタイル変更、新しい地図の追加が成功するか

すべて正常なら、結果を文書に残して終了する。

**B. rAFが止まる端末があった場合**

1. `Opacity` に時刻を渡す `tick(time)` を加え、没入中は `engine.update` から進める。
2. `RasterPool.update()` を加え、没入中は描画中の描画枠だけ `map.redraw()` を呼ぶ。`redraw()` は同期描画なので、1フレームに最大1枠とし、フレーム時間を測る。
3. スタイルとTileJSONの読み込みは、`redraw()` では進まない。没入前に必要なスタイルと描画枠を準備する `engine.prepare({ styles })` を加える。没入中の新規スタイルは終了まで待たせ、15秒の時間切れに数えない。
4. `window.requestAnimationFrame` をSDKが書き換える方法は採らない。ホストの他の処理を壊すため。

**テスト:** `requestAnimationFrame` を止めた状態で、`tick` によるフェード完了を単体で確認。ブラウザー試験では、没入の代わりにrAFを止めて `jumpTo` の反映を確認する。

### T12 2つの実行系の統合（A1、A5）

**一度に置き換えない。** 各段階で既存の画像比較と性能試験を通す。

1. `Table` から、パネル、照明、カメラ、レイ、色を `src/tabletop-ui.ts` に出す。文言は `labels` オプションで差し替え可能にし、既定値は現在の日本語にする。
2. `City` の `TilesRenderer` 生成を `TileProvider` に分ける。単独用と共有用の2実装にし、キャッシュ上限などの設定を1か所にまとめる。共有時は `City` ごとの `DRACOLoader` を作らない。
3. `Table` の動的解像度（`MotionQuality`、`TransferBudget`）を、エンジンでも使えるか試作して測る。
4. `createXRMap().setTable(true)` をエンジン上に作る試作を、オプション `experimentalTabletop: "engine"` で用意する。
5. 次をすべて満たしたら既定を切り替え、旧 `Table` を非推奨にする: 機能表（3.3）の差がない、`pnpm test:area` と `pnpm test:opacity` が通る、`bench:pan`・`bench:phase3`・`bench:city` のp95が同じ条件で10%以上悪化しない。

`Table` は表示中の地図の画像を直接転送し、エンジンは非表示の地図の複製を共有する。滑らかなパンでは前者が有利な可能性がある。**性能が満たせなければ、両方を残し、共通部品だけを共有する結論でよい。**

### T13 CI・文書・定数・割り当ての整理（A6〜A8、K4、K5）

- **CI:** `prettier --check`、`tools/consumer.sh`、`check:size`、合成データを使うブラウザーの起動確認を加える。実地図や外部通信が必要な試験は手動のまま分ける。`consumer.sh` の `--offline` はCIのキャッシュ状態に合わせて調整する。
- **未使用importの検査:** `noUnusedLocals` を有効にする。
- **ビルド:** `tsc` の前に `dist` を空にし、削除済みファイルの混入を防ぐ。
- **定数:** `src/constants.ts` に `BOARD_SIZE = 1.4`、`BOARD_HALF = 0.7`、`DEFAULT_TEXTURE_BUDGET` を置く。シェーダー内の文字列も対象。`1.4 / w` のように台の寸法を意味する箇所だけを替え、偶然同じ値の箇所は替えない。
- **割り当て:** `bench:multi` を8地図で計測し、GCの影響が見えた場合だけ、`engine.update` の一時オブジェクトを再利用する。
- **型:** `Polygon.statistic` と `LayerStyle.grid` を内部型に移し、公開側は `@deprecated` にする。
- **文書:** `docs/architecture.md`（現在の構成と依存規則）、`docs/api.md`（入口別のAPI）、`CHANGELOG.md` を新設する。番号付きの記録は `docs/README.md` で「過去の記録」とまとめる。
- **スクリプト:** 約40個ある `package.json` のスクリプトは、`test:browser <名前>`・`bench <名前>` を受ける実行スクリプト1本にまとめる。CONTRIBUTINGの記載も合わせる。

## 6. 完了の判定

- [ ] B1〜B13に、修正前は失敗するテスト、または手動の確認記録がある
- [ ] 循環0件、下位層からUIへの依存0件をCIが検査する
- [ ] 4.3の例が、公開APIだけで動く
- [ ] `apps/` がSDKの内部ファイルをimportしない
- [ ] `amenonu/timeline` と `amenonu/engine` に、T8で挙げた不要な依存が入らない
- [ ] 0.21.0の公開名がすべて残り、旧名に移行先が書かれている
- [ ] 没入中の更新を、対象とする実機で確認した記録がある

## 7. 利用者が決めること

指定がなければ推奨案で進めてよい。

| 判断 | 推奨 | 理由 |
|---|---|---|
| 主となるAPI | エンジン系。`createXRMap` は2D併用と簡易卓上向けに残す | 既存シーンへの組み込みと複数地図が、仮想空間での利用に合う |
| `three` などのpeer化の時期 | 次の0.x版 | 1.0より前に済ませるほうが影響が小さい |
| 旧名の削除 | 1.0 | 0.xの間は両方を提供する |
| 対象の実機 | 要指定 | T11の確認範囲が決まらないため |
| `Table` の統合 | T12の測定後に判断 | 性能を落とす可能性がある |

## 8. レビューの範囲と限界

- **実行したもの:** 型検査、単体テスト109件、依存関係の解析、Viteによるサイズ測定、B1〜B5の再現スクリプト（リポジトリ外）。ソースは変更していない。
- **実行していないもの:** ブラウザー試験、性能試験、VR/AR実機、`tools/consumer.sh`。
- **読んでいないもの:** `features`、`crop`、`composite`、`flat-order`、`daylight`、`contact`、`profiler`、`ground`、`layer-mask`、UIの描画部品（`areas`、`graphics`、`measure`、`density`、`effects`、`ribbon`、`pick`、`path`、`layout` の後半）、`multi.ts` 以外のExplorer、テストの大部分。これらに問題がないという意味ではない。
- `createXRMap` 系の卓上表示と、シェーダーの描画結果の正しさは評価していない。
- レビュー中に0.20.0から0.21.0への更新があった。指摘は更新後のコードで確認し直した。その後のパッケージ名の変更（`vr-map` → `amenonu`）後も、型検査と単体テストの成功、主な行番号を再確認した。サイズは改名前のビルドで測定した。
